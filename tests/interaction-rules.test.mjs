import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeFeaturesLocal, applyFeaturePlan, auditFeatureCompleteness, mergeFeaturePlan, featureGateApplies,
} from '../lib/feature-plan.mjs';
import { INTERACTION_TEMPLATES, inferInteractionPlan, describeInteractionStats } from '../lib/interaction-rules.mjs';
import { validateDocument } from '../android-native.mjs';

const node = (id, type, name, props = {}, extra = {}) => ({
  id, type, name, text: '', props: { width: 100, height: 40, ...props }, children: [], ...extra,
});
const text = (id, name, value, props = {}, extra = {}) => node(id, 'Text', name, props, { text: value, ...extra });
const box = (id, name, props = {}, children = [], extra = {}) => node(id, 'Column', name, props, { children, ...extra });

const docWith = (pages, activePage) => ({
  name: '交互规则测试', brief: '', activePage: activePage || pages[0].id, entryPage: activePage || pages[0].id,
  tokens: { background: '#ffffff' }, pages,
});

// ---------- 1. 开关 / 循环 / 步进 ----------
function climateDoc() {
  const acPage = {
    id: 'page-ac', name: '空调遥控器',
    root: box('ac-root', '页面', { x: 0, y: 0, width: 393, height: 932, layout: 'absolute' }, [
      box('status-card', '设备状态 card', { x: 15, y: 100, width: 364, height: 148, layout: 'absolute' }, [
        text('status-text', 'Status', '空调已开启', { x: 24, y: 62, width: 157, height: 30 }),
        box('power-tile', 'Group 34', { x: 278, y: 50, width: 61, height: 61, layout: 'absolute' }, [
          box('power-icon', 'Power icon', { x: 15, y: 16, width: 29, height: 29, layout: 'absolute' }),
        ]),
      ]),
      box('temp-card', '目标温度 card', { x: 15, y: 270, width: 364, height: 163, layout: 'absolute' }, [
        text('temp-value', 'Temp value', '26', { x: 130, y: 45, width: 105, height: 114 }),
        box('minus-btn', 'Group 35', { x: 30, y: 70, width: 67, height: 67, layout: 'absolute' }, [
          box('minus-icon', 'Minus icon', { x: 19, y: 19, width: 29, height: 29, layout: 'absolute' }),
        ]),
        box('plus-btn', 'Group 36', { x: 266, y: 70, width: 67, height: 67, layout: 'absolute' }, [
          box('plus-icon', 'Plus icon', { x: 19, y: 19, width: 29, height: 29, layout: 'absolute' }),
        ]),
      ]),
      box('grid-card', '功能 grid card', { x: 15, y: 447, width: 364, height: 431, layout: 'absolute' }, [
        text('name-mode', 'Name 模式', '模式', { x: 17, y: 144, width: 67, height: 22 }),
        text('value-mode', 'Value 模式', '制冷', { x: 19, y: 166, width: 63, height: 20 }),
        text('value-mute', 'Value 静音', '关闭', { x: 108, y: 280, width: 63, height: 20 }),
        box('mode-tile', 'Group 39', { x: 38, y: 526, width: 54, height: 54, layout: 'absolute' }, [
          box('mode-bg', 'Function bg 模式', { x: 0, y: 0, width: 54, height: 54, background: '#f8f8fa' }),
        ]),
        box('mute-tile', 'Group 44', { x: 112, y: 193, width: 54, height: 54, layout: 'absolute' }, [
          box('mute-bg', 'Function bg 静音', { x: 0, y: 0, width: 54, height: 54, background: '#f8f8fa' }),
        ]),
      ]),
    ]),
  };
  return docWith([acPage], 'page-ac');
}

