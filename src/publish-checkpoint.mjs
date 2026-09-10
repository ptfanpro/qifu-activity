import fs from 'node:fs';
import path from 'node:path';
import { sha256Buffer, writeJsonAtomic } from './lib.mjs';

const normalizePath = (file) => process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file);
const timeOf = (manifest) => Date.parse(manifest?.online?.updatedAt) || 0;
const identity = (manifest) => JSON.stringify({ source: manifest?.source, assets: manifest?.assets, createdAt: manifest?.createdAt, folderName: manifest?.folderName });

function temporaryFiles(file) {
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) return [];
  const prefix = `.${path.basename(file)}.`;
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.startsWith(prefix)
      && /^\d+\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/i.test(entry.name.slice(prefix.length)))
    .map((entry) => path.join(dir, entry.name));
}

function readJson(file, required = false) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (cause) {
    if (required) throw new Error('本机发布断点无法读取，已停止，避免丢失已上传记录。', { cause });
    if (cause instanceof SyntaxError || cause.code === 'ENOENT') return null;
    throw cause;
  }
}

function assertCompatible(previous, next) {
  const beforeId = previous.online?.platformActivityId;
  const afterId = next.online?.platformActivityId;
  if (beforeId && Number(beforeId) !== Number(afterId)) throw new Error('发布断点的活动编号冲突，已停止；请保留现场核对。');
  const assets = new Map([next.assets.cover, ...next.assets.body].map((asset) => [asset.sha256, asset]));
  for (const [sha, receipt] of Object.entries(next.online?.uploads || {})) {
    if (!assets.has(sha) || ![next.assets.cover, ...next.assets.body].some((asset) => asset.sha256 === sha && asset.file === receipt?.file)
        || typeof receipt?.url !== 'string' || !/^https?:\/\//i.test(receipt.url)) {
      throw new Error('发布断点中的图片凭据与素材不一致，已停止。');
    }
  }
  for (const [sha, receipt] of Object.entries(previous.online?.uploads || {})) {
    if (receipt.url && next.online?.uploads?.[sha]?.url !== receipt.url) {
      throw new Error('较新的发布断点丢失或改变了已上传图片凭据，已停止；不会重复上传。');
    }
  }
}

export class PublishCheckpoint {
  constructor({ manifestFile, stateRoot, baseUrl, log = () => {} }) {
    if (!stateRoot) throw new Error('缺少本机发布状态目录，已停止。');
    this.manifestFile = path.resolve(manifestFile);
    this.baseUrl = String(baseUrl).replace(/\/$/, '');
    // Resolve existing ancestors so a junction cannot put state back into the
    // activity archive. The UI defaults to LocalAppData, outside the NAS.
    const realPath = (file) => fs.existsSync(file) ? fs.realpathSync(file) : path.join(realPath(path.dirname(file)), path.basename(file));
    const archiveRoot = normalizePath(realPath(path.dirname(path.dirname(this.manifestFile))));
    const localRoot = normalizePath(realPath(path.resolve(stateRoot)));
    const relative = path.relative(archiveRoot, localRoot);
    if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))) {
      throw new Error('发布状态目录必须位于活动归档目录之外的本机目录。');
    }
    const key = sha256Buffer(Buffer.from(`${normalizePath(this.manifestFile)}\n${this.baseUrl}`));
    this.file = path.join(localRoot, 'publish-checkpoints', `${key}.json`);
    this.log = log;
  }

  restore(archive) {
    const candidates = [];
    // Recover the complete snapshot left by V1.3.11's failed rename. Old
    // snapshots are intentionally ignored; an earlier retry may have uploaded
    // the same image again with a different URL.
    for (const file of temporaryFiles(this.manifestFile)) {
      const manifest = readJson(file);
      if (manifest && identity(manifest) === identity(archive) && timeOf(manifest) > timeOf(archive)) candidates.push(manifest);
    }
    const localFiles = [...(fs.existsSync(this.file) ? [this.file] : []), ...temporaryFiles(this.file)];
    for (const file of localFiles) {
      const saved = readJson(file, file === this.file);
      if (!saved) continue;
      if (saved.schemaVersion !== 1 || saved.manifestFile !== normalizePath(this.manifestFile)
          || saved.baseUrl !== this.baseUrl || identity(saved.manifest) !== identity(archive) || !timeOf(saved.manifest)) {
        throw new Error('本机发布断点与当前素材包或平台不一致，已停止。');
      }
      if (timeOf(saved.manifest) >= timeOf(archive)) candidates.push(saved.manifest);
    }
    let latest = archive;
    for (const candidate of candidates.sort((a, b) => timeOf(a) - timeOf(b))) {
      assertCompatible(latest, candidate);
      if (timeOf(candidate) === timeOf(latest) && JSON.stringify(candidate) !== JSON.stringify(latest)) {
        throw new Error('同一时间存在不同的发布断点，已停止，避免选错活动状态。');
      }
      latest = candidate;
    }
    if (latest !== archive) this.log(`已核对并恢复发布断点：${Object.keys(latest.online?.uploads || {}).length} 张图片凭据；续跑将跳过已上传图片。`);
    return latest;
  }

  save(manifest) {
    manifest.online ||= {};
    manifest.online.updatedAt = new Date(Math.max(Date.now(), timeOf(manifest) + 1)).toISOString();
    const retry = ({ code, attempt, maxAttempts }) => {
      if (attempt === 1) this.log(`进度文件暂被占用（${code}），正在自动重试，最多 ${maxAttempts} 次。`);
    };
    // Write-ahead copy: if archiving fails after the platform accepted an
    // upload, its URL and activity ID survive locally for the next process.
    writeJsonAtomic(this.file, {
      schemaVersion: 1, manifestFile: normalizePath(this.manifestFile), baseUrl: this.baseUrl, manifest,
    }, { onRetry: retry });
    try { writeJsonAtomic(this.manifestFile, manifest, { onRetry: retry }); }
    catch (cause) {
      throw new Error('活动归档进度文件仍被占用或无法写入，已安全停止；最新上传凭据已保存在本机。待文件恢复可写后，再点击发布即可续跑，无需重新生成素材包。', { cause });
    }
  }
}
