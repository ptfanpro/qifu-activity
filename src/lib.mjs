import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const sharp = require('sharp');

export const APP_VERSION = '1.3.14';

const pad2 = (value) => String(value).padStart(2, '0');

function dateKeyInBeijing(value = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(value);
  const item = (type) => parts.find((part) => part.type === type)?.value;
  return `${item('year')}-${item('month')}-${item('day')}`;
}

function parseDateKey(value) {
  const match = /(20\d{2})\D{0,3}(\d{1,2})\D{0,3}(\d{1,2})/.exec(String(value || ''));
  if (!match) return null;
  const key = `${match[1]}-${pad2(match[2])}-${pad2(match[3])}`;
  const date = new Date(`${key}T12:00:00+08:00`);
  return Number.isNaN(date.valueOf()) || dateKeyInBeijing(date) !== key ? null : key;
}

function addDays(dateKey, days) {
  const date = new Date(`${dateKey}T12:00:00+08:00`);
  date.setUTCDate(date.getUTCDate() + days);
  return dateKeyInBeijing(date);
}

function chineseInteger(value) {
  const text = String(value || '').replace(/^初/, '').replace(/^廿/, '二十').replace(/^卅/, '三十');
  const digits = { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (Object.hasOwn(digits, text)) return digits[text];
  if (!text.includes('十')) return null;
  const [left, right] = text.split('十');
  const tens = left ? digits[left] : 1;
  const ones = right ? digits[right] : 0;
  return Number.isInteger(tens) && Number.isInteger(ones) ? tens * 10 + ones : null;
}

function lunarDateFromTitle(title) {
  const match = /(闰?)(正|冬|腊|[一二三四五六七八九十]{1,3})月(初?[一二三四五六七八九十]{1,4}|廿[一二三四五六七八九]?|卅)/.exec(String(title || ''));
  if (!match) return null;
  const month = match[2] === '正' ? 1 : match[2] === '冬' ? 11 : match[2] === '腊' ? 12 : chineseInteger(match[2]);
  const day = chineseInteger(match[3]);
  if (!month || month > 12 || !day || day > 30) return null;
  return { month, day, leap: match[1] === '闰', text: match[0] };
}

function nextMatchingLunarDate(lunar, baseDateKey) {
  const formatter = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { month: 'long', day: 'numeric' });
  for (let offset = 0; offset <= 370; offset += 1) {
    const key = addDays(baseDateKey, offset);
    const parts = formatter.formatToParts(new Date(`${key}T12:00:00+08:00`));
    const monthText = parts.find((part) => part.type === 'month')?.value || '';
    const day = Number(parts.find((part) => part.type === 'day')?.value);
    const leap = monthText.startsWith('闰');
    const monthName = monthText.replace(/^闰/, '').replace(/月$/, '');
    const month = monthName === '正' ? 1 : monthName === '冬' ? 11 : monthName === '腊' ? 12 : chineseInteger(monthName);
    if (month === lunar.month && day === lunar.day && leap === lunar.leap) return key;
  }
  return null;
}

function solarDateFromTitle(title, baseDateKey) {
  const text = String(title || '');
  const full = /(20\d{2})年(\d{1,2})月(\d{1,2})日/.exec(text);
  if (full) return parseDateKey(`${full[1]}-${full[2]}-${full[3]}`);
  const short = /(?:^|[^\d])(\d{1,2})月(\d{1,2})日/.exec(text);
  if (!short) return null;
  const year = Number(baseDateKey.slice(0, 4));
  let candidate = parseDateKey(`${year}-${short[1]}-${short[2]}`);
  if (candidate && candidate < addDays(baseDateKey, -7)) candidate = parseDateKey(`${year + 1}-${short[1]}-${short[2]}`);
  return candidate;
}

export function inferFestivalName(title) {
  const text = String(title || '')
    .replace(/^\s*(?:【[^】]*】|\[[^\]]*\]|（[^）]*）|\([^)]*\))\s*/g, '')
    .split(/[|｜]/)[0]
    .replace(/^\s*(?:恭迎|恭逢|恭祝|敬迎|喜迎|恭贺|礼敬)+\s*/, '')
    .replace(/[!！。；;，,：:\s]+$/g, '')
    .trim();
  const named = /([\u3400-\u9fff·]{2,24}(?:圣诞日|圣诞|成道日|涅槃日|出家日|纪念日|佛诞|法会|节))/.exec(text);
  return (named?.[1] || text).slice(0, 30);
}