test('模板库导出完整，包含开关/循环/步进/弹窗/菜单/筛选/返回', () => {
  const ids = INTERACTION_TEMPLATES.map(t => t.id);
  for (const id of ['powerToggle', 'tileToggle', 'tileCycle', 'stepper', 'renamePrompt', 'confirmPrompt', 'moreMenu', 'searchFilter', 'backStack']) {
    assert.ok(ids.includes(id), `缺少模板 ${id}`);
  }
});

test('本地规则识别空调页：电源开关、温度步进、模式循环、静音开关', () => {
  const doc = climateDoc();
  const plan = analyzeFeaturesLocal(doc);
  const byNode = id => plan.bindings.find(b => b.nodeId === id && ['toggle', 'cycle', 'adjust'].includes(b.action?.type));

  const power = byNode('power-tile');
  assert.ok(power, '应识别电源开关');
  assert.equal(power.action.type, 'toggle');
  assert.equal(power.action.initial, 'on');
  // 阶段 3 增强：电源开关同时更新状态文字颜色（开/关）与摘要行模板
  assert.equal(power.action.states.on.patch['status-text'].text, '空调已开启');
  assert.equal(power.action.states.on.patch['status-text'].props.color, '#111318');
  assert.equal(power.action.states.off.patch['status-text'].text, '空调已关闭');
  assert.equal(power.action.states.off.patch['status-text'].props.color, '#9ea1aa');
  assert.equal(power.action.states.off.message, '空调已关闭');

  const minus = byNode('minus-btn');
  const plus = byNode('plus-btn');
  assert.ok(minus && plus, '应识别加减步进');
  assert.equal(minus.action.type, 'adjust');
  assert.equal(minus.action.delta, -1);
  assert.equal(plus.action.delta, 1);
  assert.equal(minus.action.key, plus.action.key, '加减按钮共享同一个状态 key');
  assert.equal(minus.action.target, 'temp-value');
  assert.equal(minus.action.initial, 26);
  assert.equal(minus.action.min, 16);
  assert.equal(minus.action.max, 30);
  assert.equal(minus.action.message, '温度 {value}°C');

  const mode = byNode('mode-tile');
  assert.ok(mode, '应识别模式循环');
  assert.equal(mode.action.type, 'cycle');
  assert.deepEqual(mode.action.steps.map(s => s.value), ['制冷', '制热', '送风', '除湿', '自动']);
  assert.equal(mode.action.steps[1].patch['value-mode'].text, '制热');
  assert.equal(mode.action.steps[1].patch['value-mode'].props.color, '#ff7a2b', '循环切换同步更新取值颜色');
  assert.equal(mode.action.steps[1].patch['mode-bg'].props.background, '#ffefe6', '循环切换同步更新磁贴底色');
  assert.equal(plan.vars[mode.action.key], '制冷', '循环切换的当前值写入 vars 初值');

  const mute = byNode('mute-tile');
  assert.ok(mute, '应识别静音开关');
  assert.equal(mute.action.type, 'toggle');
  assert.equal(mute.action.initial, 'off');
  assert.equal(mute.action.states.on.patch['value-mute'].text, '开启');
  assert.equal(mute.action.states.on.patch['value-mute'].props.color, '#ff7a2b');
  assert.equal(mute.action.states.off.patch['value-mute'].text, '关闭');
  assert.equal(mute.action.states.off.patch['value-mute'].props.color, '#9ea1aa');

  // 内层装饰节点（Power icon / Function bg 模式 / Function bg 静音）不重复绑定
  for (const id of ['power-icon', 'mode-bg', 'mute-bg', 'minus-icon', 'plus-icon']) {
    assert.equal(plan.bindings.some(b => b.nodeId === id && ['toggle', 'cycle', 'adjust'].includes(b.action?.type)), false, `${id} 不应重复绑定`);
  }
  assert.match(plan.summary, /开关|循环切换|数值步进/);
  assert.ok(describeInteractionStats({ toggle: 2, cycle: 1, adjust: 2 }).includes('开关 2'));
});

