import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APP_VERSION,
  finalizeActivity,
  inferActivityDefaults,
  inferFestivalName,
  loadPresets,
  nextActivityNumber,
  sanitizeTitle,
  sha256File,
  validateStageManifest,
  writeJsonAtomic,
} from '../src/lib.mjs';
import { captureArticle, isPlatformActivityLink, selectPlatformActivityEntryExclusions } from '../src/collector.mjs';
import { chooseExplicitActivityDate, extractExplicitSolarDates } from '../src/image-date-reader.mjs';
import { ACTIVITY_TYPE_LABELS, buildExistingActivityEditForm, normalizePlatformName, parseActivityRows, parseConfiguredSupports, parseSupportCatalog, validatePublishInput } from '../src/platform-publisher.mjs';
import { publishToPlatform, PlatformPublisher, removeEntryImagesFromContent } from '../src/platform-publisher.mjs';
import './checkpoint-tests.mjs';
import './entry-image-tests.mjs';

const require = createRequire(import.meta.url);
const sharp = require('sharp');

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'prayer-activity-test-'));
try {
  assert.equal(APP_VERSION, '1.3.15');
  assert.equal(isPlatformActivityLink('https://www.stqifu.com/activity?type=currency&activityId=1097'), true);
  assert.equal(isPlatformActivityLink('http://stqifu.com/activity/1097'), true);
  assert.equal(isPlatformActivityLink('https://admin.stqifu.com/activity/list/currency'), true);
  assert.equal(isPlatformActivityLink('https://mp.weixin.qq.com/mp/redirect?url=https%3A%2F%2Fwww.stqifu.com%2Factivity%3FactivityId%3D1097'), true);
  assert.equal(isPlatformActivityLink('https://example.test/redirect?target=https%253A%252F%252Fstqifu.com%252Factivity%253FactivityId%253D1098'), true);
  assert.equal(isPlatformActivityLink('https://mp.weixin.qq.com/s/abc'), false);
  assert.equal(isPlatformActivityLink('https://www.stqifu.com/notice/1'), false);
  assert.deepEqual(selectPlatformActivityEntryExclusions([
    { url: 'https://img.test/body.jpg', ratio: 1.7 },
    { url: 'https://img.test/prompt.jpg', ratio: 0.147 },
    { url: 'https://img.test/entry.jpg', ratio: 0.36, linkCandidates: ['https://mp.weixin.qq.com/mp/redirect?url=https%3A%2F%2Fwww.stqifu.com%2Factivity%3FactivityId%3D1097'] },
    { url: 'https://img.test/ordinary-linked.jpg', ratio: 0.2, linkCandidates: ['https://example.test/notice'] },
  ]).excludedItems.map((item) => item.reason), [
    'platform-activity-entry-prompt',
    'platform-activity-linked-image',
  ]);
  const presets = loadPresets(appRoot);
  assert.deepEqual(presets.presetOrder, ['small', 'large', 'zhongyuan', 'qingming']);
  assert.deepEqual(presets.small.offerings, ['莲花祈福灯', '供水养净', '长生禄位', '莲花灯7盏']);
  assert.deepEqual(presets.large.offerings, ['莲花祈福灯', '供水养净', '长生禄位', '莲花灯7盏', '莲花灯49盏', '莲花灯108盏']);
  assert.deepEqual(presets.zhongyuan.offerings, ['供水养净', '莲花祈福灯', '往生极乐灯', '长生禄位', '往生莲位', '莲花灯7盏', '莲花灯49盏', '莲花灯108盏']);
  assert.deepEqual(presets.qingming.offerings, ['莲花祈福灯', '往生极乐灯', '往生莲位', '长生禄位', '往生灯7盏', '往生灯49盏']);
  assert.equal(ACTIVITY_TYPE_LABELS.qingming, '清明节');
  assert.equal(inferFestivalName('【丙午年七月十四】恭迎龙树菩萨圣诞!'), '龙树菩萨圣诞');
  assert.deepEqual(inferActivityDefaults({
    title: '【丙午年七月十四】恭迎龙树菩萨圣诞!',
    publishTime: '2026年8月21日 13:25',
    now: new Date('2026-08-21T13:25:00+08:00'),
  }), {
    eventDate: '2026-08-26', eventDateSource: 'title-lunar-date', eventDateText: '七月十四',
    imageDateEvidence: null,
    showDate: '2026-08-26', startTime: '2026-08-21 00:00:00', endTime: '2026-08-26 10:00:00',
    appointTime: '2026-08-26', paiweiStartTime: '2026-08-26 00:00:00', feastDay: '龙树菩萨圣诞',
  });
  assert.deepEqual(extractExplicitSolarDates('龙树菩萨圣诞日 2026 年 9 月 5 日 星期六'), [
    { eventDate: '2026-09-05', matchedText: '2026年9月5日' },
  ]);
  assert.deepEqual(extractExplicitSolarDates('活动说明 2026 年 9 月 2 期'), [],
    'an OCR fragment without 日 must not become a confident activity date');
  const imageDateEvidence = chooseExplicitActivityDate([
    { text: '黄帝纪元4723年 龙树菩萨圣诞日 2026 年 9 月 5 日 星期六', sourceFile: 'body-001.png', order: 0 },
  ]);
  assert.equal(imageDateEvidence.eventDate, '2026-09-05');
  assert.deepEqual(inferActivityDefaults({
    title: '【丙午年·八月十五】中秋节，恭迎月光菩萨圣诞！',
    publishTime: '2026年9月16日 10:30',
    now: new Date('2026-09-16T10:30:00+08:00'),
    imageDateEvidence: {
      status: 'recognized', eventDate: '2026-09-02', sourceFile: 'body-001.jpg',
      matchedText: '2026年9月2', candidates: [{ eventDate: '2026-09-02', matchedText: '2026年9月2' }],
    },
  }), {
    eventDate: '2026-09-25', eventDateSource: 'title-lunar-date', eventDateText: '八月十五',
    imageDateEvidence: {
      status: 'recognized', eventDate: '2026-09-02', sourceFile: 'body-001.jpg',
      matchedText: '2026年9月2', candidates: [{ eventDate: '2026-09-02', matchedText: '2026年9月2' }],
    },
    showDate: '2026-09-25', startTime: '2026-09-16 00:00:00', endTime: '2026-09-25 10:00:00',
    appointTime: '2026-09-25', paiweiStartTime: '2026-09-25 00:00:00', feastDay: '中秋节',
  });
  assert.deepEqual(inferActivityDefaults({
    title: '【丙午年七月十四】恭迎龙树菩萨圣诞!',
    publishTime: '2026年8月21日 13:25',
    now: new Date('2026-08-21T13:25:00+08:00'),
    imageDateEvidence,
  }), {
    eventDate: '2026-09-05', eventDateSource: 'image-explicit-solar-date', eventDateText: '2026年9月5日',
    imageDateEvidence,
    showDate: '2026-09-05', startTime: '2026-08-21 00:00:00', endTime: '2026-09-05 10:00:00',
    appointTime: '2026-09-05', paiweiStartTime: '2026-09-05 00:00:00', feastDay: '龙树菩萨圣诞',
  });
  const runnerSource = fs.readFileSync(path.join(appRoot, 'src', 'runner.mjs'), 'utf8');
  assert.match(runnerSource, /\.then\(\(\) => process\.exit\(0\)\)/);
  assert.doesNotMatch(runnerSource, /stageDir: result\.stageDir, manifest: result\.manifest/);
  const uiSource = fs.readFileSync(path.join(appRoot, 'ui', 'ActivityAssistant.ps1'), 'utf8');
  assert.match(uiSource, /Get-SelectedActivityType/);
  assert.match(uiSource, /presetOrder/);
  assert.doesNotMatch(uiSource, /SelectedIndex -eq 1/);
  const fixtureCover = await sharp({ create: { width: 1080, height: 582, channels: 3, background: '#b51f33' } }).jpeg().toBuffer();
  const fixtureBody = await sharp({ create: { width: 1080, height: 1920, channels: 3, background: '#efdcb0' } }).jpeg().toBuffer();
  const fixturePrompt = await sharp({ create: { width: 1080, height: 159, channels: 3, background: '#fffdf8' } }).jpeg().toBuffer();
  const fixtureGif = await sharp({ create: { width: 800, height: 1200, channels: 3, background: '#d3aa55' } }).gif().toBuffer();
  const server = http.createServer((request, response) => {
    if (request.url === '/cover.jpg') { response.writeHead(200, { 'Content-Type': 'image/jpeg' }); response.end(fixtureCover); return; }
    if (request.url === '/body.jpg') { response.writeHead(200, { 'Content-Type': 'image/jpeg' }); response.end(fixtureBody); return; }
    if (request.url === '/prompt.jpg') { response.writeHead(200, { 'Content-Type': 'image/jpeg' }); response.end(fixturePrompt); return; }
    if (request.url === '/body.gif') { response.writeHead(200, { 'Content-Type': 'image/gif' }); response.end(fixtureGif); return; }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html><head><title>后备标题</title><meta property="og:title" content="公众号测试活动"><meta property="og:description" content="测试摘要"><meta property="og:image" content="/cover.jpg"></head><body><h1 id="activity-name">公众号测试活动</h1><span id="publish_time">2026-08-21</span><div id="js_content"><img data-src="/body.jpg"><a href="https://www.stqifu.com/activity?activityId=1097"><img data-src="/body.jpg"></a><img data-src="/body.gif"><a data-link="https://stqifu.com/activity?activityId=1098"><img data-src="/body.gif"></a><img data-src="/prompt.jpg" data-ratio="0.147222"><a href="https://mp.weixin.qq.com/mp/redirect?url=https%3A%2F%2Fwww.stqifu.com%2Factivity%3FactivityId%3D1099"><span class="js_jump_icon h5_image_link"><img data-src="/body.jpg"></span></a><img data-src="/prompt.jpg" data-ratio="0.147"><img data-src="/cover.jpg" data-ratio="0.366"></div></body></html>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    const captureLogs = [];
    const captured = await captureArticle({ url: `http://127.0.0.1:${address.port}/article`, stateRoot: path.join(temp, 'capture-state'), headless: true, log: (line) => captureLogs.push(line),
      readEntryText: (_appRoot, files) => files.map((file, index) => ({ path: file, text: index === 0 ? '点击下方图片链接参与供灯' : '点击参与' })),
    });
    assert.equal(captured.manifest.source.title, '公众号测试活动');
    assert.equal(captured.manifest.source.summary, '测试摘要');
    assert.equal(captured.manifest.source.publishTime, '2026-08-21');
    assert.equal(captured.manifest.assets.body.length, 2);
    assert.equal(captured.manifest.source.exclusions.platformActivityLinkedImages.length, 6);
    assert.deepEqual(captured.manifest.source.exclusions.platformActivityLinkedImages.slice(-2).map((item) => item.reason), [
      'activity-entry-text-pair',
      'activity-entry-text-pair',
    ]);
    assert.match(captureLogs.join('\n'), /文字核验.*2 张/);
    assert.equal(captured.manifest.assets.body[1].format, 'gif');
    assert.equal(captured.manifest.checks.complete, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  const activityRoot = path.join(temp, '@活动');
  const stageDir = path.join(temp, 'stage');
  fs.mkdirSync(path.join(activityRoot, '31-旧活动'), { recursive: true });
  fs.mkdirSync(stageDir, { recursive: true });

  await sharp({ create: { width: 1080, height: 582, channels: 3, background: '#b51f33' } }).jpeg({ quality: 88 }).toFile(path.join(stageDir, 'cover-source.jpg'));
  await sharp({ create: { width: 1080, height: 1920, channels: 3, background: '#efdcb0' } }).jpeg({ quality: 88 }).toFile(path.join(stageDir, 'body-001.jpg'));
  fs.copyFileSync(path.join(stageDir, 'body-001.jpg'), path.join(stageDir, 'body-002.jpg'));
  const makeAsset = async (file, sourceUrl) => {
    const meta = await sharp(path.join(stageDir, file)).metadata();
    return { stageFile: file, sourceUrl, contentType: 'image/jpeg', format: meta.format, width: meta.width, height: meta.height, pages: 1, bytes: fs.statSync(path.join(stageDir, file)).size, sha256: sha256File(path.join(stageDir, file)) };
  };
  const stage = {
    schemaVersion: 1,
    assistantVersion: APP_VERSION,
    capturedAt: new Date().toISOString(),
    source: { url: 'https://mp.weixin.qq.com/s/test-fixture', title: '测试：活动 / 标题', summary: '摘要', publishTime: '2026-08-21' },
    assets: {
      cover: await makeAsset('cover-source.jpg', 'https://img.test/cover'),
      body: [await makeAsset('body-001.jpg', 'https://img.test/1'), await makeAsset('body-002.jpg', 'https://img.test/2')],
    },
  };
  stage.checks = validateStageManifest(stage, stageDir);
  assert.equal(stage.checks.complete, true);
  assert.equal(stage.checks.duplicateGroups.length, 1);
  writeJsonAtomic(path.join(stageDir, 'stage-manifest.json'), stage);

  assert.equal(nextActivityNumber(activityRoot), 32);
  assert.equal(sanitizeTitle('测试：活动 / 标题'), '测试：活动 标题');
  const result = finalizeActivity({ appRoot, stageDir, activityRoot, activityType: 'large', title: stage.source.title, summary: stage.source.summary, publishTime: stage.source.publishTime });
  assert.equal(result.alreadyExists, false);
  assert.equal(path.basename(result.folder), '32-测试：活动 标题');
  assert.equal(fs.existsSync(path.join(result.folder, 'cover.jpg')), true);
  assert.equal(fs.existsSync(path.join(result.folder, '01.jpg')), true);
  assert.equal(fs.existsSync(path.join(result.folder, '02.jpg')), true);
  assert.equal(fs.existsSync(path.join(result.folder, 'activity-manifest.json')), true);
  assert.equal(fs.existsSync(path.join(result.folder, '活动信息.txt')), true);
  assert.equal(result.manifest.assets.main.file, '01.jpg');
  assert.equal(result.manifest.offerings.includes('莲花灯108盏'), true);
  assert.equal(result.manifest.checks.duplicateGroups.length, 1);
  assert.equal(validatePublishInput(result.folder, {
    showDate: '2026-08-23', startTime: '2026-08-21 00:00:00',
    endTime: '2026-08-23 10:00:00', appointTime: '2026-08-23',
  }).manifest.source.title, result.manifest.source.title);

  const zhongyuanStageDir = path.join(temp, 'zhongyuan-stage');
  const zhongyuanRoot = path.join(temp, 'zhongyuan-activities');
  fs.mkdirSync(zhongyuanStageDir, { recursive: true });
  for (const file of ['cover-source.jpg', 'body-001.jpg', 'body-002.jpg']) {
    fs.copyFileSync(path.join(stageDir, file), path.join(zhongyuanStageDir, file));
  }
  const zhongyuanStage = JSON.parse(JSON.stringify(stage));
  zhongyuanStage.source.url = 'https://mp.weixin.qq.com/s/zhongyuan-fixture';
  writeJsonAtomic(path.join(zhongyuanStageDir, 'stage-manifest.json'), zhongyuanStage);
  const zhongyuanResult = finalizeActivity({
    appRoot, stageDir: zhongyuanStageDir, activityRoot: zhongyuanRoot,
    activityType: 'zhongyuan', title: '中元节测试活动', summary: '摘要', publishTime: '2026-08-28',
  });
  assert.equal(zhongyuanResult.manifest.activityType, 'zhongyuan');
  assert.equal(zhongyuanResult.manifest.activityTypeLabel, '中元节');
  assert.deepEqual(zhongyuanResult.manifest.offerings, presets.zhongyuan.offerings);

  const qingmingStageDir = path.join(temp, 'qingming-stage');
  const qingmingRoot = path.join(temp, 'qingming-activities');
  fs.mkdirSync(qingmingStageDir, { recursive: true });
  for (const file of ['cover-source.jpg', 'body-001.jpg', 'body-002.jpg']) {
    fs.copyFileSync(path.join(stageDir, file), path.join(qingmingStageDir, file));
  }
  const qingmingStage = JSON.parse(JSON.stringify(stage));
  qingmingStage.source.url = 'https://mp.weixin.qq.com/s/qingming-fixture';
  writeJsonAtomic(path.join(qingmingStageDir, 'stage-manifest.json'), qingmingStage);
  const qingmingResult = finalizeActivity({
    appRoot, stageDir: qingmingStageDir, activityRoot: qingmingRoot,
    activityType: 'qingming', title: '清明节测试活动', summary: '摘要', publishTime: '2026-08-28',
  });
  assert.equal(qingmingResult.manifest.activityType, 'qingming');
  assert.equal(qingmingResult.manifest.activityTypeLabel, '清明节');
  assert.deepEqual(qingmingResult.manifest.offerings, presets.qingming.offerings);

  const activityHtml = `<table><tr><td>901</td><td>9999</td><td>公众号测试活动</td><td>2026-08-21</td><td>2026-09-01</td><td>已下线</td></tr></table>`;
  assert.deepEqual(parseActivityRows(activityHtml), [{ id: 901, sort: '9999', name: '公众号测试活动', state: '已下线' }]);
  const catalogHtml = `<table><tr><td thumb="a.jpg" price="3" remark="灯" name="吉祥祈福灯">59</td><td>吉祥祈福灯</td></tr></table>`;
  assert.deepEqual(parseSupportCatalog(catalogHtml)[0], { id: 59, name: '吉祥祈福灯', price: '3', thumb: 'a.jpg', remark: '灯' });
  assert.equal(normalizePlatformName('供水\u00ad养净'), '供水养净');
  assert.equal(normalizePlatformName(' 供水\u200b养净 '), '供水养净');
  const configuredHtml = `<table><tr><td>77</td><td>1</td><td>59</td><td>吉祥祈福灯</td><td>3</td><td>3</td><td>已上线</td></tr></table>`;
  assert.equal(parseConfiguredSupports(configuredHtml)[0].name, '吉祥祈福灯');
  const editFormFixture = `<form><input id="id" value="1097"><input id="noticeShowTime" value=""><input id="code" value=""><input id="typeLabel" value="祈福"><input id="name" value="测试活动"><input id="shortTitle" value="测试活动"><input id="printTitle" value="测试活动"><textarea id="remark">摘要</textarea><select id="templeId"><option value="8">五台山</option></select><input id="bannerPic" value="https://img.fixture/cover.jpg"><input id="showTime" value="2026-08-23"><input id="feastDay" value="测试节日"><input id="startTime" value="2026-08-21 00:00:00"><input id="endTime" value="2026-08-23 10:00:00"><select id="timeType"><option value="appoint">指定</option></select><textarea id="appointTime">2026-08-23</textarea><input type="checkbox" id="isLockBlessingPray" value="01"><input id="blessingPray" value=""><input type="checkbox" id="isLockBlessingContent" value="01"><input id="blessingContent" value=""><input type="checkbox" id="paiweiSet" value="01" checked><input id="paiweiStartTime" value="2026-08-23 00:00:00"><textarea id="content"><p>详情</p></textarea></form>`;
  const parsedEdit = buildExistingActivityEditForm(editFormFixture, '60');
  assert.equal(parsedEdit.sort, '60');
  assert.equal(parsedEdit.name, '测试活动');
  assert.equal(parsedEdit.remark, '摘要');
  assert.equal(parsedEdit.content, '<p>详情</p>');
  assert.equal(parsedEdit.paiweiSet, '01');
  assert.equal(parsedEdit.isLockBlessingPray, '00');
  for (const [input, expected] of [
    [`<input value="独立 '打印' 标题" id="printTitle">`, "独立 '打印' 标题"],
    [`<input id='printTitle' value='独立 "打印" 标题'>`, '独立 "打印" 标题'],
    [`<input id="printTitle" value="&amp;quot; &#x5409; &gt; 平安">`, '&quot; 吉 > 平安'],
  ]) {
    const edited = buildExistingActivityEditForm(editFormFixture.replace('<input id="printTitle" value="测试活动">', input), '60');
    assert.equal(edited.printTitle, expected, 'custom title survives HTML quoting and attribute order');
    assert.equal(edited.name, '测试活动');
  }

  const platform = { created: false, published: false, uploads: [], supports: [], createCalls: 0, editCalls: 0, createParams: null, activitySort: null, printTitle: '', ignorePrintTitleEdit: false, publishCalls: 0, identityFault: '', ignorePublish: false };
  const htmlAttribute = (value) => String(value).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/'/g,'&#39;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const supportCatalog = result.manifest.offerings.map((name, index) => ({ id: 100 + index, name: name === '供水养净' ? '供水\u00ad养净' : name, price: String(index + 1) }));
  const readBody = (request) => new Promise((resolve) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
  const fixtureServer = http.createServer(async (request, response) => {
    const requestUrl = new URL(request.url, 'http://127.0.0.1');
    const sendHtml = (html) => {
      if (requestUrl.pathname === '/activity/edit' && platform.identityFault === 'edit-id') html = html.replace('id="id" value="901"','id="id" value="999"');
      if (requestUrl.pathname === '/activity/edit' && platform.identityFault === 'cover') html = html.replace(`id="bannerPic" value="${platform.uploads[0]}"`, 'id="bannerPic" value="https://img.fixture/another-cover.jpg"');
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); response.end(html);
    };
    const sendJson = (value) => { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (requestUrl.pathname === '/pic/upload' && request.method === 'POST') {
      await readBody(request); const url = `https://img.fixture/${platform.uploads.length + 1}.jpg`; platform.uploads.push(url); sendJson({ error: 0, url }); return;
    }
    if (requestUrl.pathname === '/activity/add/currency') {
      sendHtml(`<form id="form"><input id="typeLabel" value="圣堂祈福"><select id="templeId"><option value="8">圣堂</option></select><script>$.post('activity/saveActivity/currency')</script></form>`); return;
    }
    if (requestUrl.pathname === '/activity/saveActivity/currency' && request.method === 'POST') {
      const params = new URLSearchParams(await readBody(request));
      if (params.get('method') === 'edit') { platform.editCalls += 1; platform.activitySort = params.get('sort'); }
      else { platform.created = true; platform.createCalls += 1; platform.createParams = params; platform.activitySort = params.get('sort'); }
      if (!platform.ignorePrintTitleEdit) platform.printTitle = params.get('printTitle');
      if (!platform.ignoreContentEdit) platform.content = params.get('content');
      sendJson({ result: { state: 1 } }); return;
    }
    if (requestUrl.pathname === '/activity/list/currency') {
      const row = platform.created && platform.identityFault !== 'missing' ? `<tr><td>901</td><td>${platform.activitySort}</td><td>${platform.identityFault === 'title' ? '另一个活动' : result.manifest.source.title}</td><td>开始</td><td>结束</td><td>${platform.published ? '进行中' : '已下线'}</td></tr>` : '';
      sendHtml(`<html><body><table>${row}${platform.identityFault === 'duplicate' ? row : ''}</table><script>var url = 'https://h5.fixture'+"/activity?type=currency";</script></body></html>`); return;
    }
    if (requestUrl.pathname === '/activity/edit') {
      sendHtml(`<form><input id="id" value="901"><input id="noticeShowTime" value=""><input id="code" value=""><input id="typeLabel" value="圣堂祈福"><input id="name" value="${result.manifest.source.title}"><input id="shortTitle" value="${result.manifest.source.title}"><input id="printTitle" value="${htmlAttribute(platform.printTitle)}"><textarea id="remark">${result.manifest.source.summary}</textarea><select id="templeId"><option value="8">圣堂</option></select><input id="bannerPic" value="${platform.uploads[0] || ''}"><input id="showTime" value="2026-08-23"><input id="feastDay" value="测试节日"><input id="startTime" value="2026-08-21 00:00:00"><input id="endTime" value="2026-08-23 10:00:00"><select id="timeType"><option value="appoint">指定</option></select><textarea id="appointTime">2026-08-23</textarea><input type="checkbox" id="isLockBlessingPray" value="01"><input id="blessingPray" value=""><input type="checkbox" id="isLockBlessingContent" value="01"><input id="blessingContent" value=""><input type="checkbox" id="paiweiSet" value="01" checked><input id="paiweiStartTime" value="2026-08-23 00:00:00"><textarea id="content">${htmlAttribute(platform.content || '<p>详情</p>')}</textarea></form>`); return;
    }
    if (requestUrl.pathname === '/activity/support/add') { sendHtml('<input id="ruleTypeId" value="7001">'); return; }
    if (requestUrl.pathname === '/activity/support/edit') {
      const index = Number(requestUrl.searchParams.get('id')) - 800;
      const item = platform.supports[index];
      sendHtml(item ? `<input id="ruleTypeId" value="7001"><input id="supportId" value="${item.id}"><input id="activityPrice" value="${item.price}"><input id="startNum" value="0"><input id="minNum" value="1"><input type="radio" name="isChangeNum" value="00" checked>` : '<html></html>'); return;
    }
    if (requestUrl.pathname === '/support') {
      sendHtml(`<table>${supportCatalog.map((item) => `<tr><td thumb="t.jpg" price="${item.price}" remark="" name="${item.name}">${item.id}</td><td>${item.name}</td></tr>`).join('')}</table>`); return;
    }
    if (requestUrl.pathname === '/activity/support/list') {
      sendHtml(`<table>${platform.supports.map((item, index) => `<tr><td>${800 + index}</td><td>${item.sort}</td><td>${item.id}</td><td>${item.name}</td><td>${item.price}</td><td>${item.price}</td><td>已上线</td></tr>`).join('')}</table>`); return;
    }
    if (requestUrl.pathname === '/activity/support/saveSupport' && request.method === 'POST') {
      const params = new URLSearchParams(await readBody(request));
      const item = supportCatalog.find((entry) => String(entry.id) === params.get('supportId'));
      const configuredItem = item && platform.supports.find((entry) => entry.id === item.id);
      if (configuredItem) configuredItem.sort = params.get('sort');
      else if (item) platform.supports.push({ ...item, sort: params.get('sort') });
      sendJson({ result: { state: 1 } }); return;
    }
    if (requestUrl.pathname === '/activity/updateState' && request.method === 'POST') {
      await readBody(request); if (!platform.ignorePublish) platform.published = true; platform.publishCalls += 1; sendJson({ result: { state: 1 } }); return;
    }
    sendHtml('<html></html>');
  });
  await new Promise((resolve) => fixtureServer.listen(0, '127.0.0.1', resolve));
  try {
    const baseUrl = `http://127.0.0.1:${fixtureServer.address().port}`;
    const effectiveOfferings = presets.small.offerings;
    const publishOptions = {
      baseUrl, stateRoot: path.join(temp, 'platform-state'), folder: result.folder, headless: true, log: () => {},
      showDate: '2026-08-23', startTime: '2026-08-21 00:00:00', endTime: '2026-08-23 10:00:00',
      appointTime: '2026-08-23', feastDay: '测试节日', confirmOnline: true,
      offerings: effectiveOfferings, activityType: 'small', activitySort: '60',
      printTitle: '自定义打印：祈愿 & "吉祥" <平安>',
      expectedSourceUrl: result.manifest.source.url,
    };
    // The exact production regression: an old package receives new article UI settings.
    // Assert rejection before both browser activity and local manifest mutation.
    for (const expectedSourceUrl of ['', undefined, 'https://example.test/new-article']) {
      const guard = new PlatformPublisher();
      let sideEffects = 0;
      guard.open = async () => { sideEffects++; throw new Error('UNEXPECTED_BROWSER'); };
      guard.saveManifest = () => { sideEffects++; throw new Error('UNEXPECTED_WRITE'); };
      const before = sha256File(path.join(result.folder, 'activity-manifest.json'));
      await assert.rejects(guard.publish({...publishOptions, expectedSourceUrl}), /文章.*(来源|不一致|素材包)/);
      assert.equal(sideEffects, 0);
      assert.equal(sha256File(path.join(result.folder, 'activity-manifest.json')), before);
    }
    fs.mkdirSync(publishOptions.stateRoot, {recursive:true});
    writeJsonAtomic(path.join(publishOptions.stateRoot, 'current-stage.json'), {stageDir:'missing-stage'});
    await assert.rejects(publishToPlatform(publishOptions), /当前文章.*素材包/);
    assert.equal(platform.uploads.length,0);
    fs.unlinkSync(path.join(publishOptions.stateRoot, 'current-stage.json'));
    for (const printTitle of [undefined, '', '   ']) {
      await assert.rejects(publishToPlatform({...publishOptions, printTitle}), /打印标题/);
      assert.equal(platform.uploads.length,0,'missing title must stop before network writes');
      assert.equal(platform.createCalls,0);
    }
    const published = await publishToPlatform(publishOptions);
    assert.equal(published.status, 'published');
    assert.equal(published.activityId, 901);
    assert.equal(published.activityUrl, 'https://h5.fixture/activity?type=currency&activityId=901&submitType=activity');
    assert.equal(platform.uploads.length, new Set([result.manifest.assets.cover.sha256, ...result.manifest.assets.body.map((asset) => asset.sha256)]).size);
    assert.equal(platform.supports.length, effectiveOfferings.length);
    assert.equal(platform.createCalls, 1);
    assert.equal(platform.createParams.get('sort'), '60');
    assert.equal(platform.createParams.get('printTitle'),publishOptions.printTitle);
    assert.notEqual(platform.createParams.get('printTitle'),platform.createParams.get('name'));
    assert.equal(platform.createParams.get('showTime'), '2026-08-23');
    assert.equal(platform.createParams.get('startTime'), '2026-08-21 00:00:00');
    assert.equal(platform.createParams.get('endTime'), '2026-08-23 10:00:00');
    assert.equal(platform.createParams.get('appointTime'), '2026-08-23');
    assert.equal(platform.createParams.get('feastDay'), '测试节日');
    assert.equal(platform.createParams.get('paiweiSet'), '01');
    assert.equal(platform.createParams.get('paiweiStartTime'), '2026-08-23 00:00:00');
    assert.deepEqual([...platform.supports].sort((a, b) => Number(b.sort) - Number(a.sort)).map((item) => normalizePlatformName(item.name)), effectiveOfferings);
    assert.deepEqual(platform.supports.map((item) => Number(item.sort)), [4, 3, 2, 1]);
    const publishedManifest = JSON.parse(fs.readFileSync(path.join(result.folder, 'activity-manifest.json'), 'utf8'));
    assert.deepEqual(publishedManifest.offerings, effectiveOfferings);
    assert.equal(publishedManifest.offeringSelection.source, 'current-ui-confirmed');
    assert.equal(publishedManifest.online.platformActivityId, 901);
    assert.equal(publishedManifest.online.status, 'published');
    assert.equal(publishedManifest.printTitle,publishOptions.printTitle);
    assert.equal(publishedManifest.online.configuredOfferings.length, effectiveOfferings.length);
    assert.equal(publishedManifest.online.verification.published,true);
    // Missing/ambiguous/foreign remote IDs must stop before any local or online write.
    const beforeIdentity = sha256File(path.join(result.folder, 'activity-manifest.json'));
    for (const fault of ['missing','duplicate','title','edit-id','cover']) {
      platform.identityFault = fault;
      const before = [platform.uploads.length,platform.createCalls,platform.editCalls,platform.publishCalls];
      await assert.rejects(publishToPlatform(publishOptions), /线上.*(编号|身份)/);
      assert.deepEqual([platform.uploads.length,platform.createCalls,platform.editCalls,platform.publishCalls],before);
      assert.equal(sha256File(path.join(result.folder, 'activity-manifest.json')),beforeIdentity);
    }
    platform.identityFault='';
    // An acknowledgement without the matching live row cannot report success.
    platform.published=false;
    platform.ignorePublish=true;
    await assert.rejects(publishToPlatform(publishOptions), /未确认.*已上架/);
    assert.notEqual(JSON.parse(fs.readFileSync(path.join(result.folder,'activity-manifest.json'),'utf8')).online.status,'published');
    platform.ignorePublish=false;
    await publishToPlatform(publishOptions);
    assert.equal(platform.createCalls,1,'failed acknowledgement retry must reuse the same ID');
    const publishesAfterRecovery=platform.publishCalls;
    platform.activitySort = '9999';
    platform.supports.forEach((item, index) => { item.sort = String(index + 1); });
    const repeated = await publishToPlatform(publishOptions);
    assert.equal(repeated.status, 'published');
    assert.equal(platform.createCalls, 1);
    assert.equal(platform.editCalls, 1);
    assert.equal(platform.publishCalls,publishesAfterRecovery,'already live activity must not be published again');
    assert.equal(platform.printTitle,publishOptions.printTitle,'sort-only correction preserves custom print title');
    assert.equal(platform.activitySort, '60');
    assert.equal(platform.uploads.length, new Set([result.manifest.assets.cover.sha256, ...result.manifest.assets.body.map((asset) => asset.sha256)]).size);
    assert.deepEqual(platform.supports.map((item) => Number(item.sort)), [4, 3, 2, 1]);
    // Old/resumed drafts may contain the article title. Explicit current input
    // corrects that same ID, without creating/uploading the material again.
    platform.printTitle=result.manifest.source.title;
    await publishToPlatform({...publishOptions,confirmOnline:false});
    assert.equal(platform.printTitle,publishOptions.printTitle);
    assert.equal(platform.createCalls,1);
    const editsAfterRecovery=platform.editCalls;
    await publishToPlatform({...publishOptions,confirmOnline:false});
    assert.equal(platform.editCalls,editsAfterRecovery,'matching title is not rewritten');
    await publishToPlatform({...publishOptions,printTitle:"新的独立打印标题 '随喜'",confirmOnline:false});
    assert.equal(platform.printTitle,"新的独立打印标题 '随喜'");
    const publishesBeforeFailure=platform.publishCalls;
    platform.ignorePrintTitleEdit=true;
    await assert.rejects(publishToPlatform({...publishOptions,printTitle:'平台没有保存的新标题'}),/打印标题.*复核失败/);
    assert.equal(platform.publishCalls,publishesBeforeFailure,'do not publish after a failed print-title readback');

    // Old packages must also be filtered at publication. Recover the same
    // already-published activity, preserving manual HTML and all upload IDs.
    platform.ignorePrintTitleEdit = false;
    const legacyFolder = path.join(activityRoot, 'legacy-entry-package');
    fs.mkdirSync(legacyFolder);
    for (const asset of [publishedManifest.assets.cover, ...publishedManifest.assets.body]) {
      fs.copyFileSync(path.join(result.folder, asset.file), path.join(legacyFolder, asset.file));
    }
    await sharp({ create: { width: 1080, height: 159, channels: 3, background: '#eeeeee' } }).png().toFile(path.join(legacyFolder, 'prompt.png'));
    await sharp({ create: { width: 1080, height: 395, channels: 3, background: '#aaaaaa' } }).webp().toFile(path.join(legacyFolder, 'entry.webp'));
    const promptAsset = { file: 'prompt.png', width: 1080, height: 159, sha256: sha256File(path.join(legacyFolder, 'prompt.png')) };
    const entryAsset = { file: 'entry.webp', width: 1080, height: 395, sha256: sha256File(path.join(legacyFolder, 'entry.webp')) };
    const legacyManifest = structuredClone(publishedManifest);
    legacyManifest.assets.body.splice(1, 0, promptAsset, entryAsset);
    legacyManifest.online.uploads[promptAsset.sha256] = { file: promptAsset.file, url: 'https://img.fixture/old-prompt.jpg' };
    legacyManifest.online.uploads[entryAsset.sha256] = { file: entryAsset.file, url: 'https://img.fixture/old-entry.webp' };
    writeJsonAtomic(path.join(legacyFolder, 'activity-manifest.json'), legacyManifest);
    const originalContent = `<p>人工保留的说明</p><img src="${platform.uploads[1]}"><p><img src="https://img.fixture/old-prompt.jpg"></p><img src='https://img.fixture/old-entry.webp'><aside>人工附加内容</aside>`;
    platform.content = originalContent;
    const legacyOptions = { ...publishOptions, folder: legacyFolder, printTitle: platform.printTitle,
      readEntryText: (_appRoot, files) => files.map((file, index) => ({ path: file, text: index === 0 ? '点击下方图片链接参与供灯' : '点击参与' })),
    };
    const beforeCleanup = [platform.uploads.length, platform.createCalls, platform.publishCalls];
    await publishToPlatform(legacyOptions);
    assert.equal(platform.content, removeEntryImagesFromContent(originalContent, ['https://img.fixture/old-prompt.jpg', 'https://img.fixture/old-entry.webp']));
    assert.deepEqual([platform.uploads.length, platform.createCalls, platform.publishCalls], beforeCleanup);
    const cleaned = JSON.parse(fs.readFileSync(path.join(legacyFolder, 'activity-manifest.json'), 'utf8'));
    assert.deepEqual(cleaned.contentSelection.excludedFiles, ['prompt.png', 'entry.webp']);
    assert.equal(cleaned.assets.body.length, 4, 'source identity remains stable for checkpoint recovery');
    const editsAfterCleanup = platform.editCalls;
    await publishToPlatform(legacyOptions);
    assert.equal(platform.editCalls, editsAfterCleanup, 'repeated cleanup does not rewrite the activity');
    platform.content = originalContent;
    platform.ignoreContentEdit = true;
    await assert.rejects(publishToPlatform(legacyOptions), /正文复核失败/);
    assert.equal(platform.publishCalls, beforeCleanup[2], 'failed content readback cannot trigger publishing');
  } finally {
    await new Promise((resolve) => fixtureServer.close(resolve));
  }

  const second = finalizeActivity({ appRoot, stageDir, activityRoot, activityType: 'small', title: '另一个标题' });
  assert.equal(second.alreadyExists, true);
  assert.equal(second.folder, result.folder);

  fs.appendFileSync(path.join(stageDir, 'body-002.jpg'), 'tamper');
  const invalid = validateStageManifest(stage, stageDir);
  assert.equal(invalid.complete, false);
  assert.match(invalid.issues.join('；'), /哈希变化/);
  console.log('活动素材核心测试通过');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
