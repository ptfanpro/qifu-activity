import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { runWindowsOcr } from './image-date-reader.mjs';

const sharp = createRequire(import.meta.url)('sharp');
const normalizedText = (value) => String(value || '').normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu, '');
const ratioOf = (item) => Number(item.ratio) || (item.width > 0 && item.height > 0 ? item.height / item.width : 0);

export function entryImageCandidatePairs(items) {
  const pairs = [];
  for (let i = 0; i < items.length - 1; i += 1) {
    const prompt = ratioOf(items[i]);
    const entry = ratioOf(items[i + 1]);
    if (prompt > 0 && prompt <= 0.35 && entry >= 0.2 && entry <= 0.65) pairs.push([i, i + 1]);
  }
  return pairs;
}

export function selectEntryImageTextPairs(items, observations) {
  const texts = new Map(observations.map((item) => [item.index, normalizedText(item.text)]));
  const excluded = new Set();
  for (const [prompt, entry] of entryImageCandidatePairs(items)) {
    if (!/^点击(?:下方图片|下面图片|下图)(?:链接)?/.test(texts.get(prompt) || '')) continue;
    if (!/(?:点击参与|立即参与|参与供灯)/.test(texts.get(entry) || '')) {
      throw new Error('已识别到“点击下方图片”说明，但未能确认紧随的参与图片，已停止，请核对这组入口图。');
    }
    excluded.add(prompt);
    excluded.add(entry);
  }
  return {
    includedItems: items.filter((_, index) => !excluded.has(index)),
    excludedItems: [...excluded].sort((a, b) => a - b).map((index) => ({ ...items[index], reason: 'activity-entry-text-pair' })),
  };
}

// Only narrow prompt/banner pairs are inspected. Candidate bytes stay in
// machine-local temporary storage; excluded images never enter the new package.
export async function filterEntryImageTextPairs({ appRoot, items, getImage, readText = runWindowsOcr }) {
  const indexes = [...new Set(entryImageCandidatePairs(items).flat())];
  if (!indexes.length) return { includedItems: items, excludedItems: [] };
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-entry-check-'));
  try {
    const files = [];
    for (const index of indexes) {
      const file = path.join(temp, `${index}.png`);
      const buffer = await getImage(items[index]);
      await sharp(buffer, { animated: false }).rotate().resize({ width: 1600, withoutEnlargement: true }).png().toFile(file);
      files.push(file);
    }
    const results = await readText(appRoot, files);
    const byPath = new Map(results.map((item) => [path.resolve(item.path).toLowerCase(), item]));
    const observations = files.map((file, order) => {
      const result = byPath.get(path.resolve(file).toLowerCase());
      if (!result || result.error) throw new Error('入口图片文字核验未完成，已停止；请检查本机 OCR 后重试。');
      return { index: indexes[order], text: result.text };
    });
    return selectEntryImageTextPairs(items, observations);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