test('applyFeaturePlan 应用运行期动作 + vars 初值，并通过结构与引用审计', () => {
  const doc = climateDoc();
  const plan = analyzeFeaturesLocal(doc);
  const applied = applyFeaturePlan(doc, plan);
  const out = validateDocument(applied.document);
  const root = out.pages[0].root;
  const find = id => root.children.flatMap(c => [c, ...(c.children || [])]).find(n => n.id === id)
    || root.children.find(n => n.id === id);

  assert.equal(find('power-tile').action.type, 'toggle');
  assert.equal(find('minus-btn').action.type, 'adjust');
  assert.equal(find('plus-btn').action.type, 'adjust');
  assert.equal(find('mode-tile').action.type, 'cycle');
  assert.equal(find('mute-tile').action.type, 'toggle');

  const modeKey = find('mode-tile').action.key;
  assert.equal(out.vars[modeKey], '制冷');
  assert.equal(featureGateApplies(out), true);

  const audit = auditFeatureCompleteness(out);
  assert.equal(audit.structural, true, JSON.stringify(audit.checks.filter(c => !c.ok)));
  assert.equal(audit.checks.find(c => c.id === 'nav-targets').ok, true);
});

// ---------- 2. 更多菜单 ----------
function menuDoc() {
  const homePage = {
    id: 'page-home', name: '首页',
    root: box('home-root', '首页', { x: 0, y: 0, width: 393, height: 984, layout: 'absolute' }, [
      box('device-card', 'Device card - 空调客厅', { x: 4, y: 58, width: 359, height: 103, layout: 'absolute' }, [
        text('device-name', 'Device name', '空调客厅', { x: 113, y: 31, width: 157, height: 27 }),
        box('more-btn', 'More menu', { x: 327, y: 37, width: 13, height: 29, layout: 'absolute' }),
      ]),
      box('menu-panel', 'Group 86', { x: 215, y: 637, width: 126, height: 84, layout: 'absolute' }, [
        box('menu-delete-row', 'Group 85', { x: 0, y: 42, width: 126, height: 42, layout: 'absolute' }, [
          text('menu-delete-text', '删除设备', '删除设备', { x: 35, y: 11, width: 59, height: 22 }),
        ]),
        box('menu-rename-row', 'Group 84', { x: 0, y: 0, width: 126, height: 42, layout: 'absolute' }, [
          text('menu-rename-text', '重命名', '重命名', { x: 35, y: 11, width: 44, height: 22 }),
        ]),
      ]),
    ]),
  };
  return docWith([homePage], 'page-home');
}

