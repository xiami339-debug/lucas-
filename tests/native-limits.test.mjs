import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDocument } from '../android-native.mjs';
import { figmaNative } from '../lib/figma-native.mjs';

const leaf = (id, extra = {}) => ({ id, type: 'Text', name: '文本', text: 'a', props: {}, children: [], ...extra });
const pageOf = (id, children) => ({ id, name: id, root: { id: 'root-' + id, type: 'Column', name: '根', text: '', props: {}, children } });

test('安卓工程最多支持 60 个页面，61 个才拒绝', () => {
  const pages = Array.from({ length: 60 }, (_, i) => pageOf('p' + i, [leaf('t' + i)]));
  const ok = validateDocument({ pages });
  assert.equal(ok.pages.length, 60);
  assert.throws(() => validateDocument({ pages: [...pages, pageOf('p60', [leaf('t60')])] }), /1–60 个页面/);
});

test('单个页面允许 3000 个元素与更深层级，图片数据上限放宽到 40MB 档', () => {
  const many = Array.from({ length: 1000 }, (_, i) => leaf('n' + i));
  const doc = validateDocument({ pages: [pageOf('home', many)] });
  assert.equal(doc.pages[0].root.children.length, 1000);
  let deep = leaf('deep'), root = deep;
  for (let i = 0; i < 20; i++) root = { id: 'd' + i, type: 'Column', name: '层', text: '', props: {}, children: [root] };
  assert.equal(validateDocument({ pages: [pageOf('home', [root])] }).pages.length, 1);
  const big = 'data:image/png;base64,' + 'A'.repeat(9 * 1024 * 1024);
  const icon = { id: 'pic', type: 'Image', name: '大图', text: '', props: { width: 20, height: 20, src: big }, children: [] };
  assert.equal(validateDocument({ pages: [pageOf('home', [icon])] }).pages[0].root.children[0].props.src.length, big.length);
});

test('Figma 画板允许超过 350 个图层与更深嵌套', async () => {
  const children = Array.from({ length: 600 }, (_, i) => ({ id: '1:' + (i + 10), type: 'TEXT', name: '文字' + i, characters: 'x', style: { fontSize: 14 }, absoluteBoundingBox: { x: 0, y: 0, width: 40, height: 16 } }));
  let frame = { id: '1:1', type: 'FRAME', name: '长页面', layoutMode: 'VERTICAL', absoluteBoundingBox: { x: 0, y: 0, width: 393, height: 2000 }, children };
  for (let i = 0; i < 18; i++) frame = { id: '1:1', type: 'FRAME', name: '层' + i, layoutMode: 'VERTICAL', absoluteBoundingBox: { x: 0, y: 0, width: 393, height: 2000 }, children: [frame] };
  const native = await figmaNative(frame, async () => '');
  assert.ok(native.root);
});
