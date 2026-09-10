import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { sha256File, writeJsonAtomic } from '../src/lib.mjs';
import { PublishCheckpoint } from '../src/publish-checkpoint.mjs';
import { PlatformPublisher } from '../src/platform-publisher.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-checkpoint-test-'));
try {
  const file = path.join(root, 'state.json');
  writeJsonAtomic(file, { uploads: 18 });
  const rename = fs.renameSync;
  let calls = 0;
  fs.renameSync = (...args) => {
    calls += 1;
    if (calls < 3) throw Object.assign(new Error('sharing violation'), { code: 'EPERM' });
    return rename(...args);
  };
  try { writeJsonAtomic(file, { uploads: 19 }, { retryDelayMs: 0 }); }
  finally { fs.renameSync = rename; }
  assert.equal(calls, 3, 'a temporary Windows lock must not lose an uploaded image receipt');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { uploads: 19 });
  for (const code of ['EPERM', 'EACCES', 'EBUSY', 'ENOSPC']) {
    calls = 0;
    let failure;
    fs.renameSync = () => { calls += 1; throw Object.assign(new Error(code), { code }); };
    try { writeJsonAtomic(file, { uploads: 20 }, { maxAttempts: 3, retryDelayMs: 0 }); }
    catch (error) { failure = error; }
    finally { fs.renameSync = rename; }
    assert.equal(failure.code, code);
    assert.equal(calls, code === 'ENOSPC' ? 1 : 3, 'non-transient errors must not loop');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { uploads: 19 }, 'old committed file remains intact');
    assert.deepEqual(JSON.parse(fs.readFileSync(failure.tempFile, 'utf8')), { uploads: 20 }, 'complete pending snapshot survives');
  }

  if (process.platform === 'win32') {
    // Exercise a real Windows handle without FileShare.Delete, in addition
    // to injected failures. The child releases it while the writer retries.
    const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '$f = [IO.File]::Open($env:ACTIVITY_TEST_LOCK_FILE, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite); try { [Console]::WriteLine("LOCKED"); Start-Sleep -Milliseconds 350 } finally { $f.Dispose() }'], {
      windowsHide: true, env: { ...process.env, ACTIVITY_TEST_LOCK_FILE: file }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const exited = new Promise((resolve, reject) => { holder.on('error', reject); holder.on('exit', resolve); });
    try {
      await new Promise((resolve, reject) => {
        let output = '';
        holder.on('error', reject);
        holder.on('exit', () => { if (!output.includes('LOCKED')) reject(new Error('Windows lock helper exited before opening file')); });
        holder.stdout.on('data', (chunk) => { output += chunk; if (output.includes('LOCKED')) resolve(); });
      });
      let retries = 0;
      writeJsonAtomic(file, { uploads: 21 }, { onRetry: () => { retries++; } });
      assert.ok(retries > 0, 'a genuine Windows sharing violation was retried');
      assert.equal(await exited, 0);
      assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).uploads, 21);
    } finally {
      if (holder.exitCode === null) holder.kill();
      await exited;
    }
  }

  const folder = path.join(root, 'archive', '34-test');
  const stateRoot = path.join(root, 'local-state');
  fs.mkdirSync(folder, { recursive: true });
  const assets = Array.from({ length: 25 }, (_, i) => {
    const name = i === 0 ? 'cover.jpg' : `${i}.jpg`;
    fs.writeFileSync(path.join(folder, name), `synthetic image ${i}`);
    return { file: name, sha256: sha256File(path.join(folder, name)) };
  });
  const manifestFile = path.join(folder, 'activity-manifest.json');
  const initial = {
    source: { url: 'https://example.test/article', title: '合成活动' },
    assets: { cover: assets[0], body: assets.slice(1) }, offerings: ['供水养净'], online: {},
  };
  writeJsonAtomic(manifestFile, initial);
  const options = {
    folder, stateRoot, expectedSourceUrl: initial.source.url, printTitle: '合成打印标题', offerings: initial.offerings,
    showDate: '2026-09-13', appointTime: '2026-09-13', startTime: '2026-09-10 00:00:00', endTime: '2026-09-13 10:00:00',
  };
  const uploaded = [];
  const logs = [];
  function publisher() {
    const worker = new PlatformPublisher({ stateRoot, log: (line) => logs.push(line) });
    worker.open = async () => {};
    worker.waitForLogin = async () => '';
    worker.upload = async (assetFile) => {
      uploaded.push(path.basename(assetFile));
      return `https://images.test/${uploaded.length}.jpg`;
    };
    worker.getText = async () => { throw new Error('IMAGES_COMPLETE'); };
    return worker;
  }
  // Real publisher loop: server accepted image 19, archive rename remains
  // locked. The local write-ahead snapshot must save it before stopping.
  calls = 0;
  fs.renameSync = (from, to) => {
    if (path.resolve(to) === manifestFile && uploaded.length === 19) {
      calls += 1;
      throw Object.assign(new Error('archive held open'), { code: 'EPERM' });
    }
    return rename(from, to);
  };
  const first = publisher();
  try { await assert.rejects(first.publish(options), /最新上传凭据已保存在本机/); }
  finally { fs.renameSync = rename; }
  assert.equal(calls, 6);
  assert.equal(uploaded.length, 19);
  const archive18 = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  assert.equal(Object.keys(archive18.online.uploads).length, 18);
  const local19 = JSON.parse(fs.readFileSync(first.checkpoint.file, 'utf8')).manifest;
  assert.equal(Object.keys(local19.online.uploads).length, 19);
  await assert.rejects(publisher().publish(options), /IMAGES_COMPLETE/);
  assert.equal(uploaded.length, 25);
  assert.equal(new Set(uploaded).size, 25, 'restart uploads only the six missing images');
  await assert.rejects(publisher().publish(options), /IMAGES_COMPLETE/);
  assert.equal(uploaded.length, 25, 'a second restart does not upload anything');

  const legacy = (value) => {
    const tempFile = path.join(folder, `.activity-manifest.json.28088.${crypto.randomUUID()}.tmp`);
    fs.writeFileSync(tempFile, typeof value === 'string' ? value : JSON.stringify(value));
    return tempFile;
  };
  // Legacy V1.3.11 has no local checkpoint. An older failed attempt may have
  // a different URL; only the newer compatible snapshot is recovered.
  writeJsonAtomic(manifestFile, archive18);
  const older = structuredClone(archive18);
  older.online.updatedAt = new Date(Date.parse(archive18.online.updatedAt) - 1000).toISOString();
  older.online.uploads[assets[0].sha256].url = 'https://images.test/obsolete.jpg';
  legacy(older);
  legacy('{incomplete');
  const foreign = structuredClone(local19);
  foreign.source.url = 'https://example.test/another-article';
  legacy(foreign);
  const store = new PublishCheckpoint({ manifestFile, stateRoot: path.join(root, 'legacy-state'), baseUrl: first.baseUrl });
  assert.equal(Object.keys(store.restore(archive18).online.uploads).length, 19);
  const legacyWorker = publisher();
  await assert.rejects(legacyWorker.publish({ ...options, stateRoot: path.join(root, 'legacy-state') }), /IMAGES_COMPLETE/);
  assert.equal(uploaded.length, 31, 'legacy recovery repeats only the six not recorded in the old snapshot');
  assert.deepEqual(uploaded.slice(25), assets.slice(19).map((asset) => asset.file));

  // A newer conflicting record must never silently select a different ID/URL.
  const conflicted = structuredClone(local19);
  conflicted.online.updatedAt = new Date(Date.parse(local19.online.updatedAt) + 10000).toISOString();
  conflicted.online.uploads[assets[0].sha256].url = 'https://images.test/wrong.jpg';
  const conflictFile = legacy(conflicted);
  const freshStore = new PublishCheckpoint({ manifestFile, stateRoot: path.join(root, 'conflict-state'), baseUrl: first.baseUrl });
  assert.throws(() => freshStore.restore(archive18), /改变了已上传图片凭据/);
  fs.unlinkSync(conflictFile);
  const hasId = structuredClone(archive18);
  hasId.online.platformActivityId = 901;
  assert.throws(() => freshStore.restore(hasId), /活动编号冲突/);
  assert.throws(() => new PublishCheckpoint({ manifestFile, stateRoot: path.join(folder, 'state'), baseUrl: first.baseUrl }), /归档目录之外/);
  // A lock on the local write-ahead file must stop before the archive write;
  // its full pending snapshot is also recoverable in a new process.
  const localLockStore = new PublishCheckpoint({ manifestFile, stateRoot: path.join(root, 'locked-local-state'), baseUrl: first.baseUrl });
  localLockStore.save(structuredClone(local19));
  const beforeLocalLock = fs.readFileSync(manifestFile, 'utf8');
  fs.renameSync = (from, to) => {
    if (path.resolve(to) === path.resolve(localLockStore.file)) throw Object.assign(new Error('local file locked'), { code: 'EBUSY' });
    return rename(from, to);
  };
  try { assert.throws(() => localLockStore.save(structuredClone(local19)), /进度文件保存失败/); }
  finally { fs.renameSync = rename; }
  assert.equal(fs.readFileSync(manifestFile, 'utf8'), beforeLocalLock);
  const resumedLocal = localLockStore.restore(JSON.parse(beforeLocalLock));
  assert.ok(Date.parse(resumedLocal.online.updatedAt) > Date.parse(JSON.parse(beforeLocalLock).online.updatedAt));
  assert.equal(Object.keys(resumedLocal.online.uploads).length, 19);
  fs.writeFileSync(first.checkpoint.file, '{invalid');
  assert.throws(() => first.checkpoint.restore(archive18), /本机发布断点无法读取/);
  assert.match(logs.join('\n'), /自动重试/);
  console.log('断点文件占用回归通过');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