test('更多菜单：识别锚点卡片、隐藏面板、插入遮罩并绑定重命名/删除弹窗', () => {
  const doc = menuDoc();
  const plan = analyzeFeaturesLocal(doc);
  const trigger = plan.bindings.find(b => b.nodeId === 'more-btn');
  assert.ok(trigger, '应绑定「更多」按钮');
  assert.equal(trigger.action.type, 'openMenu');
  assert.equal(trigger.action.menu, 'menu-panel');
  assert.equal(trigger.action.anchor, 'device-card');
  assert.equal(trigger.action.labelFrom, 'device-name');
  assert.equal(trigger.action.vars?.menu_label, '空调客厅');

  const renameBinding = plan.bindings.find(b => b.nodeId === 'menu-rename-row');
  const deleteBinding = plan.bindings.find(b => b.nodeId === 'menu-delete-row');
  assert.ok(renameBinding && deleteBinding, '应绑定菜单项');
  assert.equal(renameBinding.action.type, 'prompt');
  assert.equal(renameBinding.action.mode, 'input');
  assert.equal(renameBinding.action.initialVar, 'menu_label');
  assert.deepEqual(renameBinding.action.patch, { '{menu_name}': { text: '{text}' } });
  assert.deepEqual(renameBinding.action.setVars, { menu_label: '{text}' });
  assert.equal(deleteBinding.action.type, 'prompt');
  assert.equal(deleteBinding.action.mode, 'confirm');
  assert.deepEqual(deleteBinding.action.patch, { '{menu_card}': { props: { visible: false } } });

  const kinds = plan.transforms.map(t => t.kind);
  assert.ok(kinds.includes('hideNode'), '应隐藏菜单面板');
  assert.ok(kinds.includes('insertNode'), '应插入点击空白关闭的遮罩');
  const insertTr = plan.transforms.find(t => t.kind === 'insertNode');
  const scrimNode = insertTr.node;
  assert.equal(scrimNode.action.type, 'closeMenu');
  assert.equal(insertTr.beforeId, 'menu-panel', '遮罩应插在菜单面板之前，保证面板绘制在遮罩之上');

  const out = validateDocument(applyFeaturePlan(doc, plan).document);
  const root = out.pages[0].root;
  const panel = root.children.find(c => c.id === 'menu-panel');
  assert.equal(panel.props.visible, false, '应用后面板初始隐藏');
  const scrim = root.children.find(c => c.id === 'page-home-menu-scrim');
  assert.ok(scrim, '遮罩节点已插入');
  assert.equal(scrim.action.type, 'closeMenu');
  assert.equal(scrim.props.visible, false);
  assert.ok(root.children.indexOf(scrim) < root.children.indexOf(panel), '遮罩层级应低于菜单面板');
  const card = root.children.find(c => c.id === 'device-card');
  assert.equal(card.children.find(c => c.id === 'more-btn').action.type, 'openMenu');

  const audit = auditFeatureCompleteness(out);
  assert.equal(audit.structural, true, JSON.stringify(audit.checks.filter(c => !c.ok)));
});

test('更多菜单：靠近屏幕底部的卡片改为向上展开菜单', () => {
  const doc = menuDoc();
  const card = doc.pages[0].root.children.find(c => c.id === 'device-card');
  card.props.y = 760;
  const plan = analyzeFeaturesLocal(doc);
  const trigger = plan.bindings.find(b => b.nodeId === 'more-btn');
  assert.ok(trigger.action.offsetY < 0, `应向上展开，实际 ${trigger.action.offsetY}`);
  assert.equal(trigger.action.offsetY, -(trigger.action.height + 8));
});

// ---------- 3. 弹窗（重命名 / 确认 / 清理缓存） ----------
function profileDoc() {
  const mePage = {
    id: 'page-me', name: '我的',
    root: box('me-root', '我的', { x: 0, y: 0, width: 393, height: 900, layout: 'absolute' }, [
      text('user-name', 'User name', '用户昵称', { x: 112, y: 97, width: 168, height: 30 }),
      box('profile-row', 'Group 51', { x: 81, y: 60, width: 189, height: 46, layout: 'absolute' }, [
        text('profile-text', 'Row title 个人资料', '个人资料', { x: 0, y: 0, width: 168, height: 25 }),
      ]),
      box('cache-row', 'Group 56', { x: 81, y: 205, width: 269, height: 25, layout: 'absolute' }, [
        text('cache-text', 'Row title 关于我们', '清理缓存', { x: 0, y: 0, width: 168, height: 25 }),
        text('cache-size', 'Row title 关于我们', '20.5M', { x: 205, y: 0, width: 64, height: 25 }),
      ]),
      box('logout-row', 'Group 2', { x: 0, y: 867, width: 364, height: 47, layout: 'absolute' }, [
        text('logout-text', 'Logout text', '退出登录', { x: 132, y: 10, width: 105, height: 25 }),
      ]),
    ]),
  };
  return docWith([mePage], 'page-me');
}