export function inferActivityDefaults({ title, publishTime, now = new Date(), imageDateEvidence = null } = {}) {
  const startDate = dateKeyInBeijing(now);
  const publishedDate = parseDateKey(publishTime) || startDate;
  const evidenceText = String(imageDateEvidence?.matchedText || '')
    .replace(/[０-９]/g, (digit) => String(digit.charCodeAt(0) - 0xfee0))
    .replace(/\s+/g, '');
  const completeImageDate = /^20\d{2}年\d{1,2}月\d{1,2}日$/.test(evidenceText)
    || /^20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(evidenceText);
  const imageDate = imageDateEvidence?.status === 'recognized' && completeImageDate
    ? parseDateKey(imageDateEvidence.eventDate) : null;
  const solar = imageDate ? null : solarDateFromTitle(title, publishedDate);
  const lunar = imageDate || solar ? null : lunarDateFromTitle(title);
  const eventDate = imageDate || solar || (lunar ? nextMatchingLunarDate(lunar, publishedDate) : null);
  return {
    eventDate,
    eventDateSource: imageDate ? 'image-explicit-solar-date' : solar ? 'title-solar-date' : eventDate ? 'title-lunar-date' : 'manual-required',
    eventDateText: imageDate ? imageDateEvidence.matchedText || imageDate : solar ? solar : lunar?.text || null,
    imageDateEvidence: imageDateEvidence || null,
    showDate: eventDate,
    startTime: `${startDate} 00:00:00`,
    endTime: eventDate ? `${eventDate} 10:00:00` : null,
    appointTime: eventDate,
    paiweiStartTime: eventDate ? `${eventDate} 00:00:00` : null,
    feastDay: inferFestivalName(title),
  };
}

export function writeJsonAtomic(file, value, { maxAttempts = 6, retryDelayMs = 100, onRetry = () => {} } = {}) {
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20
      || !Number.isFinite(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 1000) {
    throw new Error('无效的文件保存重试设置。');
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  // Flush a complete new snapshot before replacing the previous one. Never
  // unlink/truncate the destination to work around Windows sharing violations.
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', flush: true });
  for (let attempt = 1; ; attempt += 1) {
    try { fs.renameSync(temp, file); return; }
    catch (cause) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(cause.code) || attempt >= maxAttempts) {
        const error = new Error(`进度文件保存失败（${cause.code || 'IO_ERROR'}）；已保留原文件和完整临时记录。`, { cause });
        error.code = cause.code;
        error.tempFile = temp;
        throw error;
      }
      onRetry({ code: cause.code, attempt, maxAttempts });
      if (retryDelayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, retryDelayMs * attempt);
    }
  }
}

export function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function sha256File(file) {
  return sha256Buffer(fs.readFileSync(file));
}

