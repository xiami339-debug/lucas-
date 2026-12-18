import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanDocument, cleanPageName, describeCleanReport } from '../lib/document-clean.mjs';
import { validateDocument } from '../android-native.mjs';

const n = (id, type = 'Text', extra = {}) => ({ id, type, name: extra.name || id, text: extra.text || '', props: extra.props || {}, children: extra.children || [], ...(extra.action ? { action: extra.action } : {}) });
const txt = (id, text) => n(id, 'Text', { text });
const btn = (id, text, action) => n(id, 'Button', { text, action });
const page = (id, name, children = [txt(id + '-t', name)], extra = {}) => ({ id, name, root: n(id + '-root', 'Column', { children }), ...extra });

function dirtyDoc() {
  return {
    name: '遥控器',
    brief: '',
    activePage: 'frame-1',
    entryPage: 'frame-1',
    tokens: { background: '#ffffff' },
    pages: [
      page('home-1', 'Editable 02 - 首页添加设备', [
        txt('home-1-title', '遥控器'),
        btn('home-1-me', '我的', { type: 'navigate', target: 'me-2' }),
        btn('home-1-list', '设备列表', { type: 'navigate', target: 'list-2' }),
      ]),
      page('home-2', 'Editable 02 - 首页添加设备', [
        txt('home-2-title', '遥控器'),
        btn('home-2-me', '我的'),
        btn('home-2-list', '设备列表'),
      ]),
      page('me-1', 'Editable 04 - 我的', [
        txt('me-1-title', '我的'),
        btn('me-1-back', '返回', { type: 'navigate', target: 'home-1' }),
      ], { figmaSource: true }),
      page('me-2', 'Editable 04 - 我的', [
        txt('me-2-title', '我的'),
        btn('me-2-back', '返回'),
      ]),
      page('frame-1', 'Frame', [txt('vip', '会员专享')]),
      page('frame-2', 'Frame', [txt('vip2', '会员专享')]),
      page('list-1', 'Editable 01 - 设备列表', [
        txt('list-1-title', '设备列表'),
        btn('list-1-home', '首页', { type: 'navigate', target: 'home-1' }),
        btn('list-1-me', '我的', { type: 'navigate', target: 'me-1' }),
      ]),
      page('list-2', 'Editable 01 - 设备列表', [
        txt('list-2-title', '设备列表'),
        btn('list-2-home', '首页'),
        btn('list-2-me', '我的'),
      ]),
    ],
    features: {
      applied: true,
      summary: '识别到 3 个页面跳转入口',
      plan: {
        controls: [
          { pageId: 'home-1', nodeId: 'home-1-me', action: { type: 'navigate', target: 'me-2' } },
          { pageId: 'me-1', nodeId: 'me-1-back', action: { type: 'navigate', target: 'home-1' } },
          { pageId: 'frame-1', nodeId: 'vip', action: { type: 'toast' } },
          { pageId: 'me-2', nodeId: 'missing-node', action: { type: 'toast' } },
        ],
        bindings: [
          { pageId: 'home-1', nodeId: 'home-1-me', role: 'navigate', action: { type: 'navigate', target: 'me-2' } },
          { pageId: 'frame-1', nodeId: 'vip', role: 'toast', action: { type: 'toast' } },
        ],
      },
    },
  };
}

test('cleanPageName：去掉导入前缀并压缩空白', () => {
  assert.equal(cleanPageName('Editable 02 - 首页添加设备'), '首页添加设备');
  assert.equal(cleanPageName('  Editable 04 -  我的  '), '我的');
  assert.equal(cleanPageName('Frame'), 'Frame');
  assert.equal(cleanPageName('首页'), '首页');
  assert.equal(cleanPageName(''), '');
});

test('cleanDocument：合并同名重复页、移除 Frame、重命名并修复入口', () => {
  const input = dirtyDoc();
  const originalJson = JSON.stringify(input);
  const { document: out, changed, report } = cleanDocument(input);

  assert.equal(changed, true);
  // 输入对象不被修改
  assert.equal(JSON.stringify(input), originalJson);
  assert.equal(report.beforePages, 8);
  assert.equal(report.afterPages, 3);
  assert.deepEqual(out.pages.map(p => p.name), ['首页添加设备', '我的', '设备列表']);
  assert.deepEqual(out.pages.map(p => p.id), ['home-1', 'me-1', 'list-1']);
  // 规范页选择：有动作的页胜出
  assert.equal(report.duplicatesRemoved.length, 3);
  assert.equal(report.duplicatesRemoved.find(g => g.keptId === 'home-1').removed.length, 1);
  assert.equal(report.duplicatesRemoved.find(g => g.keptId === 'me-1').removed.length, 1);
  // 占位页移除
  assert.deepEqual(report.placeholdersRemoved.map(p => p.id).sort(), ['frame-1', 'frame-2']);
  assert.equal(report.renamed.length, 3);
  // 默认页回落到被引用最多的入口页
  assert.equal(out.activePage, 'home-1');
  assert.equal(report.activePageChanged.from, 'frame-1');
  assert.equal(out.entryPage, 'home-1');
  assert.equal(report.entryPageChanged.from, 'frame-1');
  // 跳转目标从重复页重映射到规范页
  const homeMe = out.pages[0].root.children.find(x => x.id === 'home-1-me');
  assert.equal(homeMe.action.target, 'me-1');
  const homeList = out.pages[0].root.children.find(x => x.id === 'home-1-list');
  assert.equal(homeList.action.target, 'list-1');
  assert.equal(report.targetsRemapped, 2);
  // 功能清单清理：frame 页的控件被移除、重复页缺失节点被移除，规范页绑定保留
  assert.equal(out.features.plan.controls.length, 2);
  assert.equal(out.features.plan.bindings.length, 1);
  assert.equal(report.featuresControlsDropped, 2);
  assert.equal(report.featuresBindingsDropped, 1);
  assert.ok(describeCleanReport(report).includes('8 → 3 页'));
});