test('弹窗模板：资料/昵称行的重命名输入框、退出登录确认、清理缓存确认并更新大小文案', () => {
  const doc = profileDoc();
  const plan = analyzeFeaturesLocal(doc);
  const renameRow = plan.bindings.find(b => b.nodeId === 'profile-row');
  const renameName = plan.bindings.find(b => b.nodeId === 'user-name');
  assert.ok(renameRow, '资料行应绑定重命名弹窗');
  assert.ok(renameName, '昵称文字本身也可点击修改');
  for (const b of [renameRow, renameName]) {
    assert.equal(b.action.type, 'prompt');
    assert.equal(b.action.mode, 'input');
    assert.equal(b.action.title, '修改昵称');
    assert.deepEqual(b.action.patch, { 'user-name': { text: '{text}' } });
    assert.equal(b.action.initial, '用户昵称');
  }
  const logout = plan.bindings.find(b => b.nodeId === 'logout-row');
  assert.ok(logout);
  assert.equal(logout.action.type, 'prompt');
  assert.equal(logout.action.mode, 'confirm');
  assert.equal(logout.action.toast, '已退出登录');
  const cache = plan.bindings.find(b => b.nodeId === 'cache-row');
  assert.ok(cache);
  assert.equal(cache.action.mode, 'confirm');
  assert.deepEqual(cache.action.patch, { 'cache-size': { text: '0MB' } });

  const out = validateDocument(applyFeaturePlan(doc, plan).document);
  assert.equal(auditFeatureCompleteness(out).structural, true, JSON.stringify(auditFeatureCompleteness(out).checks.filter(c => !c.ok)));
});

// ---------- 4. 搜索筛选 ----------
function brandDoc() {
  const brandPage = {
    id: 'page-brand', name: '选择空调品牌',
    root: box('brand-root', '品牌', { x: 0, y: 0, width: 393, height: 932, layout: 'absolute' }, [
      box('search-group', 'Search group', { x: 18, y: 99, width: 357, height: 51, layout: 'absolute' }, [
        box('search-field', 'Search field', { x: 14, y: 9, width: 262, height: 32, layout: 'absolute', background: '#f7f7f9', radius: 16 }),
        box('search-icon', 'Search icon', { x: 24, y: 17, width: 19, height: 19, layout: 'absolute' }),
        text('search-placeholder', 'Placeholder', '搜索品牌', { x: 45, y: 14, width: 94, height: 23 }),
        box('search-button', 'Search button', { x: 283, y: 8, width: 65, height: 35, layout: 'absolute' }),
        text('search-text', 'Search text', '搜索', { x: 291, y: 14, width: 48, height: 23 }),
      ]),
      box('brand-mi', 'Brand card 小米', { x: 18, y: 197, width: 82, height: 67, layout: 'absolute' }, [
        text('mi-name', 'Name', '小米', { x: 8, y: 39, width: 65, height: 22 }),
      ]),
      box('brand-gree', 'Brand card 格力', { x: 110, y: 197, width: 82, height: 67, layout: 'absolute' }, [
        text('gree-name', 'Name', '格力', { x: 8, y: 39, width: 65, height: 22 }),
      ]),
    ]),
  };
  return docWith([brandPage], 'page-brand');
}

