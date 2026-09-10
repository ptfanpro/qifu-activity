import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { sha256File } from './lib.mjs';
import { PublishCheckpoint } from './publish-checkpoint.mjs';
import { filterEntryImageTextPairs } from './entry-image-filter.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const sharp = require('sharp');
const DEFAULT_BASE_URL = 'http://admin.stqifu.com';
export const ACTIVITY_TYPE_LABELS = Object.freeze({
  small: '小活动',
  large: '大活动',
  zhongyuan: '中元节',
  qingming: '清明节',
});
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const SHARED_EDGE_PORT = 19227;
const SHARED_EDGE_ENDPOINT = `http://127.0.0.1:${SHARED_EDGE_PORT}`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const decodeHtml = (value) => String(value || '').replace(
  /&(#x[0-9a-f]+|#\d+|nbsp|amp|lt|gt|quot|apos);/gi,
  (entity, name) => {
    const key = name.toLowerCase();
    if (!key.startsWith('#')) return {nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"}[key];
    const code = key.startsWith('#x') ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  },
);
const stripHtml = (value) => decodeHtml(String(value || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const esc = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 平台历史数据中存在肉眼不可见的软连字符（例如“供水\u00ad养净”）。
// 只在名称比对时移除隐藏字符和空白，提交仍使用平台返回的供养物 ID。
export function removeEntryImagesFromContent(content, urls) {
  const excluded = new Set(urls.filter(Boolean));
  return String(content).replace(/<img\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi, (tag) => {
    const sources = [...tag.matchAll(/\s(?:src|data-src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)]
      .map((match) => decodeHtml(match[1] ?? match[2] ?? match[3]));
    return sources.some((url) => excluded.has(url)) ? '' : tag;
  });
}

export function normalizePlatformName(value) {
  return decodeHtml(value)
    .normalize('NFKC')
    .replace(/[\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')
    .replace(/\s+/g, '')
    .trim();
}

export function parseActivityRows(html) {
  const rows = [];
  for (const match of String(html).matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...match[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((x) => stripHtml(x[1]));
    if (/^\d+$/.test(cells[0] || '') && cells[2]) rows.push({ id: Number(cells[0]), sort: cells[1], name: cells[2], state: cells[5] || '' });
  }
  return rows;
}

export function parseSupportCatalog(html) {
  const result = [];
  const pattern = /<td\b([^>]*)>(\d+)<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/gi;
  for (const match of String(html).matchAll(pattern)) {
    const attrs = match[1];
    const attr = (name) => decodeHtml(new RegExp(`${name}="([^"]*)"`, 'i').exec(attrs)?.[1] || '');
    const name = attr('name') || stripHtml(match[3]);
    if (name) result.push({ id: Number(match[2]), name, price: attr('price'), thumb: attr('thumb'), remark: attr('remark') });
  }
  return result;
}

export function parseConfiguredSupports(html) {
  const rows = [];
  for (const match of String(html).matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...match[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((x) => stripHtml(x[1]));
    if (/^\d+$/.test(cells[0] || '') && cells[3]) rows.push({ id: Number(cells[0]), sort: cells[1], supportId: Number(cells[2]), name: cells[3], activityPrice: cells[5], state: cells[6] });
  }
  return rows;
}

export function validatePublishInput(folder, options) {
  const manifestFile = path.join(folder, 'activity-manifest.json');
  if (!fs.existsSync(manifestFile)) throw new Error('所选活动目录缺少 activity-manifest.json。');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const allAssets = [manifest.assets?.cover, ...(manifest.assets?.body || [])].filter(Boolean);
  if (!allAssets.length) throw new Error('活动素材清单中没有图片。');
  for (const asset of allAssets) {
    const file = path.join(folder, asset.file || '');
    if (!asset.file || !fs.existsSync(file)) throw new Error(`活动图片缺失：${asset.file || '未命名'}`);
    if (asset.sha256 && sha256File(file) !== asset.sha256) throw new Error(`活动图片哈希变化：${asset.file}`);
  }
  for (const field of ['showDate', 'startTime', 'endTime', 'appointTime']) {
    if (!String(options[field] || '').trim()) throw new Error(`发布设置缺少 ${field}。`);
  }
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(options.showDate)) throw new Error('活动日期必须使用 YYYY-MM-DD 格式。');
  if (options.appointTime !== options.showDate) throw new Error('祈福日期必须与活动日期、展示日期一致。');
  if (options.endTime !== `${options.showDate} 10:00:00`) throw new Error('活动结束时间必须是活动日当天 10:00:00。');
  if (!/^20\d{2}-\d{2}-\d{2} 00:00:00$/.test(options.startTime)) throw new Error('活动开始时间必须是发布当天 00:00:00。');
  if (new Date(options.endTime) <= new Date(options.startTime)) throw new Error('活动结束时间必须晚于开始时间。');
  return { manifestFile, manifest, allAssets };
}

function responseOkay(json, action) {
  const state = Number(json?.result?.state);
  if (state !== 1) throw new Error(`${action}失败：${json?.result?.message || '平台未返回成功状态'}`);
}

function parseInputValue(html, id) {
  // Respect the enclosing quote and arbitrary attribute order. In particular,
  // a user's apostrophe inside a double-quoted value must not truncate it.
  for (const [tag] of String(html).matchAll(/<input\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi)) {
    const attributes = {};
    for (const match of tag.matchAll(/\s([^\s=<>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      attributes[match[1].toLowerCase()] = decodeHtml(match[2] ?? match[3] ?? match[4]);
    }
    if (attributes.id === id) return attributes.value || '';
  }
  return '';
}

export function validateActivitySource(folder, expectedSourceUrl, stateRoot) {
  const source = typeof expectedSourceUrl === 'string' ? expectedSourceUrl.trim() : '';
  if (!source) throw new Error('缺少当前文章来源，禁止沿用历史素材包发布；请重新生成本次发布请求。');
  const manifest = JSON.parse(fs.readFileSync(path.join(folder, 'activity-manifest.json'), 'utf8'));
  if (manifest.source?.url !== source) throw new Error('当前文章来源与素材包不一致，已停止；不会修改上一活动。');
  if (stateRoot && fs.existsSync(path.join(stateRoot, 'current-stage.json'))) {
    throw new Error('当前文章还有待确认素材，请先生成活动素材包，再执行发布。');
  }
  return manifest;
}

function isPublishedRow(row) {
  return ['已上线', '已上架', '进行中'].includes(String(row?.state || '').trim());
}

function requireOnlineIdentity(rows, editHtml, manifest) {
  const id = Number(manifest.online?.platformActivityId);
  const matching = rows.filter((row) => row.id === id);
  const coverUrl = manifest.online?.uploads?.[manifest.assets.cover.sha256]?.url;
  if (!Number.isSafeInteger(id) || id <= 0 || matching.length !== 1) {
    throw new Error('线上找不到唯一的本活动编号，已停止；不会新建或修改其他活动。');
  }
  if (matching[0].name !== manifest.source.title || parseInputValue(editHtml, 'name') !== manifest.source.title
      || Number(parseInputValue(editHtml, 'id')) !== id || !coverUrl || parseInputValue(editHtml, 'bannerPic') !== coverUrl) {
    throw new Error('线上活动身份与本素材包不一致（编号、标题或封面），已停止全部上传和修改。');
  }
  return matching[0];
}

function parseCheckedRadioValue(html, name) {
  return decodeHtml(new RegExp(`<input[^>]+name=["']${esc(name)}["'][^>]+value=["']([^"']*)["'][^>]*checked`, 'i').exec(html)?.[1]
    || new RegExp(`<input[^>]+value=["']([^"']*)["'][^>]+name=["']${esc(name)}["'][^>]*checked`, 'i').exec(html)?.[1] || '00');
}

function parseSelectedValue(html, id) {
  const select = new RegExp(`<select[^>]+id\\s*=\\s*["']?${esc(id)}["']?[^>]*>([\\s\\S]*?)<\/select>`, 'i').exec(html)?.[1] || '';
  return decodeHtml(/<option[^>]+value=["']?([^"' >]+)["']?[^>]*selected/i.exec(select)?.[1]
    || /<option[^>]+value=["']?([^"' >]+)["']?/i.exec(select)?.[1] || '');
}

function parseTextareaValue(html, id) {
  return decodeHtml(new RegExp(`<textarea[^>]+id\\s*=\\s*["']?${esc(id)}["']?[^>]*>([\\s\\S]*?)<\/textarea>`, 'i').exec(html)?.[1] || '');
}

function parseCheckboxValue(html, id) {
  const tag = new RegExp(`<input[^>]+id\\s*=\\s*["']?${esc(id)}["']?[^>]*>`, 'i').exec(html)?.[0] || '';
  if (!/\bchecked(?:\s*=|\s|>)/i.test(tag)) return '00';
  return decodeHtml(/\bvalue\s*=\s*["']([^"']*)/i.exec(tag)?.[1] || '01');
}

export function buildExistingActivityEditForm(html, activitySort) {
  const form = {
    id: parseInputValue(html, 'id'), method: 'edit', noticeShowTime: parseInputValue(html, 'noticeShowTime'),
    sort: String(activitySort), code: parseInputValue(html, 'code'), typeLabel: parseInputValue(html, 'typeLabel'),
    name: parseInputValue(html, 'name'), shortTitle: parseInputValue(html, 'shortTitle'),
    printTitle: parseInputValue(html, 'printTitle'), remark: parseTextareaValue(html, 'remark'),
    templeId: parseSelectedValue(html, 'templeId'), bannerPic: parseInputValue(html, 'bannerPic'),
    showTime: parseInputValue(html, 'showTime'), feastDay: parseInputValue(html, 'feastDay'),
    startTime: parseInputValue(html, 'startTime'), endTime: parseInputValue(html, 'endTime'),
    timeType: parseSelectedValue(html, 'timeType') || 'appoint', appointTime: parseTextareaValue(html, 'appointTime'),
    isLockBlessingPray: parseCheckboxValue(html, 'isLockBlessingPray'), blessingPray: parseInputValue(html, 'blessingPray'),
    isLockBlessingContent: parseCheckboxValue(html, 'isLockBlessingContent'), blessingContent: parseInputValue(html, 'blessingContent'),
    paiweiSet: parseCheckboxValue(html, 'paiweiSet'), paiweiStartTime: parseInputValue(html, 'paiweiStartTime'),
    content: parseTextareaValue(html, 'content'),
  };
  const missing = ['id', 'name', 'bannerPic', 'showTime', 'startTime', 'endTime'].filter((field) => !String(form[field] || '').trim());
  if (missing.length) throw new Error(`活动编辑页缺少必要字段：${missing.join('、')}；为避免覆盖活动资料，未修改活动顺序或打印标题。`);
  return form;
}

function parsePublicDomain(html) {
  return decodeHtml(/var\s+url\s*=\s*['"]([^'"]+)['"]\s*\+\s*["']\/activity/i.exec(html)?.[1] || '');
}

export class PlatformPublisher {
  constructor({ baseUrl = DEFAULT_BASE_URL, stateRoot, log = console.log, headless = false, loginTimeoutMs = 10 * 60 * 1000, readEntryText } = {}) {
    this.baseUrl = String(baseUrl).replace(/\/$/, '');
    this.stateRoot = stateRoot;
    this.log = log;
    this.headless = headless;
    this.loginTimeoutMs = loginTimeoutMs;
    this.readEntryText = readEntryText;
  }

  async open() {
    if (this.headless) {
      this.browser = await chromium.launch({ headless: true, executablePath: fs.existsSync(EDGE) ? EDGE : undefined });
      this.context = await this.browser.newContext();
      this.page = await this.context.newPage();
      return;
    }
    try { this.browser = await chromium.connectOverCDP(SHARED_EDGE_ENDPOINT, { timeout: 1500 }); } catch {}
    if (!this.browser) {
      if (!fs.existsSync(EDGE)) throw new Error('没有找到 Microsoft Edge。');
      const profileDir = path.join(process.env.LOCALAPPDATA || this.stateRoot, 'PrayerDailyRunner', 'browser-profile');
      fs.mkdirSync(profileDir, { recursive: true });
      const child = spawn(EDGE, [`--remote-debugging-port=${SHARED_EDGE_PORT}`, '--remote-debugging-address=127.0.0.1', `--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { detached: true, stdio: 'ignore', windowsHide: false });
      child.unref();
      const deadline = Date.now() + 15000;
      while (!this.browser && Date.now() < deadline) {
        await sleep(300);
        try { this.browser = await chromium.connectOverCDP(SHARED_EDGE_ENDPOINT, { timeout: 1000 }); } catch {}
      }
      if (!this.browser) throw new Error('祈福专用 Edge 已启动，但程序无法连接。');
      this.log('已启动祈福专用 Edge；以后会与每日祈福执行器复用同一登录窗口。');
    } else this.log('已复用正在运行的祈福专用 Edge，不会打开新窗口。');
    this.context = this.browser.contexts()[0];
    const pages = this.context.pages().filter((page) => !page.isClosed());
    this.page = pages.find((page) => page.url().startsWith(this.baseUrl)) || pages[0] || await this.context.newPage();
  }

  async waitForLogin() {
    await this.page.goto(`${this.baseUrl}/activity/list/currency`, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    const deadline = Date.now() + this.loginTimeoutMs;
    let prompted = false;
    while (Date.now() < deadline) {
      const response = await this.context.request.get(`${this.baseUrl}/activity/add/currency`, { timeout: 15000 }).catch(() => null);
      const html = response ? await response.text().catch(() => '') : '';
      if (/activity\/saveActivity\/currency/i.test(html) && /id=["']form["']/i.test(html)) return html;
      if (!prompted) { this.log('请在祈福专用 Edge 登录后台；登录成功后程序会自动继续。'); prompted = true; }
      await sleep(1000);
    }
    throw new Error('等待祈福后台登录超时。');
  }

  async getText(url) {
    const response = await this.context.request.get(`${this.baseUrl}${url}`, { timeout: 30000 });
    if (!response.ok()) throw new Error(`读取平台页面失败（${response.status()}）：${url}`);
    return response.text();
  }

  async postForm(url, form, action) {
    const response = await this.context.request.post(`${this.baseUrl}${url}`, { form, timeout: 30000 });
    if (!response.ok()) throw new Error(`${action}请求失败（${response.status()}）。`);
    const json = await response.json().catch(() => null);
    responseOkay(json, action);
    return json;
  }

  async upload(file) {
    const extension = path.extname(file).toLowerCase();
    const accepted = new Map([['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.png', 'image/png'], ['.gif', 'image/gif']]);
    const converted = !accepted.has(extension);
    const buffer = converted ? await sharp(file, { animated: true }).jpeg({ quality: 92 }).toBuffer() : fs.readFileSync(file);
    const name = converted ? `${path.basename(file, extension)}.jpg` : path.basename(file);
    if (converted) this.log(`平台不接收 ${extension || '未知格式'}，已在本机内存中转换为 JPG 后上传，原素材不变。`);
    const response = await this.context.request.post(`${this.baseUrl}/pic/upload`, {
      multipart: { uploadFile: { name, mimeType: converted ? 'image/jpeg' : accepted.get(extension), buffer }, uname: 'activity' },
      timeout: 120000,
    });
    const json = await response.json().catch(() => null);
    if (!response.ok() || Number(json?.error) !== 0 || !json?.url) throw new Error(`图片上传失败：${path.basename(file)}；${json?.message || response.status()}`);
    return json.url;
  }

  saveManifest(file, manifest) {
    // 不替换 online 对象。publish() 会持有它的引用；替换对象会导致刚恢复的
    // platformActivityId、已配置供养物或 published 状态在下一次保存时丢失。
    if (!this.checkpoint || this.checkpoint.manifestFile !== path.resolve(file)) throw new Error('发布断点尚未初始化。');
    this.checkpoint.save(manifest);
  }

  async publish({ folder, expectedSourceUrl, stateRoot = this.stateRoot, showDate, startTime, endTime, appointTime, printTitle, feastDay = '', offerings = [], activityType = '', activitySort = '60', confirmOnline = true }) {
    // Printing is an explicit per-activity choice, never an article-title default
    // or an implicit value recovered from an old publishing checkpoint.
    const effectivePrintTitle = typeof printTitle === 'string' ? printTitle.trim() : '';
    if (!effectivePrintTitle) throw new Error('请在软件窗口中单独填写打印标题；不会自动使用文章标题。');
    validateActivitySource(folder, expectedSourceUrl, stateRoot);
    const checked = validatePublishInput(folder, { showDate, startTime, endTime, appointTime });
    const { manifestFile } = checked;
    this.checkpoint = new PublishCheckpoint({ manifestFile, stateRoot, baseUrl: this.baseUrl, log: this.log });
    const manifest = this.checkpoint.restore(checked.manifest);
    const normalizedActivitySort = String(activitySort).trim();
    if (!/^\d{1,4}$/.test(normalizedActivitySort) || Number(normalizedActivitySort) > 9999) {
      throw new Error('活动顺序必须是 0 至 9999 的整数。');
    }
    const effectiveOfferings = [...new Set((Array.isArray(offerings) ? offerings : []).map((name) => String(name).trim()).filter(Boolean))];
    if (!effectiveOfferings.length) throw new Error('本次发布没有收到当前界面的供养物清单，已停止，避免沿用旧素材包配置。');
    const previousOfferings = Array.isArray(manifest.offerings) ? manifest.offerings.map(String) : [];
    const offeringsChanged = previousOfferings.join('\n') !== effectiveOfferings.join('\n');
    if (manifest.online?.status === 'published' && !manifest.online.platformActivityId) {
      throw new Error('本地发布记录缺少活动编号，已停止，不能自动创建替代活动。');
    }
    // Read-only identity check precedes uploads, manifest edits and platform writes.
    await this.open();
    const addHtml = await this.waitForLogin();
    let existingRow = null;
    if (manifest.online?.platformActivityId) {
      const rows = parseActivityRows(await this.getText('/activity/list/currency'));
      const edit = await this.getText(`/activity/edit?activityId=${Number(manifest.online.platformActivityId)}`);
      existingRow = requireOnlineIdentity(rows, edit, manifest);
    }
    if (offeringsChanged && (manifest.online?.status === 'published' || isPublishedRow(existingRow))) {
      throw new Error('该活动已经上架，不能静默更换供养物；请先在平台下架并人工核对。');
    }
    const bodySelection = await filterEntryImageTextPairs({
      appRoot: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
      items: manifest.assets.body, getImage: (asset) => fs.readFileSync(path.join(folder, asset.file)), readText: this.readEntryText,
    });
    const bodyAssets = bodySelection.includedItems;
    if (!bodyAssets.length || bodySelection.excludedItems.some((asset) => asset.sha256 === manifest.assets.cover.sha256)) {
      throw new Error('正文或封面使用了参与入口图，请重新核对素材包。');
    }
    // Preserve source assets and receipts for checkpoint identity. Only the
    // effective platform content excludes entry images from old packages.
    manifest.contentSelection = {
      rule: 'entry-text-pair-v1', includedFiles: bodyAssets.map((asset) => asset.file),
      excludedFiles: bodySelection.excludedItems.map((asset) => asset.file),
    };
    if (bodySelection.excludedItems.length) this.log(`发布内容已排除 ${bodySelection.excludedItems.length} 张参与入口图；旧素材和上传凭据保留用于核验。`);
    manifest.offerings = effectiveOfferings;
    if (ACTIVITY_TYPE_LABELS[activityType]) {
      manifest.activityType = activityType;
      manifest.activityTypeLabel = ACTIVITY_TYPE_LABELS[activityType];
    }
    manifest.online ||= { platformActivityId: null, activityUrl: null, status: 'pending-platform-creation' };
    if (offeringsChanged) {
      manifest.online.configuredOfferings = (manifest.online.configuredOfferings || []).filter((name) => effectiveOfferings.includes(name));
      manifest.offeringSelection = {
        source: 'current-ui-confirmed',
        updatedAt: new Date().toISOString(),
        previous: previousOfferings,
        effective: effectiveOfferings,
      };
      this.saveManifest(manifestFile, manifest);
      this.log(`供养物清单已按当前界面更新：${effectiveOfferings.join('、')}。`);
    }
    manifest.printTitle = effectivePrintTitle;
    if (manifest.online.verification) delete manifest.online.verification;
    this.saveManifest(manifestFile, manifest);
    const online = manifest.online;

    online.uploads ||= {};
    const assets = [manifest.assets.cover, ...bodyAssets];
    for (let index = 0; index < assets.length; index += 1) {
      const asset = assets[index];
      if (online.uploads[asset.sha256]?.url) continue;
      this.log(`上传活动图片 ${index + 1}/${assets.length}：${asset.file}`);
      const url = await this.upload(path.join(folder, asset.file));
      online.uploads[asset.sha256] = { file: asset.file, url, uploadedAt: new Date().toISOString() };
      online.status = 'images-uploading';
      this.saveManifest(manifestFile, manifest);
    }
    const imageUrl = (asset) => online.uploads[asset.sha256].url;

    if (!online.platformActivityId) {
      const beforeRows = parseActivityRows(await this.getText('/activity/list/currency')).filter((row) => row.name === manifest.source.title);
      const reusable = [];
      for (const row of beforeRows) {
        const editHtml = await this.getText(`/activity/edit?activityId=${row.id}`).catch(() => '');
        if (parseInputValue(editHtml, 'bannerPic') === imageUrl(manifest.assets.cover)) reusable.push(row);
      }
      if (reusable.length === 1) {
        online.platformActivityId = reusable[0].id;
        online.status = 'activity-created';
        this.saveManifest(manifestFile, manifest);
        this.log(`检测到上次已经创建的同一活动草稿，恢复平台编号 ${online.platformActivityId}，不会重复创建。`);
      } else if (reusable.length > 1) {
        throw new Error('平台上发现多个标题和封面均相同的活动，无法安全判断；请人工保留一个后再续跑。');
      }
    }

    if (!online.platformActivityId) {
      const content = bodyAssets.map((asset) => `<p style="text-align:center"><img src="${imageUrl(asset)}" alt="${manifest.source.title}"></p>`).join('');
      const hasTablet = manifest.offerings.some((name) => /(?:牌位|禄位|莲位)/.test(name));
      const form = {
        id: '', method: 'add', noticeShowTime: '', sort: normalizedActivitySort, code: '',
        typeLabel: parseInputValue(addHtml, 'typeLabel') || '祈福活动', name: manifest.source.title,
        shortTitle: manifest.source.title, printTitle: effectivePrintTitle, remark: manifest.source.summary || '',
        templeId: parseSelectedValue(addHtml, 'templeId') || '8', bannerPic: imageUrl(manifest.assets.cover),
        showTime: showDate, feastDay, startTime, endTime, timeType: 'appoint', appointTime,
        isLockBlessingPray: '00', blessingPray: '', isLockBlessingContent: '00', blessingContent: '',
        paiweiSet: hasTablet ? '01' : '00', paiweiStartTime: hasTablet ? `${showDate} 00:00:00` : '', content,
      };
      this.log('正在创建祈福平台活动草稿。');
      await this.postForm('/activity/saveActivity/currency', form, '创建活动草稿');
      const listHtml = await this.getText('/activity/list/currency');
      const titleMatches = parseActivityRows(listHtml).filter((row) => row.name === manifest.source.title);
      const matches = [];
      for (const row of titleMatches) {
        const editHtml = await this.getText(`/activity/edit?activityId=${row.id}`).catch(() => '');
        if (parseInputValue(editHtml, 'bannerPic') === imageUrl(manifest.assets.cover)) matches.push(row);
      }
      if (!matches.length) throw new Error('平台返回创建成功，但活动列表中没有找到新活动；不会再次创建，请人工核对后续跑。');
      if (matches.length !== 1) throw new Error('平台返回多个同标题同封面的活动，不能唯一确认本次编号，已停止。');
      online.platformActivityId = matches[0].id;
      online.status = 'activity-created';
      this.saveManifest(manifestFile, manifest);
      this.log(`活动草稿已创建，平台编号 ${online.platformActivityId}。`);
    }

    const activityId = Number(online.platformActivityId);
    const activityRows = parseActivityRows(await this.getText('/activity/list/currency'));
    const activityRow = activityRows.find((row) => row.id === activityId);
    if (!activityRow) throw new Error(`平台活动列表中找不到活动 ${activityId}，无法复核活动顺序。`);
    const editHtml = await this.getText(`/activity/edit?activityId=${activityId}`);
    requireOnlineIdentity(activityRows, editHtml, manifest);
    const sortChanged = Number(activityRow.sort) !== Number(normalizedActivitySort);
    const printTitleChanged = parseInputValue(editHtml, 'printTitle') !== effectivePrintTitle;
    const excludedUrls = bodySelection.excludedItems.map((asset) => online.uploads?.[asset.sha256]?.url).filter(Boolean);
    const existingContent = parseTextareaValue(editHtml, 'content');
    const cleanedContent = removeEntryImagesFromContent(existingContent, excludedUrls);
    const contentChanged = cleanedContent !== existingContent;
    if (sortChanged || printTitleChanged || contentChanged) {
      const editForm = buildExistingActivityEditForm(editHtml, normalizedActivitySort);
      editForm.printTitle = effectivePrintTitle;
      editForm.content = cleanedContent;
      this.log(contentChanged ? '正在从同一活动详情移除已确认的参与入口图，并保存当前发布设置。' : '正在按当前确认的设置更新活动顺序/打印标题。');
      await this.postForm('/activity/saveActivity/currency', editForm, '更新活动设置及入口图');
      const verifiedRow = parseActivityRows(await this.getText('/activity/list/currency')).find((row) => row.id === activityId);
      if (!verifiedRow || Number(verifiedRow.sort) !== Number(normalizedActivitySort)) {
        throw new Error(`活动顺序修改后复核失败：期望 ${normalizedActivitySort}，实际 ${verifiedRow?.sort || '未找到活动'}。`);
      }
      this.log(`活动顺序已修改并复核为 ${normalizedActivitySort}。`);
    }
    const verifiedTitleHtml = (sortChanged || printTitleChanged || contentChanged)
      ? await this.getText(`/activity/edit?activityId=${activityId}`) : editHtml;
    if (parseInputValue(verifiedTitleHtml, 'printTitle') !== effectivePrintTitle) {
      throw new Error('打印标题保存后复核失败，已停止后续配置和上架；请核对平台后续跑。');
    }
    const verifiedContent = parseTextareaValue(verifiedTitleHtml, 'content');
    if (removeEntryImagesFromContent(verifiedContent, excludedUrls) !== verifiedContent) {
      throw new Error('平台仍包含参与入口图，正文复核失败，已停止后续上架。');
    }
    online.verifiedPrintTitle = effectivePrintTitle;
    this.saveManifest(manifestFile, manifest);
    const addSupportHtml = await this.getText(`/activity/support/add?activityId=${activityId}`);
    const ruleTypeId = parseInputValue(addSupportHtml, 'ruleTypeId');
    const templeId = parseSelectedValue(addHtml, 'templeId') || '8';
    const catalogHtml = await this.getText(`/support?templeId=${encodeURIComponent(templeId)}&pageSize=1000`);
    const catalog = parseSupportCatalog(catalogHtml);
    let configured = parseConfiguredSupports(await this.getText(`/activity/support/list?activityId=${activityId}`));
    const expectedKeys = new Set(manifest.offerings.map(normalizePlatformName));
    const unexpected = configured.filter((row) => !expectedKeys.has(normalizePlatformName(row.name)));
    if (unexpected.length) {
      throw new Error(`平台草稿已有不属于本次清单的供养物：${[...new Set(unexpected.map((row) => row.name))].join('、')}。为避免错误上架，请先人工删除这些旧配置后续跑。`);
    }
    online.configuredOfferings ||= [];
    for (let index = 0; index < manifest.offerings.length; index += 1) {
      const name = manifest.offerings[index];
      const nameKey = normalizePlatformName(name);
      const expectedSort = manifest.offerings.length - index;
      const existing = configured.find((row) => normalizePlatformName(row.name) === nameKey);
      if (existing) {
        if (Number(existing.sort) !== expectedSort) {
          const editHtml = await this.getText(`/activity/support/edit?id=${existing.id}`);
          this.log(`调整供养物顺序 ${index + 1}/${manifest.offerings.length}：${name} → ${expectedSort}`);
          await this.postForm('/activity/support/saveSupport', {
            method: 'edit', id: String(existing.id), activityId: String(activityId),
            ruleTypeId: parseInputValue(editHtml, 'ruleTypeId') || String(ruleTypeId),
            supportId: parseInputValue(editHtml, 'supportId') || String(existing.supportId),
            sort: String(expectedSort),
            activityPrice: parseInputValue(editHtml, 'activityPrice') || String(existing.activityPrice || ''),
            startNum: parseInputValue(editHtml, 'startNum') || '0',
            minNum: parseInputValue(editHtml, 'minNum') || '1',
            isChangeNum: parseCheckedRadioValue(editHtml, 'isChangeNum'),
          }, `调整供养物“${name}”顺序`);
          existing.sort = String(expectedSort);
        }
        if (!online.configuredOfferings.includes(name)) online.configuredOfferings.push(name);
        continue;
      }
      const support = catalog.find((item) => normalizePlatformName(item.name) === nameKey);
      if (!support) throw new Error(`平台供养物列表中没有找到“${name}”，已完成项目保留，下次可续跑。`);
      this.log(`配置供养物 ${index + 1}/${manifest.offerings.length}：${name}`);
      await this.postForm('/activity/support/saveSupport', {
        method: 'add', id: '', activityId: String(activityId), ruleTypeId: String(ruleTypeId), supportId: String(support.id),
        sort: String(expectedSort), activityPrice: String(support.price), startNum: '0', minNum: '1', isChangeNum: '00',
      }, `配置供养物“${name}”`);
      online.configuredOfferings.push(name);
      online.status = 'offerings-configuring';
      this.saveManifest(manifestFile, manifest);
    }
    configured = parseConfiguredSupports(await this.getText(`/activity/support/list?activityId=${activityId}`));
    const missing = manifest.offerings.filter((name) => !configured.some((row) => normalizePlatformName(row.name) === normalizePlatformName(name)));
    if (missing.length) throw new Error(`供养物复核未通过，缺少：${missing.join('、')}`);
    const orderingErrors = manifest.offerings.filter((name, index) => {
      const row = configured.find((item) => normalizePlatformName(item.name) === normalizePlatformName(name));
      return !row || Number(row.sort) !== manifest.offerings.length - index;
    });
    if (orderingErrors.length) throw new Error(`供养物顺序复核未通过：${orderingErrors.join('、')}`);
    online.status = 'validated-draft';
    online.schedule = {
      showDate, startTime, endTime, appointTime, feastDay, activitySort: Number(normalizedActivitySort),
      paiweiEnabled: manifest.offerings.some((name) => /(?:牌位|禄位|莲位)/.test(name)),
      paiweiStartTime: manifest.offerings.some((name) => /(?:牌位|禄位|莲位)/.test(name)) ? `${showDate} 00:00:00` : null,
    };
    this.saveManifest(manifestFile, manifest);

    if (confirmOnline && !isPublishedRow(activityRow)) {
      this.log('活动和供养物复核通过，正在上架。');
      await this.postForm('/activity/updateState', { id: String(activityId), state: '01' }, '活动上架');
    }
    // A successful POST or cached status is not proof that this activity is live.
    const finalListHtml = await this.getText('/activity/list/currency');
    const finalEditHtml = await this.getText(`/activity/edit?activityId=${activityId}`);
    const finalRow = requireOnlineIdentity(parseActivityRows(finalListHtml), finalEditHtml, manifest);
    const finalContent = parseTextareaValue(finalEditHtml, 'content');
    if (removeEntryImagesFromContent(finalContent, excludedUrls) !== finalContent) {
      throw new Error('最终复核发现活动详情仍有参与入口图，不能显示发布成功。');
    }
    if (confirmOnline && !isPublishedRow(finalRow)) {
      throw new Error('平台未确认本活动已上架，已保留草稿与编号；不能显示发布成功，请复核后续跑。');
    }
    online.verification = { checkedAt: new Date().toISOString(), activityId, published: isPublishedRow(finalRow), sourceUrl: manifest.source.url };
    if (isPublishedRow(finalRow)) {
      const publicDomain = parsePublicDomain(finalListHtml);
      online.activityUrl = publicDomain ? `${publicDomain}/activity?type=currency&activityId=${activityId}&submitType=activity` : null;
      online.status = 'published';
      online.publishedAt = new Date().toISOString();
      this.saveManifest(manifestFile, manifest);
    } else { this.saveManifest(manifestFile, manifest); }
    this.updateInfoFile(folder, manifest);
    return { activityId, activityUrl: online.activityUrl, status: online.status, configuredOfferings: online.configuredOfferings };
  }

  updateInfoFile(folder, manifest) {
    const infoFile = path.join(folder, '活动信息.txt');
    let text = fs.existsSync(infoFile) ? fs.readFileSync(infoFile, 'utf8').replace(/\r?\n平台活动：[\s\S]*$/m, '') : `活动标题：${manifest.source.title}`;
    text = `${text.trim()}\r\n平台活动：${manifest.online.status}\r\n打印标题：${manifest.printTitle}\r\n平台活动编号：${manifest.online.platformActivityId || '无'}\r\n活动链接：${manifest.online.activityUrl || '待获取'}\r\n`;
    if (manifest.contentSelection) text += `有效正文图片：${manifest.contentSelection.includedFiles.join('、')}\r\n排除参与入口图：${manifest.contentSelection.excludedFiles.join('、') || '无'}\r\n`;
    fs.writeFileSync(infoFile, text, 'utf8');
  }

  async close() { if (this.headless && this.browser) await this.browser.close(); }
}

export async function publishToPlatform(options) {
  const publisher = new PlatformPublisher(options);
  try { return await publisher.publish(options); } finally { await publisher.close(); }
}
