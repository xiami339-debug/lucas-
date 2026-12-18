import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeNativePage, starterDocument, validateDocument } from '../android-native.mjs';

test('还原和更新单页时保留已有页面、启动页和跳转关系', () => {
  const current = starterDocument('样板 App');
  current.entryPage = 'home';
  current.pages[0].root.children.find(node => node.id === 'title').props.fontSize = 31;
  const target = { id: 'plan-detail', name: '详情', version: 'design-1' };
  const generated = { root: {
    id: 'root', type: 'Column', children: [{ id: 'title', type: 'Text', text: '详情：{参数}' }],
  } };

  const withDetail = mergeNativePage(current, target, generated);
  assert.deepEqual(withDetail.pages[0], current.pages[0]);
  assert.equal(withDetail.entryPage, 'home');
  assert.equal(withDetail.activePage, target.id);
  const [title] = withDetail.pages[1].root.children;
  assert.equal(title.id, 'plan-detail-title');
  const source = withDetail.pages[0].root.children.find(node => node.type === 'Button');
  source.action = { type: 'navigate', target: target.id, parameter: '青柠气泡水' };

  const updated = mergeNativePage(validateDocument(withDetail), { ...target, version: 'design-2' }, generated);
  assert.equal(updated.pages.length, 2);
  assert.equal(updated.pages[1].designVersion, 'design-2');
  assert.deepEqual(updated.pages[0].root.children.find(node => node.type === 'Button').action,
    { type: 'navigate', target: target.id, message: '已点击', parameter: '青柠气泡水' });
  assert.equal(current.pages.length, 1);
});

test('生成安卓页面时写入真实切图并保留已有的手动图片', () => {
  const current = starterDocument('定稿测试');
  const currentRoot = current.pages[0].root;
  const manual = 'data:image/png;base64,dGVzdA==';
  currentRoot.children.push({ id: 'manual', type: 'Image', props: { src: manual }, children: [] });
  const id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const effectId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  const src = 'data:image/png;base64,aW1hZ2U=';
  const cut = { id, effectId, name: '章节图标', rect: { x: 11, y: 24, w: 40, h: 40 } };
  const generated = { root: {
    id: currentRoot.id, type: 'Column', children: [
      { id: 'icon', type: 'Image', cutId: id, props: { width: 28 }, children: [] },
      { id: 'manual', type: 'Image', cutId: id, children: [] },
      { id: 'missing', type: 'Image', cutId: 'unknown', props: { src }, children: [] },
    ],
  } };
  const next = mergeNativePage(current, { id: 'home', version: effectId }, generated,
    new Map([[id, { ...cut, src }]]));
  const [icon, kept, missing] = next.pages[0].root.children;
  assert.equal(icon.props.src, src);
  assert.equal(icon.props.width, 28);
  assert.deepEqual(icon.cut, cut);
  assert.equal(icon.cutId, undefined);
  assert.equal(kept.props.src, manual);
  assert.equal(kept.cut, undefined);
  assert.equal(missing.props.src, undefined);
});

test('启动页和主页面标记都是可选字段，不自动把第一页当启动页', () => {
  const doc = starterDocument('可选标记');
  assert.equal(doc.entryPage, undefined);
  assert.equal(doc.homePage, undefined);
  const marked = validateDocument({ ...doc, entryPage: 'home', homePage: 'home' });
  assert.equal(marked.entryPage, 'home');
  assert.equal(marked.homePage, 'home');
  const stale = validateDocument({ ...doc, entryPage: 'missing', homePage: 'missing' });
  assert.equal(stale.entryPage, undefined);
  assert.equal(stale.homePage, undefined);
});

test('文字节点的 singleLine 标记在校验后保留，其余未知字段仍被清理', () => {
  const doc = starterDocument('文字标记');
  const text = doc.pages[0].root.children[0];
  text.props.singleLine = true;
  text.props.bogus = 1;
  const clean = validateDocument(doc);
  const kept = clean.pages[0].root.children[0];
  assert.equal(kept.props.singleLine, true);
  assert.equal(kept.props.bogus, undefined);
});