test('cleanDocument：干净文档不改动、不克隆，二次清洗幂等', () => {
  const first = cleanDocument(dirtyDoc());
  const second = cleanDocument(first.document);
  assert.equal(second.changed, false);
  assert.equal(second.document, first.document);
  const clean = {
    name: '干净', activePage: 'home', pages: [page('home', '首页'), page('me', '我的')],
  };
  const res = cleanDocument(clean);
  assert.equal(res.changed, false);
  assert.equal(res.document, clean);
});

test('cleanDocument：同名但结构差异大的页面都保留并重命名区分', () => {
  const doc = {
    name: '同名不同内容', activePage: 'a',
    pages: [
      page('a', 'Editable 01 - 设置', [txt('a1', '设置'), txt('a2', '账号'), txt('a3', '通知')]),
      page('b', 'Editable 01 - 设置', [btn('b1', '保存', { type: 'toast', message: '已保存' })]),
    ],
  };
  const { document: out, changed, report } = cleanDocument(doc);
  assert.equal(changed, true);
  assert.equal(out.pages.length, 2);
  assert.equal(out.pages[0].name, '设置');
  assert.equal(out.pages[1].name, '设置 2');
  assert.equal(out.activePage, 'a');
  assert.equal(report.duplicatesRemoved.length, 0);
});

test('cleanDocument：只有一页时保留 Frame 占位页', () => {
  const doc = { name: '单页', activePage: 'f', pages: [page('f', 'Frame', [txt('f-t', '内容')])] };
  const res = cleanDocument(doc);
  assert.equal(res.changed, false);
  assert.equal(res.document.pages.length, 1);
});

test('cleanDocument：移除空页面并清理指向缺失页面的跳转', () => {
  const doc = {
    name: '空页', activePage: 'home',
    pages: [
      page('home', '首页', [btn('go', '去旧页', { type: 'navigate', target: 'ghost' }), btn('go2', '去我的', { type: 'navigate', target: 'me' })]),
      page('me', '我的'),
      { id: 'empty', name: '空白', root: n('empty-root', 'Column', { children: [] }) },
    ],
  };
  const { document: out, report, changed } = cleanDocument(doc);
  assert.equal(changed, true);
  assert.deepEqual(out.pages.map(p => p.id), ['home', 'me']);
  assert.equal(out.pages[0].root.children.find(x => x.id === 'go').action, undefined);
  assert.equal(out.pages[0].root.children.find(x => x.id === 'go2').action.target, 'me');
  assert.equal(report.brokenNavigateRemoved, 1);
  assert.equal(report.placeholdersRemoved.find(p => p.id === 'empty')?.reason, 'empty');
});

test('cleanDocument：不修改被保留页面上的图片 props（共享引用）', () => {
  const props = { src: 'data:image/png;base64,AAAA', width: 20, height: 20 };
  const doc = {
    name: '图片', activePage: 'home',
    pages: [
      page('home', 'Editable 01 - 首页', [n('img', 'Image', { props })]),
      page('dup', 'Editable 01 - 首页', [n('img2', 'Image', { props: { ...props } })]),
    ],
  };
  const { document: out } = cleanDocument(doc);
  const keptImg = out.pages[0].root.children[0];
  assert.equal(keptImg.props, props);
  assert.equal(keptImg.props.src, 'data:image/png;base64,AAAA');
});

test('validateDocument：接受并保留通用运行时动作字段，未知动作仍拒绝', () => {
  const doc = {
    name: '运行期动作', brief: '', activePage: 'home', tokens: { background: '#ffffff' },
    pages: [{
      id: 'home', name: '首页',
      root: n('home-root', 'Column', {
        name: '页面', children: [
          n('power', 'Button', { text: '电源', action: { type: 'toggle', key: 'ac_power', initial: 'on', states: { on: { patch: { temp: { text: '26°' } }, message: '已开启' } } } }),
          n('menu', 'Button', { text: '更多', action: { type: 'openMenu', menu: 'm1', anchor: 'card', width: 126, height: 84, scrim: 'mask' } }),
        ],
      }),
    }],
  };
  const out = validateDocument(doc);
  const power = out.pages[0].root.children[0].action;
  assert.equal(power.type, 'toggle');
  assert.equal(power.key, 'ac_power');
  assert.equal(power.states.on.patch.temp.text, '26°');
  assert.equal(out.pages[0].root.children[1].action.width, 126);
  const bad = structuredClone(doc);
  bad.pages[0].root.children[0].action = { type: 'bogus' };
  assert.throws(() => validateDocument(bad), /交互动作无效/);
});
