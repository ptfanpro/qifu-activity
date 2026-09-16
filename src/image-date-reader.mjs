import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const pad2 = (value) => String(value).padStart(2, '0');

function validDateKey(year, month, day) {
  const key = `${year}-${pad2(month)}-${pad2(day)}`;
  const date = new Date(`${key}T12:00:00+08:00`);
  if (Number.isNaN(date.valueOf())) return null;
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  return formatter.format(date) === key ? key : null;
}

export function extractExplicitSolarDates(value) {
  const text = String(value || '').replace(/[０-９]/g, (digit) => String(digit.charCodeAt(0) - 0xfee0));
  const results = [];
  const patterns = [
    // OCR often leaves unrelated counters next to a year and month. Requiring
    // the final 日 keeps fragments such as “2026年9月2…” from becoming a
    // confident activity date.
    /(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/g,
    /(20\d{2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})/g,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const eventDate = validDateKey(match[1], match[2], match[3]);
      if (eventDate && !results.some((item) => item.eventDate === eventDate)) {
        results.push({ eventDate, matchedText: match[0].replace(/\s+/g, '') });
      }
    }
  }
  return results;
}

function powershellPath() {
  const windows = process.env.WINDIR || 'C:\\Windows';
  return path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

export function runWindowsOcr(appRoot, files) {
  if (process.platform !== 'win32' || files.length === 0) return [];
  const script = path.join(appRoot, 'ui', 'Read-WindowsOcr.ps1');
  if (!fs.existsSync(script)) return [];
  const listFile = path.join(os.tmpdir(), `prayer-activity-ocr-${process.pid}-${crypto.randomUUID()}.txt`);
  try {
    fs.writeFileSync(listFile, `${files.join('\r\n')}\r\n`, 'utf8');
    const result = spawnSync(powershellPath(), [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
      '-InputListPath', listFile,
    ], { encoding: 'utf8', windowsHide: true, timeout: 90000, maxBuffer: 8 * 1024 * 1024 });
    if (result.error || result.status !== 0) return [];
    return String(result.stdout || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean).flatMap((line) => {
      try { return [JSON.parse(line)]; } catch { return []; }
    });
  } finally {
    fs.rmSync(listFile, { force: true });
  }
}

export function chooseExplicitActivityDate(observations) {
  const hits = [];
  for (const observation of observations || []) {
    for (const candidate of extractExplicitSolarDates(observation.text)) {
      hits.push({ ...candidate, sourceFile: observation.sourceFile, order: observation.order });
    }
  }
  if (hits.length === 0) return { status: 'not-found', eventDate: null, candidates: [] };
  const firstOrder = Math.min(...hits.map((hit) => hit.order));
  const first = hits.filter((hit) => hit.order === firstOrder);
  const dates = [...new Set(first.map((hit) => hit.eventDate))];
  if (dates.length !== 1) {
    return { status: 'conflict', eventDate: null, candidates: hits.map(({ eventDate, sourceFile, matchedText }) => ({ eventDate, sourceFile, matchedText })) };
  }
  const selected = first.find((hit) => hit.eventDate === dates[0]);
  return {
    status: 'recognized',
    eventDate: selected.eventDate,
    sourceFile: selected.sourceFile,
    matchedText: selected.matchedText,
    ocrEngine: 'windows-media-ocr',
    candidates: hits.map(({ eventDate, sourceFile, matchedText }) => ({ eventDate, sourceFile, matchedText })),
  };
}

export function recognizeExplicitActivityDate({ appRoot, stageDir, assets, maxImages = 6 }) {
  const ordered = [];
  const seen = new Set();
  const add = (asset, order) => {
    if (!asset?.stageFile || seen.has(asset.sha256 || asset.stageFile)) return;
    const file = path.join(stageDir, asset.stageFile);
    if (!fs.existsSync(file)) return;
    seen.add(asset.sha256 || asset.stageFile);
    ordered.push({ file, sourceFile: asset.stageFile, order });
  };
  (assets?.body || []).slice(0, maxImages).forEach((asset, index) => add(asset, index));
  add(assets?.cover, maxImages + 1);
  const selected = ordered.slice(0, maxImages);
  const byPath = new Map(selected.map((item) => [path.resolve(item.file).toLowerCase(), item]));
  const ocr = runWindowsOcr(appRoot, selected.map((item) => item.file));
  const observations = ocr.map((item) => {
    const source = byPath.get(path.resolve(item.path).toLowerCase());
    return { text: item.text, sourceFile: source?.sourceFile || path.basename(item.path), order: source?.order ?? 999 };
  });
  return chooseExplicitActivityDate(observations);
}