export function sanitizeTitle(value) {
  const text = String(value || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim();
  return (text || '未命名活动').slice(0, 80);
}

export function nextActivityNumber(activityRoot) {
  if (!fs.existsSync(activityRoot)) return 1;
  let max = 0;
  for (const entry of fs.readdirSync(activityRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const match = /^(\d+)-/.exec(entry.name);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return max + 1;
}

export function extensionFor(format, contentType = '') {
  const f = String(format || '').toLowerCase();
  const c = String(contentType || '').toLowerCase();
  if (f === 'gif' || c.includes('gif')) return '.gif';
  if (f === 'png' || c.includes('png')) return '.png';
  if (f === 'webp' || c.includes('webp')) return '.webp';
  if (f === 'avif' || c.includes('avif')) return '.avif';
  return '.jpg';
}

export async function inspectImage(file, extra = {}) {
  const stat = fs.statSync(file);
  const meta = await sharp(file, { animated: true }).metadata();
  if (!meta.width || !meta.height) throw new Error(`无法读取图片尺寸：${file}`);
  return {
    ...extra,
    width: meta.width,
    height: meta.height,
    format: meta.format || null,
    pages: meta.pages || 1,
    bytes: stat.size,
    sha256: sha256File(file),
  };
}

export function duplicateGroups(assets) {
  const byHash = new Map();
  for (const asset of assets) {
    const list = byHash.get(asset.sha256) || [];
    list.push(asset);
    byHash.set(asset.sha256, list);
  }
  return [...byHash.values()]
    .filter((items) => items.length > 1)
    .map((items) => ({ sha256: items[0].sha256, files: items.map((x) => x.file) }));
}

export function loadPresets(appRoot) {
  const file = path.join(appRoot, 'config', 'activity-presets.json');
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  const presetOrder = Array.isArray(value?.presetOrder) ? value.presetOrder.map(String) : ['small', 'large'];
  if (!presetOrder.length || new Set(presetOrder).size !== presetOrder.length) {
    throw new Error('供养物预设顺序为空或包含重复项');
  }
  for (const key of presetOrder) {
    if (!Array.isArray(value?.[key]?.offerings) || value[key].offerings.length === 0) {
      throw new Error(`供养物预设缺失：${key}`);
    }
    if (!String(value[key].label || '').trim()) throw new Error(`供养物预设名称缺失：${key}`);
    const offerings = value[key].offerings.map((name) => String(name).trim()).filter(Boolean);
    if (offerings.length !== value[key].offerings.length || new Set(offerings).size !== offerings.length) {
      throw new Error(`供养物预设包含空项或重复项：${key}`);
    }
  }
  return value;
}

export function validateStageManifest(manifest, stageDir) {
  const issues = [];
  const warnings = [];
  if (!manifest?.source?.url) issues.push('缺少公众号来源地址');
  if (!manifest?.source?.title) issues.push('没有读取到活动标题');
  if (!Array.isArray(manifest?.assets?.body) || manifest.assets.body.length === 0) issues.push('没有读取到正文图片');
  const all = [manifest?.assets?.cover, ...(manifest?.assets?.body || [])].filter(Boolean);
  for (const asset of all) {
    const file = path.join(stageDir, asset.stageFile || '');
    if (!asset.stageFile || !fs.existsSync(file)) issues.push(`图片文件缺失：${asset.stageFile || '未命名'}`);
    else if (sha256File(file) !== asset.sha256) issues.push(`图片哈希变化：${asset.stageFile}`);
    if ((asset.width || 0) < 600) warnings.push(`图片宽度较小（${asset.width}px）：${asset.stageFile}`);
  }
  const duplicates = duplicateGroups(manifest?.assets?.body || []);
  if (duplicates.length) warnings.push(`正文中发现 ${duplicates.length} 组重复图片，已保留原顺序并在清单中标注`);
  return { complete: issues.length === 0, issues, warnings, duplicateGroups: duplicates };
}

function copyVerified(source, target, expectedSha) {
  fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
  const actual = sha256File(target);
  if (actual !== expectedSha) {
    fs.rmSync(target, { force: true });
    throw new Error(`复制后哈希不一致：${path.basename(target)}`);
  }
}

function finalAsset(asset, additions) {
  const { stageFile: _stageFile, ...clean } = asset;
  return { ...clean, ...additions };
}

export function findExistingActivityBySource(activityRoot, sourceUrl) {
  if (!fs.existsSync(activityRoot)) return null;
  for (const entry of fs.readdirSync(activityRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifestFile = path.join(activityRoot, entry.name, 'activity-manifest.json');
    if (!fs.existsSync(manifestFile)) continue;
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
      if (manifest?.source?.url === sourceUrl) return { folder: path.join(activityRoot, entry.name), manifest };
    } catch {}
  }
  return null;
}

export function finalizeActivity({ appRoot, stageDir, activityRoot, title, summary, publishTime, activityType, offerings }) {
  const stageManifestFile = path.join(stageDir, 'stage-manifest.json');
  if (!fs.existsSync(stageManifestFile)) throw new Error('请先读取公众号内容；没有找到暂存清单。');
  const stage = JSON.parse(fs.readFileSync(stageManifestFile, 'utf8'));
  const validation = validateStageManifest(stage, stageDir);
  if (!validation.complete) throw new Error(`素材校验未通过：${validation.issues.join('；')}`);
  fs.mkdirSync(activityRoot, { recursive: true });
  const existing = findExistingActivityBySource(activityRoot, stage.source.url);
  if (existing) return { alreadyExists: true, folder: existing.folder, manifest: existing.manifest };

  const presets = loadPresets(appRoot);
  const requestedType = String(activityType || 'small');
  const type = presets.presetOrder.includes(requestedType) ? requestedType : 'small';
  const finalOfferings = Array.isArray(offerings) && offerings.length
    ? [...new Set(offerings.map((x) => String(x).trim()).filter(Boolean))]
    : presets[type].offerings;
  const finalTitle = sanitizeTitle(title || stage.source.title);
  const folderName = `${nextActivityNumber(activityRoot)}-${finalTitle}`;
  const finalDir = path.join(activityRoot, folderName);
  if (fs.existsSync(finalDir)) throw new Error(`目标活动文件夹已存在：${finalDir}`);
  fs.mkdirSync(finalDir);
  try {
    const finalAssets = [];
    const coverSource = path.join(stageDir, stage.assets.cover.stageFile);
    const coverExt = extensionFor(stage.assets.cover.format, stage.assets.cover.contentType);
    const coverName = `cover${coverExt}`;
    copyVerified(coverSource, path.join(finalDir, coverName), stage.assets.cover.sha256);
    finalAssets.push(finalAsset(stage.assets.cover, { role: 'cover', file: coverName, order: 0 }));

    for (let index = 0; index < stage.assets.body.length; index += 1) {
      const asset = stage.assets.body[index];
      const ext = extensionFor(asset.format, asset.contentType);
      const finalName = `${String(index + 1).padStart(2, '0')}${ext}`;
      copyVerified(path.join(stageDir, asset.stageFile), path.join(finalDir, finalName), asset.sha256);
      finalAssets.push(finalAsset(asset, { role: index === 0 ? 'main' : 'body', file: finalName, order: index + 1 }));
    }

    const bodyFinal = finalAssets.filter((x) => x.order > 0);
    const manifest = {
      schemaVersion: 1,
      assistantVersion: APP_VERSION,
      createdAt: new Date().toISOString(),
      folderName,
      source: {
        ...stage.source,
        title: finalTitle,
        summary: String(summary ?? stage.source.summary ?? '').trim(),
        publishTime: String(publishTime ?? stage.source.publishTime ?? '').trim() || null,
      },
      activityType: type,
      activityTypeLabel: presets[type].label,
      offerings: finalOfferings,
      suggestions: {
        platform: inferActivityDefaults({
          title: finalTitle,
          publishTime: String(publishTime ?? stage.source.publishTime ?? '').trim(),
          imageDateEvidence: stage.suggestions?.platform?.imageDateEvidence || null,
        }),
      },
      assets: {
        cover: finalAssets[0],
        main: bodyFinal[0],
        body: bodyFinal,
      },
      checks: {
        complete: true,
        missing: [],
        duplicateGroups: duplicateGroups(bodyFinal),
        warnings: validation.warnings,
        bodyImageCount: bodyFinal.length,
        assetSetSha256: sha256Buffer(Buffer.from(finalAssets.map((x) => `${x.order}:${x.sha256}`).join('\n'))),
      },
      online: {
        platformActivityId: null,
        activityUrl: null,
        status: 'pending-platform-creation',
      },
    };
    writeJsonAtomic(path.join(finalDir, 'activity-manifest.json'), manifest);
    const info = [
      `活动标题：${manifest.source.title}`,
      `公众号来源：${manifest.source.url}`,
      `发布时间：${manifest.source.publishTime || '未读取到'}`,
      `摘要：${manifest.source.summary || '无'}`,
      `活动类型：${manifest.activityTypeLabel}`,
      `供养物：${manifest.offerings.join('、')}`,
      `封面图：${manifest.assets.cover.file}`,
      `主图：${manifest.assets.main.file}`,
      `正文图：${manifest.assets.body.map((x) => x.file).join('、')}`,
      `校验：通过；${manifest.checks.duplicateGroups.length} 组重复图；${manifest.checks.warnings.length} 条提示`,
      '平台活动：尚未创建',
    ].join('\r\n');
    fs.writeFileSync(path.join(finalDir, '活动信息.txt'), `${info}\r\n`, 'utf8');
    return { alreadyExists: false, folder: finalDir, manifest };
  } catch (error) {
    fs.rmSync(finalDir, { recursive: true, force: true });
    throw error;
  }
}
