import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_VERSION, extensionFor, inferActivityDefaults, inspectImage, validateStageManifest, writeJsonAtomic } from './lib.mjs';
import { recognizeExplicitActivityDate } from './image-date-reader.mjs';
import { filterEntryImageTextPairs } from './entry-image-filter.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const sharp = require('sharp');

const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];
const PORT = 9334;
const ENDPOINT = `http://127.0.0.1:${PORT}`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function cleanUrl(value, base) {
  const raw = String(value || '').trim().replace(/&amp;/g, '&');
  if (!raw || raw.startsWith('data:image/gif;base64,R0lGODlhAQABA')) return null;
  try { return base ? new URL(raw, base).href : new URL(raw).href; } catch { return null; }
}

function decodedLinkVariants(value) {
  const variants = [];
  let current = String(value || '').trim().replace(/&amp;/g, '&');
  for (let attempt = 0; current && attempt < 4 && !variants.includes(current); attempt += 1) {
    variants.push(current);
    try {
      const decoded = decodeURIComponent(current);
      if (decoded === current) break;
      current = decoded;
    } catch { break; }
  }
  return variants;
}

export function isPlatformActivityLink(value) {
  const pending = decodedLinkVariants(value);
  const checked = new Set();
  while (pending.length) {
    const candidate = pending.shift();
    if (!candidate || checked.has(candidate)) continue;
    checked.add(candidate);
    let url;
    try { url = new URL(candidate); } catch { continue; }
    const host = url.hostname.toLowerCase();
    if ((host === 'stqifu.com' || host.endsWith('.stqifu.com')) && /^\/activity(?:\/|$)/i.test(url.pathname)) return true;
    for (const [, nested] of url.searchParams) {
      for (const variant of decodedLinkVariants(nested)) {
        if (/^https?:\/\//i.test(variant) && !checked.has(variant)) pending.push(variant);
      }
    }
  }
  return false;
}

export function selectPlatformActivityEntryExclusions(items, baseUrl = '') {
  const normalized = (items || []).map((item) => {
    const candidates = [...new Set([
      ...(Array.isArray(item.linkCandidates) ? item.linkCandidates : []),
      item.linkUrl,
    ].map((value) => String(value || '').trim()).filter(Boolean))];
    const activityLink = candidates.find((value) => isPlatformActivityLink(value)) || '';
    return {
      ...item,
      url: cleanUrl(item.url, baseUrl),
      linkUrl: activityLink ? (cleanUrl(activityLink, baseUrl) || activityLink) : null,
      activityLink,
      ratio: Number(item.ratio) || null,
    };
  }).filter((item) => item.url);

  const exclusions = new Map();
  normalized.forEach((item, index) => {
    if (!item.activityLink) return;
    exclusions.set(index, { ...item, reason: 'platform-activity-linked-image' });
    const prompt = normalized[index - 1];
    if (prompt && !prompt.activityLink && prompt.ratio && prompt.ratio <= 0.35) {
      exclusions.set(index - 1, {
        ...prompt,
        linkUrl: item.linkUrl,
        reason: 'platform-activity-entry-prompt',
      });
    }
  });
  const excludedIndexes = [...exclusions.keys()].sort((left, right) => left - right);
  return {
    bodyItems: normalized,
    excludedItems: excludedIndexes.map((index) => exclusions.get(index)),
    includedItems: normalized.filter((_, index) => !exclusions.has(index)),
  };
}

async function connectOrLaunch(profileDir, log) {
  let browser = await chromium.connectOverCDP(ENDPOINT, { timeout: 1200 }).catch(() => null);
  if (browser) {
    log('已复用活动助手专用 Edge，不会打开新窗口。');
    return browser;
  }
  const edge = EDGE_CANDIDATES.find((item) => fs.existsSync(item));
  if (!edge) throw new Error('没有找到 Microsoft Edge。');
  fs.mkdirSync(profileDir, { recursive: true });
  const child = spawn(edge, [
    `--remote-debugging-port=${PORT}`,
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    'about:blank',
  ], { detached: true, stdio: 'ignore', windowsHide: false });
  child.unref();
  const deadline = Date.now() + 15000;
  while (!browser && Date.now() < deadline) {
    await sleep(300);
    browser = await chromium.connectOverCDP(ENDPOINT, { timeout: 1000 }).catch(() => null);
  }
  if (!browser) throw new Error('活动助手专用 Edge 已启动，但无法连接。请关闭该窗口后重试。');
  log('已启动活动助手专用 Edge；之后会持续复用同一窗口。');
  return browser;
}

async function choosePage(context) {
  const pages = context.pages().filter((page) => !page.isClosed());
  return pages.find((page) => page.url() === 'about:blank') || pages[0] || context.newPage();
}

async function scrollArticle(page) {
  await page.evaluate(async () => {
    for (let position = 0; position < document.documentElement.scrollHeight; position += Math.max(500, window.innerHeight * 0.8)) {
      window.scrollTo(0, position);
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    window.scrollTo(0, 0);
  });
  await sleep(500);
}

async function extractArticle(page) {
  return page.evaluate(() => {
    const meta = (name, property = false) => document.querySelector(`meta[${property ? 'property' : 'name'}="${name}"]`)?.content?.trim() || '';
    const root = document.querySelector('#js_content') || document.querySelector('.rich_media_content') || document.querySelector('article') || document.body;
    const title = document.querySelector('#activity-name')?.textContent?.trim()
      || meta('og:title', true)
      || document.querySelector('h1')?.textContent?.trim()
      || document.title.trim();
    const summary = meta('og:description', true)
      || meta('description')
      || (root?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 160);
    const publishTime = document.querySelector('#publish_time')?.textContent?.trim()
      || document.querySelector('.rich_media_meta_text')?.textContent?.trim()
      || '';
    const coverUrl = meta('og:image', true) || meta('twitter:image') || '';
    const bodyItems = [...root.querySelectorAll('img')]
      .map((img) => {
        const linkCandidates = [];
        const linkAttributes = [
          'href', 'data-link', 'data-href', 'data-url', 'data-target-url', 'data-targeturl',
          'data-jump-url', 'data-jumpurl', 'data-redirect-url', 'data-redirecturl',
        ];
        let node = img;
        while (node && root.contains(node)) {
          for (const attribute of linkAttributes) {
            const value = node.getAttribute?.(attribute);
            if (value) linkCandidates.push(value);
          }
          node = node.parentElement;
        }
        const declaredRatio = Number.parseFloat(img.getAttribute('data-ratio') || '');
        const width = Number.parseFloat(img.getAttribute('data-w') || img.getAttribute('width') || '') || img.naturalWidth;
        const height = Number.parseFloat(img.getAttribute('data-h') || img.getAttribute('height') || '') || img.naturalHeight;
        return {
          url: img.getAttribute('data-src') || img.getAttribute('data-original') || img.currentSrc || img.src || '',
          linkCandidates,
          ratio: Number.isFinite(declaredRatio) && declaredRatio > 0 ? declaredRatio : (width > 0 && height > 0 ? height / width : null),
        };
      })
      .filter((item) => item.url);
    return { title, summary, publishTime, coverUrl, bodyItems };
  });
}

async function pageNeedsLogin(page) {
  const currentUrl = page.url();
  if (/\/cgi-bin\/(?:loginpage|home)/i.test(currentUrl)) return true;
  return page.locator([
    'input[name="account"]',
    'input[name="password"]',
    '.login__type__container',
    '.login_form',
  ].join(',')).count().then((count) => count > 0).catch(() => false);
}

async function waitForArticle(page, log) {
  const deadline = Date.now() + 10 * 60 * 1000;
  const ordinaryPageDeadline = Date.now() + 8000;
  let waitingForLogin = false;
  while (Date.now() < deadline) {
    const needsLogin = await pageNeedsLogin(page);
    if (needsLogin) {
      if (!waitingForLogin) {
        waitingForLogin = true;
        log('页面要求公众号登录，请在活动助手专用 Edge 中完成登录；程序会自动继续。');
      }
      await sleep(1000);
      continue;
    }

    await scrollArticle(page);
    const extracted = await extractArticle(page);
    const selection = selectPlatformActivityEntryExclusions(extracted.bodyItems, page.url());
    const excludedActivityLinkImages = selection.excludedItems;
    const bodyUrls = selection.includedItems.map((item) => item.url);
    if (extracted.title && bodyUrls.length) {
      log(waitingForLogin ? '检测到登录完成，已进入公众号正文。' : '该链接当前可直接访问，无需重复登录。');
      if (excludedActivityLinkImages.length) log(`已识别并跳过 ${excludedActivityLinkImages.length} 张指向祈福平台活动的公众号入口图；不会下载、编号或写入活动详情。`);
      return { extracted, bodyItems: selection.includedItems, bodyUrls, excludedActivityLinkImages };
    }
    if (!waitingForLogin && Date.now() >= ordinaryPageDeadline) {
      throw new Error('当前页面不是可读取的公众号正文，也没有出现登录页。请检查文章或草稿预览地址是否完整。');
    }
    await sleep(1000);
  }
  throw new Error('等待公众号登录超过 10 分钟，请重新点击“读取公众号内容”。');
}

async function downloadBuffer(context, page, url) {
  if (url.startsWith('data:')) {
    const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(url);
    if (!match) throw new Error('无法解析内嵌图片');
    return { buffer: match[2] ? Buffer.from(match[3], 'base64') : Buffer.from(decodeURIComponent(match[3])), contentType: match[1] || '' };
  }
  const response = await context.request.get(url, {
    headers: { Referer: page.url(), 'User-Agent': await page.evaluate(() => navigator.userAgent) },
    timeout: 30000,
    failOnStatusCode: false,
  });
  if (!response.ok()) throw new Error(`下载失败 HTTP ${response.status()}`);
  return { buffer: await response.body(), contentType: response.headers()['content-type'] || '' };
}

async function saveImage(context, page, url, baseName, stageDir) {
  const { buffer, contentType } = await downloadBuffer(context, page, url);
  if (buffer.length < 64) throw new Error('图片内容为空');
  let meta;
  try { meta = await sharp(buffer, { animated: true }).metadata(); } catch { throw new Error('下载内容不是有效图片'); }
  const ext = extensionFor(meta.format, contentType);
  const file = `${baseName}${ext}`;
  const fullPath = path.join(stageDir, file);
  fs.writeFileSync(fullPath, buffer);
  return inspectImage(fullPath, { stageFile: file, sourceUrl: url, contentType });
}

export async function captureArticle({ url, stateRoot, log = console.log, headless = false, readEntryText }) {
  const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  if (!/^https?:\/\//i.test(url)) throw new Error('请输入以 http:// 或 https:// 开头的公众号文章/预览地址。');
  fs.mkdirSync(stateRoot, { recursive: true });
  const stageRoot = path.join(stateRoot, 'staging');
  fs.mkdirSync(stageRoot, { recursive: true });
  const staleBefore = Date.now() - 24 * 60 * 60 * 1000;
  for (const entry of fs.readdirSync(stageRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const candidate = path.join(stageRoot, entry.name);
    try {
      if (fs.statSync(candidate).mtimeMs < staleBefore) fs.rmSync(candidate, { recursive: true, force: true });
    } catch {}
  }
  const stageId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomUUID()}`;
  const stageDir = path.join(stageRoot, stageId);
  fs.mkdirSync(stageDir);

  let success = false;
  let ownedBrowser = null;
  try {
    const profileDir = path.join(stateRoot, 'browser-profile');
    let browser;
    let context;
    if (headless) {
      const edge = EDGE_CANDIDATES.find((item) => fs.existsSync(item));
      if (!edge) throw new Error('没有找到 Microsoft Edge。');
      browser = await chromium.launch({ headless: true, executablePath: edge });
      ownedBrowser = browser;
      context = await browser.newContext();
    } else {
      browser = await connectOrLaunch(profileDir, log);
      context = browser.contexts()[0];
    }
    if (!context) throw new Error('专用 Edge 没有可用的浏览器上下文。');
    const page = await choosePage(context);
    log('正在打开公众号文章或草稿预览……');
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await sleep(800);
    const article = await waitForArticle(page, log);
    const { extracted } = article;
    const textSelection = await filterEntryImageTextPairs({
      appRoot, items: article.bodyItems,
      getImage: async (item) => (await downloadBuffer(context, page, item.url)).buffer,
      readText: readEntryText,
    });
    const bodyUrls = textSelection.includedItems.map((item) => item.url);
    if (!bodyUrls.length) throw new Error('排除入口图后没有可用正文图片，请检查文章。');
    const excludedActivityLinkImages = [...article.excludedActivityLinkImages, ...textSelection.excludedItems];
    if (textSelection.excludedItems.length) log(`入口图文字核验已额外排除 ${textSelection.excludedItems.length} 张“点击下方图片/点击参与”图片，不会写入素材包或上传平台。`);
    let coverUrl = cleanUrl(extracted.coverUrl, page.url());
    if (excludedActivityLinkImages.some((item) => item.url === coverUrl)) coverUrl = null;
    log(`已读取标题；正文图片 ${bodyUrls.length} 张，开始下载并校验。`);

    const body = [];
    for (let index = 0; index < bodyUrls.length; index += 1) {
      log(`正在下载正文图片 ${index + 1}/${bodyUrls.length}`);
      body.push(await saveImage(context, page, bodyUrls[index], `body-${String(index + 1).padStart(3, '0')}`, stageDir));
    }
    let cover;
    let coverSource = 'og:image';
    if (coverUrl) {
      try { cover = await saveImage(context, page, coverUrl, 'cover-source', stageDir); }
      catch (error) { log(`封面下载失败，将使用正文首图作为封面：${error.message}`); }
    }
    if (!cover) {
      cover = { ...body[0] };
      coverSource = 'fallback-first-body-image';
    }
    cover.sourceRelation = coverSource;

    const manifest = {
      schemaVersion: 1,
      assistantVersion: APP_VERSION,
      capturedAt: new Date().toISOString(),
      source: {
        url: page.url(),
        requestedUrl: url,
        type: /mp\.weixin\.qq\.com/i.test(page.url()) ? 'wechat-public-account' : 'web-preview',
        title: extracted.title.trim(),
        summary: extracted.summary.trim(),
        publishTime: extracted.publishTime.trim() || null,
        exclusions: {
          platformActivityLinkedImages: excludedActivityLinkImages.map((item) => ({
            sourceUrl: item.url,
            linkUrl: item.linkUrl,
            reason: item.reason,
          })),
        },
      },
      assets: { cover, body },
    };
    log('正在从正文图片识别明确标注的公历活动日期……');
    const imageDateEvidence = recognizeExplicitActivityDate({ appRoot, stageDir, assets: manifest.assets });
    if (imageDateEvidence.status === 'recognized') {
      log(`图片活动日期已识别：${imageDateEvidence.eventDate}（${imageDateEvidence.sourceFile}）。`);
    } else if (imageDateEvidence.status === 'conflict') {
      log('图片中识别到互相冲突的公历日期，将停止自动选择并提示人工核对。');
    } else {
      log('图片中未可靠识别到完整公历日期，将使用标题日期兜底；仍无法确定时请人工填写。');
    }
    manifest.suggestions = {
      platform: inferActivityDefaults({
        title: manifest.source.title,
        publishTime: manifest.source.publishTime,
        imageDateEvidence,
      }),
    };
    manifest.checks = validateStageManifest(manifest, stageDir);
    if (!manifest.checks.complete) throw new Error(manifest.checks.issues.join('；'));
    writeJsonAtomic(path.join(stageDir, 'stage-manifest.json'), manifest);
    writeJsonAtomic(path.join(stateRoot, 'current-stage.json'), { stageDir, capturedAt: manifest.capturedAt, sourceUrl: manifest.source.url });
    success = true;
    return { stageDir, manifest };
  } finally {
    if (ownedBrowser) await ownedBrowser.close().catch(() => {});
    if (!success) fs.rmSync(stageDir, { recursive: true, force: true });
  }
}
