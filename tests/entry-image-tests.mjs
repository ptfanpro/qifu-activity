import assert from 'node:assert/strict';
import { entryImageCandidatePairs, selectEntryImageTextPairs } from '../src/entry-image-filter.mjs';
import { removeEntryImagesFromContent } from '../src/platform-publisher.mjs';

const items = [
  { file: '01.jpg', width: 1080, height: 1921 },
  { file: '02.jpg', width: 1080, height: 1626 },
  { file: '03.jpg', width: 1080, height: 159 },
  { file: '04.webp', width: 1080, height: 395 },
  { file: '05.jpg', width: 1080, height: 1081 },
];
assert.deepEqual(entryImageCandidatePairs(items), [[2, 3]]);
assert.deepEqual(selectEntryImageTextPairs(items, [
  { index: 2, text: '点击 下方 图片 链接 参与供灯' },
  { index: 3, text: '【点击参与】' },
]).includedItems.map((item) => item.file), ['01.jpg', '02.jpg', '05.jpg']);
assert.equal(selectEntryImageTextPairs(items, [
  { index: 2, text: '活动说明' }, { index: 3, text: '点击参与' },
]).excludedItems.length, 0, 'dimensions or a generic CTA alone cannot remove article images');
assert.equal(selectEntryImageTextPairs(items, [
  { index: 2, text: '请勿点击下方图片' }, { index: 3, text: '点击参与' },
]).excludedItems.length, 0);
assert.throws(() => selectEntryImageTextPairs(items, [{ index: 2, text: '点击下方图片链接' }]), /未能确认/);
const html = '<p>保留人工文字</p><img alt="a > b" SRC="https://img.test/prompt?a=1&amp;b=2"><p><img src=\'https://img.test/entry\'></p><img src=https://img.test/keep><a href="https://img.test/entry">保留链接文字</a>';
assert.equal(removeEntryImagesFromContent(html, ['https://img.test/prompt?a=1&b=2', 'https://img.test/entry']),
  '<p>保留人工文字</p><p></p><img src=https://img.test/keep><a href="https://img.test/entry">保留链接文字</a>');
assert.equal(removeEntryImagesFromContent(html, []), html);
console.log('入口图片文字配对回归通过');