test('搜索筛选：搜索框换成原生 Input，搜索按钮按关键词筛选下方条目', () => {
  const doc = brandDoc();
  const plan = analyzeFeaturesLocal(doc);
  const inputTr = plan.transforms.find(t => t.kind === 'input');
  assert.ok(inputTr, '应把搜索框转换为原生输入框');
  assert.equal(inputTr.nodeId, 'search-field');
  assert.equal(inputTr.props.placeholder, '搜索品牌');
  assert.ok(inputTr.props.paddingX >= 24, '左侧给搜索图标留出内边距');
  assert.deepEqual(inputTr.removeNodeIds, ['search-placeholder'], '只移除框内占位文本，不移除按钮文字');

  const filter = plan.bindings.find(b => b.action?.type === 'filter');
  assert.ok(filter, '应绑定筛选动作');
  assert.equal(filter.nodeId, 'search-button');
  assert.equal(filter.action.inputKey, inputTr.props.valueKey);
  assert.deepEqual(Object.keys(filter.action.items).sort(), ['brand-gree', 'brand-mi']);
  assert.ok(filter.action.items['brand-gree'].includes('格力'));

  const out = validateDocument(applyFeaturePlan(doc, plan).document);
  const group = out.pages[0].root.children.find(c => c.id === 'search-group');
  const input = group.children.find(c => c.type === 'Input');
  assert.ok(input, '搜索框已变为 Input');
  assert.equal(input.props.valueKey, inputTr.props.valueKey);
  assert.equal(input.props.placeholder, '搜索品牌');
  assert.equal(out.appState.values[inputTr.props.valueKey], '');
  assert.equal(group.children.some(c => c.id === 'search-placeholder'), false);
  const audit = auditFeatureCompleteness(out);
  assert.equal(audit.structural, true, JSON.stringify(audit.checks.filter(c => !c.ok)));
});

// ---------- 5. 返回栈升级 ----------
test('返回按钮使用返回栈动作，并能把旧清单里的固定跳转升级为 back', () => {
  const doc = docWith([
    {
      id: 'p-home', name: '首页',
      root: box('home-root', '首页', { x: 0, y: 0, width: 393, height: 800, layout: 'absolute' }, [
        text('go-detail', 'TXT_查看详情', '查看详情', { x: 20, y: 100, width: 120, height: 30 }),
      ]),
    },
    {
      id: 'p-detail', name: '详情',
      root: box('detail-root', '详情', { x: 0, y: 0, width: 393, height: 800, layout: 'absolute' }, [
        box('detail-back', 'Back', { x: 16, y: 40, width: 26, height: 26, layout: 'absolute' }, [
          box('detail-back-icon', 'Vector', { x: 5, y: 5, width: 17, height: 17 }),
        ]),
        // 旧清单：返回按钮被绑成固定跳到首页
        box('legacy-back', '返回', { x: 300, y: 40, width: 70, height: 26, layout: 'absolute', visible: true }, [
          text('legacy-back-text', '返回', '返回', { x: 0, y: 0, width: 60, height: 24 }),
        ], { action: { type: 'navigate', target: 'p-home', message: '已返回' } }),
      ]),
    },
  ], 'p-home');
  // 旧返回按钮带 navigate 动作时，文本跳转识别可能已占用；这里只验证带 Back 名称的节点
  const plan = analyzeFeaturesLocal(doc);
  const back = plan.bindings.find(b => b.nodeId === 'detail-back');
  assert.ok(back, '应识别返回按钮');
  assert.equal(back.action.type, 'back');
  assert.equal(back.action.fallback, 'p-home');

  // 单独验证旧 navigate 返回按钮可升级为 back
  const legacyDoc = docWith([doc.pages[0], {
    id: 'p-legacy', name: '详情页',
    root: box('legacy-root', '详情页', { x: 0, y: 0, width: 393, height: 800, layout: 'absolute' }, [
      box('legacy-back', 'Back', { x: 16, y: 40, width: 26, height: 26, layout: 'absolute' }, [], { action: { type: 'navigate', target: 'p-home', message: '已返回' } }),
    ]),
  }], 'p-home');
  const legacyPlan = analyzeFeaturesLocal(legacyDoc);
  const upgraded = applyFeaturePlan(legacyDoc, legacyPlan).document;
  const backNode = upgraded.pages[1].root.children.find(c => c.id === 'legacy-back');
  assert.equal(backNode.action.type, 'back', '旧 navigate 返回升级为 back');
  assert.equal(backNode.action.fallback, 'p-home');
});

