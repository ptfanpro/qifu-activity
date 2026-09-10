import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureArticle } from './collector.mjs';
import { finalizeActivity, inferActivityDefaults, loadPresets, validateStageManifest } from './lib.mjs';
import { publishToPlatform, validatePublishInput } from './platform-publisher.mjs';

function argsOf(values) {
  const result = { _: [] };
  for (let index = 0; index < values.length; index += 1) {
    const item = values[index];
    if (!item.startsWith('--')) { result._.push(item); continue; }
    const key = item.slice(2);
    const next = values[index + 1];
    if (!next || next.startsWith('--')) result[key] = true;
    else { result[key] = next; index += 1; }
  }
  return result;
}

function requireArg(args, name) {
  const value = String(args[name] || '').trim();
  if (!value) throw new Error(`缺少参数 --${name}`);
  return value;
}

let uiLogFile = null;
function output(text, error = false) {
  const line = String(text);
  (error ? console.error : console.log)(line);
  if (uiLogFile) fs.appendFileSync(uiLogFile, `${line}\n`, 'utf8');
}
function log(text) { output(`[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${text}`); }

async function main() {
  const args = argsOf(process.argv.slice(2));
  if (args.request) {
    const request = JSON.parse(fs.readFileSync(path.resolve(String(args.request)), 'utf8'));
    Object.assign(args, request);
  }
  uiLogFile = args['ui-log'] ? path.resolve(String(args['ui-log'])) : null;
  if (uiLogFile) {
    fs.mkdirSync(path.dirname(uiLogFile), { recursive: true });
    fs.writeFileSync(uiLogFile, '', 'utf8');
  }
  const command = args._[0];
  const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  if (command === 'capture') {
    const result = await captureArticle({ url: requireArg(args, 'url'), stateRoot: requireArg(args, 'state-root'), log });
    log(`读取完成：${result.manifest.source.title}；正文图 ${result.manifest.assets.body.length} 张。`);
    output(`RESULT_JSON:${JSON.stringify({
      ok: true,
      action: 'capture',
      stageDir: result.stageDir,
      title: result.manifest.source.title,
      bodyCount: result.manifest.assets.body.length,
      warningCount: result.manifest.checks.warnings.length,
    })}`);
    return;
  }
  if (command === 'finalize') {
    const stateRoot = requireArg(args, 'state-root');
    const currentFile = path.join(stateRoot, 'current-stage.json');
    if (!fs.existsSync(currentFile)) throw new Error('请先点击“读取公众号内容”。');
    const current = JSON.parse(fs.readFileSync(currentFile, 'utf8'));
    const offerings = String(args.offerings || '').split('|').map((x) => x.trim()).filter(Boolean);
    const result = finalizeActivity({
      appRoot,
      stageDir: current.stageDir,
      activityRoot: requireArg(args, 'activity-root'),
      title: requireArg(args, 'title'),
      summary: String(args.summary || ''),
      publishTime: String(args['publish-time'] || ''),
      activityType: String(args.type || 'small'),
      offerings,
    });
    writeResult(stateRoot, result);
    try {
      removeCompletedStage(stateRoot, current.stageDir, currentFile);
      log('本机暂存图片已安全清理；正式活动目录不受影响。');
    } catch (error) {
      log(`素材包已生成，但本机暂存清理失败，下次启动会重试：${error.message}`);
    }
    log(result.alreadyExists ? `该公众号链接已经归档：${result.folder}` : `活动素材包已生成：${result.folder}`);
    output(`RESULT_JSON:${JSON.stringify({ ok: true, action: 'finalize', folder: result.folder, alreadyExists: result.alreadyExists })}`);
    return;
  }
  if (command === 'status') {
    const stateRoot = requireArg(args, 'state-root');
    const currentFile = path.join(stateRoot, 'current-stage.json');
    if (!fs.existsSync(currentFile)) {
      output('RESULT_JSON:{"ok":true,"action":"status","stage":null}');
      return;
    }
    const current = JSON.parse(fs.readFileSync(currentFile, 'utf8'));
    const manifest = JSON.parse(fs.readFileSync(path.join(current.stageDir, 'stage-manifest.json'), 'utf8'));
    const checks = validateStageManifest(manifest, current.stageDir);
    output(`RESULT_JSON:${JSON.stringify({ ok: true, action: 'status', stage: { ...current, manifest, checks } })}`);
    return;
  }
  if (command === 'presets') {
    output(`RESULT_JSON:${JSON.stringify({ ok: true, action: 'presets', presets: loadPresets(appRoot) })}`);
    return;
  }
  if (command === 'suggest-schedule') {
    const imageDateEvidence = args['image-date-evidence'] && typeof args['image-date-evidence'] === 'object'
      ? args['image-date-evidence'] : null;
    output(`RESULT_JSON:${JSON.stringify({
      ok: true,
      action: 'suggest-schedule',
      suggestion: inferActivityDefaults({
        title: requireArg(args, 'title'),
        publishTime: String(args['publish-time'] || ''),
        imageDateEvidence,
      }),
    })}`);
    return;
  }
  if (command === 'platform-status') {
    const folder = requireArg(args, 'folder');
    const checked = validatePublishInput(folder, {
      showDate: requireArg(args, 'show-date'), startTime: requireArg(args, 'start-time'),
      endTime: requireArg(args, 'end-time'), appointTime: requireArg(args, 'appoint-time'),
    });
    output(`RESULT_JSON:${JSON.stringify({ ok: true, action: 'platform-status', folder, verification: 'local-cache-only', liveVerified: false, online: checked.manifest.online || null })}`);
    return;
  }
  if (command === 'platform-publish') {
    const folder = requireArg(args, 'folder');
    const offerings = String(args.offerings || '').split('|').map((item) => item.trim()).filter(Boolean);
    const result = await publishToPlatform({
      folder, stateRoot: requireArg(args, 'state-root'), log,
      expectedSourceUrl: requireArg(args, 'expected-source-url'),
      baseUrl: String(args['platform-base-url'] || 'http://admin.stqifu.com'),
      showDate: requireArg(args, 'show-date'), startTime: requireArg(args, 'start-time'),
      endTime: requireArg(args, 'end-time'), appointTime: requireArg(args, 'appoint-time'),
      feastDay: String(args['feast-day'] || ''), confirmOnline: args['draft-only'] !== true,
      printTitle: requireArg(args, 'print-title'),
      activitySort: String(args['activity-sort'] || '60'),
      offerings, activityType: String(args['activity-type'] || ''),
      headless: args.headless === true,
    });
    log(result.status === 'published' ? `祈福平台活动已上架：${result.activityUrl || `活动编号 ${result.activityId}`}` : `平台草稿已保存：活动编号 ${result.activityId}`);
    output(`RESULT_JSON:${JSON.stringify({ ok: true, action: 'platform-publish', ...result })}`);
    return;
  }
  throw new Error('可用命令：capture、finalize、status、presets、suggest-schedule、platform-status、platform-publish');
}

function writeResult(stateRoot, result) {
  fs.mkdirSync(stateRoot, { recursive: true });
  fs.writeFileSync(path.join(stateRoot, 'last-finalize.json'), `${JSON.stringify({ folder: result.folder, at: new Date().toISOString() }, null, 2)}\n`, 'utf8');
}

function removeCompletedStage(stateRoot, stageDir, currentFile) {
  const stageRoot = path.resolve(stateRoot, 'staging');
  const resolved = path.resolve(stageDir);
  const relative = path.relative(stageRoot, resolved);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('拒绝清理不在本机暂存区内的目录。');
  if (fs.existsSync(resolved) && fs.lstatSync(resolved).isSymbolicLink()) throw new Error('拒绝清理符号链接暂存目录。');
  fs.rmSync(resolved, { recursive: true, force: true });
  fs.rmSync(currentFile, { force: true });
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    output(`错误：${String(error?.message || error)}`, true);
    process.exit(1);
  });
