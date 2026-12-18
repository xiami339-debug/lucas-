import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDocument } from '../android-native.mjs';

test('原生文档的数值属性全部取整，不保留小数点', () => {
  const doc = validateDocument({
    pages: [{
      id: 'home', name: '首页',
      root: {
        id: 'root', name: '页面容器', type: 'Column', text: '',
        props: { width: -1, height: -1, paddingX: 20.4, paddingY: 22.6, gap: 12.5 },
        children: [
          { id: 'title', name: '标题', type: 'Text', text: '你好', props: { fontSize: 43.97, fontWeight: 600.2, width: 64.99, height: 61.01, radius: 0.6, borderWidth: 1.6 }, children: [] },
          { id: 'card', name: '卡片', type: 'Card', text: '', props: { x: 10.6, y: -4.4, width: 153.3, height: 125.8, radius: 29.5, gap: 0.4 }, children: [] },
        ],
      },
    }],
    activePage: 'home',
  });
  const root = doc.pages[0].root;
  assert.deepEqual([root.props.paddingX, root.props.paddingY, root.props.gap], [20, 23, 13]);
  const [title, card] = root.children;
  assert.deepEqual([title.props.fontSize, title.props.width, title.props.height, title.props.radius, title.props.borderWidth], [44, 65, 61, 1, 2]);
  assert.equal(title.props.fontWeight, 600);
  assert.deepEqual([card.props.x, card.props.y, card.props.width, card.props.height, card.props.radius], [11, -4, 153, 126, 30]);
  const walk = n => {
    for (const [k, v] of Object.entries(n.props || {})) if (['x', 'y', 'width', 'height', 'paddingX', 'paddingY', 'gap', 'radius', 'fontSize', 'fontWeight', 'borderWidth'].includes(k)) assert.ok(Number.isInteger(v), k + ' 应为整数，实际 ' + v);
    (n.children || []).forEach(walk);
  };
  walk(root);
});

test('Figma 图层换算成 393dp 原生尺寸时输出整数', async () => {
  const { figmaNative } = await import('../lib/figma-native.mjs');
  const scale = 1170 / 393; // 3x 画板换算回 393dp
  const px = v => v * scale;
  const source = {
    id: '1:1', type: 'FRAME', name: '首页', layoutMode: 'VERTICAL',
    absoluteBoundingBox: { x: 0, y: 0, width: 1170, height: 2436 },
    paddingLeft: 61.7, paddingTop: 70.2, itemSpacing: 39.4, cornerRadius: 78.3,
    children: [
      { id: '1:2', name: '标题', type: 'TEXT', characters: '轻工具', style: { fontSize: px(16.9), fontWeight: 600 }, fills: [{ type: 'SOLID', color: { r: 0.1, g: 0.1, b: 0.2 } }], absoluteBoundingBox: { x: 0, y: 0, width: px(153.2), height: px(43.1) } },
      { id: '1:3', name: '卡片', type: 'FRAME', layoutMode: 'NONE', absoluteBoundingBox: { x: 0, y: 0, width: px(353.6), height: px(143.2) }, children: [] },
    ],
  };
  const result = await figmaNative(source, async () => '');
  const all = [];
  const walk = n => { all.push(n); (n.children || []).forEach(walk); };
  walk(result.root);
  const keys = ['x', 'y', 'width', 'height', 'paddingX', 'paddingY', 'gap', 'radius', 'fontSize', 'fontWeight', 'borderWidth'];
  for (const n of all) {
    for (const k of keys) {
      if (n.props[k] === undefined) continue;
      assert.ok(Number.isInteger(n.props[k]), n.name + '.' + k + ' 应为整数，实际 ' + n.props[k]);
    }
  }
  assert.equal(result.root.props.paddingX, 21);
  assert.equal(result.root.children[0].props.fontSize, 17);
  assert.equal(result.root.children[0].props.width, 153);
});