// ---------- 6. 审计运行时动作引用 ----------
test('审计能发现运行时动作指向不存在的节点或无效步骤', () => {
  const doc = docWith([{
    id: 'p1', name: '首页',
    root: box('r1', '首页', { x: 0, y: 0, width: 393, height: 800, layout: 'absolute' }, [
      box('bad-toggle', '开关', { x: 20, y: 20, width: 60, height: 60, layout: 'absolute' }, [], {
        action: { type: 'toggle', key: 'k', initial: 'off', states: { on: { patch: { 'missing-node': { text: '开启' } } }, off: { patch: {} } } },
      }),
      box('bad-cycle', '循环', { x: 100, y: 20, width: 60, height: 60, layout: 'absolute' }, [], {
        action: { type: 'cycle', key: 'c', steps: [{ value: 'A', patch: {} }] },
      }),
      box('bad-menu', '菜单', { x: 180, y: 20, width: 60, height: 60, layout: 'absolute' }, [], {
        action: { type: 'openMenu', menu: 'no-panel', anchor: 'missing-anchor' },
      }),
    ]),
  }], 'p1');
  const validated = validateDocument(doc);
  validated.features = { applied: true, source: 'rules', summary: '测试', plan: { bindings: [], controls: [], keyControls: [] } };
  const audit = auditFeatureCompleteness(validated);
  const navCheck = audit.checks.find(c => c.id === 'nav-targets');
  assert.equal(navCheck.ok, false);
  assert.match(navCheck.detail, /开关补丁指向不存在的节点/);
  assert.match(navCheck.detail, /循环切换至少需要 2 个步骤/);
  assert.match(navCheck.detail, /菜单面板不存在/);
});

// ---------- 7. 合并 AI 结果保留本地通用交互 ----------
test('mergeFeaturePlan 保留本地通用交互绑定与 vars，并过滤 AI 返回的未知动作', () => {
  const doc = climateDoc();
  const local = analyzeFeaturesLocal(doc);
  const merged = mergeFeaturePlan({
    summary: 'AI 补充', bindings: [
      { pageId: 'page-ac', nodeId: 'status-card', role: 'decorative', action: { type: 'bogus' } },
    ], controls: [], state: {},
  }, local, doc);
  assert.ok(merged.bindings.some(b => b.action.type === 'toggle'));
  assert.ok(merged.bindings.some(b => b.action.type === 'adjust'));
  assert.ok(merged.bindings.some(b => b.action.type === 'cycle'));
  assert.ok(merged.vars && Object.values(merged.vars).includes('制冷'));
  assert.equal(merged.bindings.some(b => b.action.type === 'bogus'), false);
  const out = validateDocument(applyFeaturePlan(doc, merged).document);
  assert.equal(auditFeatureCompleteness(out).structural, true);
});

// ---------- 8. 无交互文案的噪声不误绑 ----------
test('装饰元素与普通文案不会被误绑成开关或循环', () => {
  const doc = docWith([{
    id: 'p1', name: '关于',
    root: box('r1', '关于', { x: 0, y: 0, width: 393, height: 800, layout: 'absolute' }, [
      text('t1', 'Title', '关于我们', { x: 20, y: 20, width: 200, height: 30 }),
      box('deco', 'Decoration', { x: 20, y: 80, width: 60, height: 60, layout: 'absolute' }),
      box('temp-box', '普通卡片', { x: 20, y: 200, width: 300, height: 120, layout: 'absolute' }, [
        text('t2', 'Label', '版本 1.0.0', { x: 10, y: 10, width: 200, height: 24 }),
      ]),
    ]),
  }], 'p1');
  const plan = analyzeFeaturesLocal(doc);
  assert.equal(plan.bindings.filter(b => ['toggle', 'cycle', 'adjust', 'prompt', 'menu', 'filter'].includes(b.action.type)).length, 0);
  assert.equal(plan.vars, undefined);
  assert.equal(plan.transforms.length, 0);
  const direct = inferInteractionPlan(doc, { addBinding() {}, isTaken: () => false });
  assert.equal(Object.keys(direct.stats).reduce((sum, k) => sum + direct.stats[k], 0), 0);
});
