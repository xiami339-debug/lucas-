import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDocument } from '../android-native.mjs';
import {
  FEATURE_ACTIONS, staleToastAction, normalizeAppState, sanitizeFeatures, keyControlIds,
  analyzeFeaturesLocal, applyFeaturePlan, mergeFeaturePlan, auditFeatureCompleteness, featurePlanSummary, buildFeaturePrompt,
} from '../lib/feature-plan.mjs';

const n = (id, type, name, props = {}, extra = {}) => ({ id, type, name, props, children: [], ...extra });

const baseDoc = () => ({
  name: '转盘测试',
  brief: '做一个决定吃什么的转盘',
  activePage: 'home',
  tokens: { background: '#FFF7EC' },
  pages: [
    {
      id: 'home',
      name: '001_转盘模式',
      root: {
        id: 'home-root', type: 'Column', name: '根', props: { width: 393, height: 852 }, children: [
          n('input-legacy', 'Image', '输入框底图', { x: 24, y: 60, width: 300, height: 44 }),
          n('placeholder', 'Text', '输入框占位文字', { x: 32, y: 70, width: 160, height: 24 }, { text: '今天吃什么' }),
          n('wheel-legacy', 'Image', '转盘底图', { x: 40, y: 150, width: 300, height: 300 }),
          n('result-text', 'Text', '结果文字', { x: 120, y: 470, width: 150, height: 40 }, { text: '火锅' }),
          n('start-btn', 'Button', '开始按钮', { x: 60, y: 530, width: 200, height: 50 }, { text: '开始', action: { type: 'toast', message: '已点击' } }),
          n('open-btn', 'Button', '新建按钮', { x: 300, y: 12, width: 60, height: 40 }, { text: '＋' }),
          n('open-alt', 'Image', '备用新增', { x: 250, y: 12, width: 40, height: 40 }),
          n('manual-btn', 'Button', '编辑按钮', { x: 20, y: 12, width: 80, height: 40 }, { text: '编辑', action: { type: 'navigate', target: 'edit', message: '已打开编辑页' } }),
          n('deco-icon', 'Image', '顶部装饰', { x: 0, y: 0, width: 30, height: 30 }),
        ],
      },
    },
    {
      id: 'edit',
      name: '编辑选项',
      root: {
        id: 'edit-root', type: 'Column', name: '根', props: { width: 393, height: 852 }, children: [
          n('row-0', 'Row', '选项_0', { x: 16, y: 120, width: 340, height: 56, layout: 'absolute' }, {
            children: [
              n('row-0-text', 'Text', '文字', { x: 16, y: 120, width: 200, height: 32 }, { text: '火锅' }),
              n('row-0-del', 'Image', '垃圾桶', { x: 310, y: 130, width: 32, height: 32 }),
            ],
          }),
          n('row-1', 'Row', '选项_1', { x: 16, y: 184, width: 340, height: 56, layout: 'absolute' }, {
            children: [
              n('row-1-text', 'Text', '文字', { x: 16, y: 184, width: 200, height: 32 }, { text: '寿司' }),
              n('row-1-del', 'Image', '垃圾桶', { x: 310, y: 194, width: 32, height: 32 }),
            ],
          }),
          n('edit-back', 'Button', '返回按钮', { x: 16, y: 30, width: 80, height: 40 }, { text: '返回', action: { type: 'navigate', target: 'home', message: '已返回' } }),
        ],
      },
    },
  ],
  appState: {
    lists: { options: [{ text: '火锅', weight: 1 }, { text: '寿司', weight: 1 }] },
    values: { eventName: '今天吃什么' },
    result: '火锅',
  },
});

const RULES = [
  {
    id: 'probability', title: '抽取概率', question: '转盘如何抽取选项？', why: '画面看不出', defaultValue: 'equal',
    options: [{ value: 'equal', label: '等概率', desc: '机会相同' }, { value: 'weighted', label: '按权重加权', desc: '按权重比例' }],
  },
  {
    id: 'remember', title: '本地保存', question: '关闭 App 后是否记住已保存的选项？', why: '需要持久化', defaultValue: 'true',
    options: [{ value: 'true', label: '记住', desc: '' }, { value: 'false', label: '不记住', desc: '' }],
  },
];

const planFor = () => ({
  source: 'ai',
  summary: '补齐转盘、输入、列表与新增删除',
  rules: RULES,
  state: {
    lists: { options: [{ text: '火锅', weight: 1 }, { text: '寿司', weight: 1 }] },
    values: { eventName: '今天吃什么' },
    result: '火锅',
  },
  transforms: [
    {
      kind: 'input', pageId: 'home', nodeId: 'input-legacy', removeNodeIds: ['placeholder'],
      props: { valueKey: 'value', removeNodeIds: ['placeholder'], placeholder: '输入事件名', height: 44, borderWidth: 1, borderColor: '#E5E0D8' },
    },
    { kind: 'wheel', pageId: 'home', nodeId: 'wheel-legacy', props: { dataKey: 'options', minItems: 2, spinDuration: 1200, colors: ['#F5A9B8', '#9ED0F0'] } },
    { kind: 'list', pageId: 'edit', nodeId: 'options-list', removeNodeIds: ['row-0', 'row-1'], props: { dataKey: 'options', x: 16, y: 120, width: 340, height: 420, deletable: true } },
    { kind: 'bindText', pageId: 'home', nodeId: 'result-text', textKey: 'result' },
  ],
  bindings: [
    { pageId: 'home', nodeId: 'start-btn', role: 'spin', label: '开始', action: { type: 'spinWheel', target: 'wheel-legacy' } },
    { pageId: 'home', nodeId: 'open-btn', role: 'add', label: '新建', action: { type: 'addItemDialog', target: 'options', title: '新增选项', placeholder: '输入选项文字', validation: { nonEmpty: true, maxLength: 12 } } },
  ],
  controls: [
    { pageId: 'home', nodeId: 'start-btn', role: 'spin', label: '开始' },
    { pageId: 'home', nodeId: 'open-btn', role: 'add', label: '新建' },
    { pageId: 'edit', nodeId: 'row-0', role: 'delete', label: '删除' },
  ],
  keyControls: ['wheel-legacy', 'input-legacy', 'start-btn', 'open-btn', 'options-list', 'row-0'],
  acceptance: {
    flowTitle: '转盘完整流程',
    steps: [
      { type: 'add-dialog-blank', pageId: 'home', openNodeId: 'open-btn' },
      { type: 'add-dialog', pageId: 'home', openNodeId: 'open-btn', text: '奶茶' },
      { type: 'spin', pageId: 'home', nodeId: 'start-btn' },
      { type: 'delete-item', pageId: 'edit', editEntryNodeId: 'manual-btn', listNodeId: 'options-list', itemText: '奶茶' },
    ],
  },
});

function findNode(document, id) {
  let found = null;
  const visit = node => {
    if (!node || found) return;
    if (node.id === id) { found = node; return; }
    (node.children || []).forEach(visit);
  };
  for (const page of document.pages) visit(page.root);
  return found;
}

test('staleToastAction：只识别占位提示，不误伤真实动作', () => {
  assert.equal(staleToastAction({ type: 'toast', message: '已点击' }), true);
  assert.equal(staleToastAction({ type: 'toast', message: '点击了按钮' }), true);
  assert.equal(staleToastAction({ type: 'toast', message: '' }), true);
  assert.equal(staleToastAction({ type: 'toast', message: '已添加「奶茶」' }), false);
  assert.equal(staleToastAction({ type: 'navigate', message: '已点击' }), false);
  assert.equal(staleToastAction(null), false);
});

test('normalizeAppState：清洗列表/权重/输入值与结果', () => {
  const state = normalizeAppState({
    lists: {
      options: [{ text: ' 火锅 ', weight: 4 }, { text: '寿司', weight: 999 }, { text: '  ' }, '面条', { name: '披萨', weight: -3 }],
      badKey: 'not-array',
      'a b': ['忽略非法 key'],
    },
    values: { eventName: ' 今天吃什么 ', value: 123, 'bad key': 'x' },
    result: '火锅',
  });
  assert.deepEqual(state.lists.options, [
    { text: '火锅', weight: 4 }, { text: '寿司', weight: 99 }, { text: '面条', weight: 1 }, { text: '披萨', weight: 1 },
  ]);
  assert.equal('badKey' in state.lists, false);
  assert.deepEqual(state.values, { eventName: ' 今天吃什么 ', value: '123' });
  assert.equal(state.result, '火锅');
});

test('FEATURE_ACTIONS 包含完整原生功能动作集合', () => {
  for (const type of ['navigate', 'toast', 'count', 'addItemDialog', 'appendItem', 'removeItem', 'clearInput', 'saveData', 'spinWheel']) {
    assert.ok(FEATURE_ACTIONS.includes(type), `缺少动作 ${type}`);
  }
});

test('validateDocument：接受原生功能组件与动作并自动补齐数据', () => {
  const applied = applyFeaturePlan(validateDocument(baseDoc()), planFor(), { probability: 'equal', remember: 'true' }).document;
  const checked = validateDocument(applied);
  assert.equal(findNode(checked, 'wheel-legacy').type, 'Wheel');
  assert.equal(findNode(checked, 'input-legacy').type, 'Input');
  assert.equal(findNode(checked, 'options-list').type, 'List');
  assert.equal(findNode(checked, 'result-text').props.textKey, 'result');
  assert.equal(checked.appState.values.value, '');
  assert.deepEqual(checked.appState.values.eventName, '今天吃什么');
  assert.equal(checked.features.rules.probability, 'equal');
  assert.equal(checked.features.rules.remember, true);
});

test('validateDocument：功能组件与动作的非法绑定会被拒绝', () => {
  const dup = () => structuredClone(baseDoc());
  {
    const doc = dup(); const wheel = doc.pages[0].root.children.find(x => x.id === 'wheel-legacy');
    wheel.type = 'Wheel'; wheel.props = { x: 40, y: 150, width: 300, height: 300 };
    assert.throws(() => validateDocument(doc), /转盘缺少数据绑定/);
  }
  {
    const doc = dup(); const wheel = doc.pages[0].root.children.find(x => x.id === 'wheel-legacy');
    wheel.type = 'Wheel'; wheel.props = { x: 40, y: 150, width: 300, height: 300, dataKey: 'missing' };
    assert.throws(() => validateDocument(doc), /转盘数据未初始化/);
  }
  {
    const doc = dup(); const input = findNode(doc, 'row-1-text');
    input.type = 'Input'; input.props = { x: 16, y: 184, width: 200, height: 32 };
    assert.throws(() => validateDocument(doc), /输入框缺少数据绑定/);
  }
  {
    const doc = dup(); doc.pages[0].root.children.find(x => x.id === 'start-btn').action = { type: 'spinWheel', target: 'deco-icon' };
    assert.throws(() => validateDocument(doc), /转盘动作目标无效/);
  }
  {
    const doc = dup(); doc.pages[0].root.children.find(x => x.id === 'manual-btn').action = { type: 'addItemDialog', target: 'nope' };
    assert.throws(() => validateDocument(doc), /列表数据目标不存在/);
  }
  {
    const doc = dup(); doc.pages[0].root.children.find(x => x.id === 'manual-btn').action = { type: 'appendItem', target: 'options', sourceNodeId: 'deco-icon' };
    assert.throws(() => validateDocument(doc), /输入框数据来源无效/);
  }
  {
    const doc = dup(); doc.pages[0].root.children.find(x => x.id === 'manual-btn').action = { type: 'clearInput', target: 'deco-icon' };
    assert.throws(() => validateDocument(doc), /清空输入框目标无效/);
  }
  {
    const doc = dup(); doc.pages[0].root.children.find(x => x.id === 'manual-btn').action = { type: 'saveData', target: 'ghost' };
    assert.throws(() => validateDocument(doc), /保存后的跳转页面不存在/);
  }
  {
    const doc = dup(); doc.pages[0].root.children.find(x => x.id === 'manual-btn').action = { type: 'magic' };
    assert.throws(() => validateDocument(doc), /交互动作无效/);
  }
});

test('validateDocument：addItemDialog 默认校验为必填且长度上限合法', () => {
  const doc = baseDoc();
  doc.pages[0].root.children.find(x => x.id === 'open-btn').action = { type: 'addItemDialog', target: 'options', validation: { maxLength: 999 } };
  const checked = validateDocument(doc);
  const action = findNode(checked, 'open-btn').action;
  assert.equal(action.type, 'addItemDialog');
  assert.equal(action.validation.nonEmpty, true);
  assert.equal(action.validation.maxLength, 12);
  assert.equal(action.message, '已添加');
});

test('mergeFeaturePlan：本地转换/列表/初始值优先，AI 只补缺', () => {
  const local = {
    state: { lists: { options: [{ text: '火锅', weight: 1 }, { text: '寿司', weight: 1 }] }, values: { eventName: '今天吃什么' }, result: '火锅' },
    transforms: [
      { kind: 'input', pageId: 'home', nodeId: 'input-legacy', removeNodeIds: ['placeholder'], props: { valueKey: 'value', removeNodeIds: ['placeholder'] } },
      { kind: 'wheel', pageId: 'home', nodeId: 'wheel-legacy', props: { dataKey: 'options' } },
      { kind: 'list', pageId: 'edit', nodeId: 'options-list', removeNodeIds: ['row-0', 'row-1'], props: { dataKey: 'options' } },
      { kind: 'bindText', pageId: 'home', nodeId: 'result-text', textKey: 'result' },
    ],
    bindings: [
      { pageId: 'home', nodeId: 'start-btn', role: 'spin', label: '开始', action: { type: 'spinWheel', target: 'wheel-legacy' } },
      { pageId: 'home', nodeId: 'open-btn', role: 'add', label: '新建', action: { type: 'addItemDialog', target: 'options' } },
      { pageId: 'home', nodeId: 'open-alt', role: 'add', label: '备用新增', action: { type: 'addItemDialog', target: 'options' } },
      { pageId: 'home', nodeId: 'manual-btn', role: 'navigate', label: '编辑', action: { type: 'navigate', target: 'edit' } },
      { pageId: 'home', nodeId: 'deco-icon', role: 'decorative', label: '装饰', action: { type: 'toast', message: '已点击' } },
    ],
    rules: RULES,
    acceptance: {
      flowTitle: '本地流程',
      steps: [
        { type: 'add-dialog-blank', pageId: 'home', openNodeId: 'wrong-id' },
        { type: 'add-dialog', pageId: 'home', openNodeId: 'wrong-id', text: '奶茶' },
        { type: 'spin', pageId: 'home', nodeId: 'wrong-id' },
        { type: 'delete-item', pageId: 'edit', editEntryNodeId: 'wrong-id', listNodeId: 'wrong-id', itemText: '奶茶' },
      ],
    },
    controls: [{ pageId: 'home', nodeId: 'start-btn', role: 'spin', label: '开始' }],
    keyControls: ['start-btn', 'open-btn', 'deco-icon', 'result-text'],
  };
  const ai = {
    summary: 'AI 识别控件与动作',
    confidence: 0.93,
    state: {
      lists: { options: [{ text: '火锅', weight: 1 }] },
      values: { eventName: '', value: 'AI 输入' },
      result: '',
    },
    transforms: [
      { kind: 'input', pageId: 'home', nodeId: 'input-legacy', props: { valueKey: 'other' } },
      { kind: 'wheel', pageId: 'home', nodeId: 'ghost-wheel', props: { dataKey: 'options' } },
      { kind: 'list', pageId: 'edit', nodeId: 'options-list', removeNodeIds: ['row-0', 'row-1'], props: { dataKey: 'options' } },
      { kind: 'bindText', pageId: 'edit', nodeId: 'edit-back', textKey: 'result' },
      { kind: 'bogus', pageId: 'home', nodeId: 'start-btn' },
    ],
    rules: [
      RULES[0], RULES[1],
      { id: 'theme', title: '主题', question: '用哪种主题？', options: [{ value: 'light', label: '浅色' }] },
    ],
    bindings: [
      { pageId: 'home', nodeId: 'open-btn', role: 'add', label: 'AI 新建', action: { type: 'addItemDialog', target: 'options', validation: { nonEmpty: false, maxLength: 20 } }, feedback: '弹出输入框' },
      { pageId: 'home', nodeId: 'start-btn', role: 'spin', label: 'AI 开始', action: { type: 'spinWheel', target: 'missing-wheel' } },
      { pageId: 'home', nodeId: 'ghost', role: 'spin', label: '幽灵', action: { type: 'spinWheel', target: 'wheel-legacy' } },
      { pageId: 'home', nodeId: 'deco-icon', role: 'decorative', label: '装饰', action: { type: 'toast', message: '已点击' } },
      { pageId: 'home', nodeId: 'manual-btn', role: 'navigate', label: 'AI 编辑', action: { type: 'navigate', target: 'ghost-page' } },
    ],
    controls: [
      { pageId: 'home', nodeId: 'start-btn', type: 'Button', role: 'spin', label: '开始' },
      { pageId: 'home', nodeId: 'open-btn', type: 'Button', role: 'add', label: '新建' },
      { pageId: 'home', nodeId: 'deco-icon', role: 'decorative', label: '装饰' },
      { pageId: 'home', nodeId: 'result-text', role: 'result', label: '结果' },
      { pageId: 'home', nodeId: 'ghost', role: 'spin', label: '幽灵' },
    ],
    keyControls: ['ghost', 'deco-icon'],
    acceptance: { flowTitle: 'AI 流程', steps: [] },
  };
  const doc = validateDocument(baseDoc());
  const merged = mergeFeaturePlan(ai, local, doc);
  assert.equal(merged.source, 'ai');
  assert.equal(merged.summary, 'AI 识别控件与动作');
  // 本地列表/初始值优先，AI 空值不覆盖
  assert.equal(merged.state.lists.options.length, 2);
  assert.equal(merged.state.values.eventName, '今天吃什么');
  assert.equal(merged.state.values.value, 'AI 输入');
  assert.equal(merged.state.result, '火锅');
  // 转换：本地优先，AI 同页同类型不重复，AI 独有项补进来，非法项跳过
  const trKey = t => t.kind + '@' + t.pageId;
  assert.deepEqual(merged.transforms.map(trKey), ['input@home', 'wheel@home', 'list@edit', 'bindText@home', 'bindText@edit']);
  assert.equal(merged.transforms.find(t => trKey(t) === 'input@home').props.valueKey, 'value');
  assert.equal(merged.transforms.find(t => trKey(t) === 'bindText@edit').nodeId, 'edit-back');
  // 规则：只留概率/记住，未知规则丢弃
  assert.deepEqual(merged.rules.map(r => r.id), ['probability', 'remember']);
  assert.equal(merged.rules[0].options.length, 2);
  // 绑定：AI 优先、无效节点/跳转跳过、装饰不绑、同页同角色本地备用不重复
  const b = id => merged.bindings.find(x => x.nodeId === id);
  assert.equal(b('open-btn').label, 'AI 新建');
  assert.equal(b('open-btn').action.validation.nonEmpty, true);
  assert.equal(b('start-btn').action.target, 'wheel-legacy');
  assert.equal(b('ghost'), undefined);
  assert.equal(b('deco-icon'), undefined);
  assert.equal(b('open-alt'), undefined);
  assert.equal(b('manual-btn').action.type, 'navigate');
  assert.equal(b('manual-btn').action.target, 'edit');
  // 关键控件只包含真正可行动/数据组件，排除装饰、结果文字、幽灵、被跳过备用
  for (const id of ['start-btn', 'open-btn', 'manual-btn', 'wheel-legacy', 'input-legacy', 'options-list']) {
    assert.ok(merged.keyControls.includes(id), `关键控件应包含 ${id}`);
  }
  for (const id of ['deco-icon', 'result-text', 'ghost', 'open-alt', 'edit-back']) {
    assert.equal(merged.keyControls.includes(id), false, `关键控件不应包含 ${id}`);
  }
  assert.equal(merged.controls.some(c => c.nodeId === 'ghost'), false);
  assert.equal(merged.controls.some(c => c.nodeId === 'deco-icon' && c.role === 'decorative'), true);
  // 验收步骤刷新为最终绑定/转换里的真实节点
  const steps = merged.acceptance.steps;
  assert.equal(merged.acceptance.flowTitle, 'AI 流程');
  assert.equal(steps.find(s => s.type === 'add-dialog-blank').openNodeId, 'open-btn');
  assert.equal(steps.find(s => s.type === 'add-dialog').openNodeId, 'open-btn');
  assert.equal(steps.find(s => s.type === 'spin').nodeId, 'start-btn');
  assert.equal(steps.find(s => s.type === 'delete-item').editEntryNodeId, 'manual-btn');
  assert.equal(steps.find(s => s.type === 'delete-item').listNodeId, 'options-list');
  // 合并结果可直接应用到页面并通过结构审计
  const applied = applyFeaturePlan(doc, merged, { probability: 'equal', remember: true });
  const checked = validateDocument(applied.document);
  assert.equal(findNode(checked, 'input-legacy').props.valueKey, 'value');
  assert.equal(findNode(checked, 'start-btn').action.type, 'spinWheel');
  assert.equal(findNode(checked, 'deco-icon').action, undefined);
  const audit = auditFeatureCompleteness(checked);
  assert.equal(audit.structural, true, audit.checks.filter(c => !c.ok).map(c => c.id + ':' + c.detail).join(' | '));
  assert.equal(audit.passed, false);
});

test('applyFeaturePlan：转换组件、绑定动作、保留已有动作并过滤已移除节点', () => {
  const original = validateDocument(baseDoc());
  const { document: applied, report } = applyFeaturePlan(original, planFor(), { probability: 'weighted', remember: 'false' });
  assert.equal(findNode(applied, 'input-legacy').type, 'Input');
  assert.equal(findNode(applied, 'input-legacy').props.valueKey, 'value');
  assert.equal(findNode(applied, 'input-legacy').props.placeholder, '输入事件名');
  assert.equal(findNode(applied, 'placeholder'), null);
  const wheel = findNode(applied, 'wheel-legacy');
  assert.equal(wheel.type, 'Wheel');
  assert.equal(wheel.props.dataKey, 'options');
  assert.equal(wheel.props.minItems, 2);
  assert.equal(wheel.props.spinDuration, 1200);
  assert.deepEqual(wheel.props.colors, ['#F5A9B8', '#9ED0F0']);
  const list = findNode(applied, 'options-list');
  assert.equal(list.type, 'List');
  assert.equal(list.props.dataKey, 'options');
  assert.equal(findNode(applied, 'row-0'), null);
  assert.equal(findNode(applied, 'row-1'), null);
  assert.equal(findNode(applied, 'result-text').props.textKey, 'result');
  assert.deepEqual(findNode(applied, 'start-btn').action, { type: 'spinWheel', target: 'wheel-legacy' });
  assert.equal(findNode(applied, 'open-btn').action.type, 'addItemDialog');
  assert.equal(findNode(applied, 'open-btn').action.validation.nonEmpty, true);
  assert.deepEqual(findNode(applied, 'manual-btn').action, { type: 'navigate', target: 'edit', message: '已打开编辑页' });
  assert.equal(findNode(applied, 'deco-icon').action, undefined);
  assert.equal(report.preserved, 0);
  assert.equal(applied.features.applied, true);
  assert.equal(applied.features.source, 'ai');
  assert.deepEqual(applied.features.rules, { probability: 'weighted', remember: false });
  // 被列表替换掉的静态行不再留在清单/关键控件里
  assert.equal(applied.features.plan.controls.some(c => c.nodeId === 'row-0'), false);
  assert.equal(applied.features.plan.keyControls.includes('row-0'), false);
  assert.equal(applied.features.plan.keyControls.includes('options-list'), true);
  assert.ok(report.log.some(line => line.includes('原生 Input')));
  assert.ok(report.log.some(line => line.includes('动态 List')));
  assert.ok(report.log.some(line => line.includes('原生 Wheel')));
  // 再次应用：已有真实动作不覆盖；被清空的初始值从清单恢复
  applied.appState.values.eventName = '';
  const again = applyFeaturePlan(applied, planFor(), { probability: 'equal', remember: true });
  assert.equal(again.document.appState.values.eventName, '今天吃什么');
  assert.equal('value' in again.document.appState.values, false);
  assert.equal(validateDocument(again.document).appState.values.value, '');
  assert.equal(findNode(again.document, 'start-btn').action.type, 'spinWheel');
  assert.ok(again.report.preserved >= 2);
  assert.ok(again.report.log.some(line => line.includes('保留已有动作')));
});

test('auditFeatureCompleteness：结构项通过才算可交付，验收记录缺一不可', () => {
  const applied = applyFeaturePlan(validateDocument(baseDoc()), planFor(), { probability: 'equal', remember: 'true' }).document;
  const clean = validateDocument(applied);
  assert.deepEqual(keyControlIds(clean).size > 0, true);
  const baseAudit = auditFeatureCompleteness(clean);
  assert.equal(baseAudit.structural, true, baseAudit.checks.filter(c => !c.ok).map(c => c.id + ':' + c.detail).join(' | '));
  assert.equal(baseAudit.passed, false);
  assert.equal(baseAudit.runtime, false);
  // 阶段 4：已应用带验收步骤的清单后，审计里直接列出待运行的模拟器完整流程验收
  const previewPending = baseAudit.checks.find(c => c.id === 'acceptance-preview');
  assert.ok(previewPending);
  assert.equal(previewPending.ok, false);
  assert.equal(baseAudit.checks.some(c => c.id === 'acceptance-replay'), false);
  // 两项验收都通过后整单通过
  const done = structuredClone(clean);
  done.features.acceptance = {
    preview: { passed: true, summary: '预览验收通过' },
    apk: { passed: true, summary: 'APK 验收通过' },
  };
  const full = auditFeatureCompleteness(done);
  assert.equal(full.passed, true);
  assert.ok(full.checks.every(c => c.ok));
  // 仍有占位「已点击」→ 不算完成
  const stub = structuredClone(done);
  findNode(stub, 'start-btn').action = { type: 'toast', message: '已点击' };
  const stubAudit = auditFeatureCompleteness(stub);
  assert.equal(stubAudit.structural, false);
  assert.equal(stubAudit.checks.find(c => c.id === 'no-stub-toasts').ok, false);
  assert.equal(stubAudit.checks.find(c => c.id === 'key-controls').ok, false);
  // 关键控件没有动作 → 未完成
  const noAction = structuredClone(done);
  delete findNode(noAction, 'open-btn').action;
  assert.equal(auditFeatureCompleteness(noAction).checks.find(c => c.id === 'key-controls').ok, false);
  // 跳转目标不存在 → 未完成
  const badNav = structuredClone(done);
  findNode(badNav, 'manual-btn').action = { type: 'navigate', target: 'ghost' };
  const navAudit = auditFeatureCompleteness(badNav);
  assert.equal(navAudit.structural, false);
  assert.equal(navAudit.checks.find(c => c.id === 'nav-targets').ok, false);
  // 规则缺失 → 未完成
  const noRules = structuredClone(done);
  delete noRules.features.rules;
  assert.equal(auditFeatureCompleteness(noRules).checks.find(c => c.id === 'rules-confirmed').ok, false);
  // 数据绑定缺失 → 未完成
  const noData = structuredClone(done);
  delete noData.appState.lists.options;
  assert.equal(auditFeatureCompleteness(noData).checks.find(c => c.id === 'data-state').ok, false);
});

test('analyzeFeaturesLocal：在已补齐的文档上重新分析仍指向真实转盘/列表节点', () => {
  const applied = validateDocument(applyFeaturePlan(validateDocument(baseDoc()), planFor(), { probability: 'equal', remember: 'true' }).document);
  const local = analyzeFeaturesLocal(applied);
  const wheel = local.transforms.find(t => t.kind === 'wheel');
  assert.ok(wheel, '应识别出转盘组件');
  assert.equal(wheel.nodeId, 'wheel-legacy');
  assert.equal(local.state.lists.options.length, 2);
  assert.equal(local.state.lists.options[0].text, '火锅');
  // 编辑页已换成原生 List 时沿用现有节点
  const deleteStep = local.acceptance.steps.find(s => s.type === 'delete-item');
  assert.equal(deleteStep?.listNodeId, 'options-list');
  assert.equal(deleteStep?.pageId, 'edit');
  assert.equal(local.transforms.some(t => t.kind === 'list' && t.removeNodeIds?.includes('row-0')), false);
  const allNodeIds = new Set();
  const collect = node => { if (!node) return; allNodeIds.add(node.id); (node.children || []).forEach(collect); };
  applied.pages.forEach(pg => collect(pg.root));
  for (const step of local.acceptance.steps) {
    for (const key of ['openNodeId', 'nodeId', 'editEntryNodeId', 'listNodeId']) {
      if (step[key]) assert.ok(allNodeIds.has(step[key]), `验收步骤 ${step.type}.${key}=${step[key]} 应指向真实节点`);
    }
  }
  assert.equal(featurePlanSummary(local).rules.length, 2);
});

test('sanitizeFeatures：只保留已知规则字段并限制清单体积', () => {
  const cleaned = sanitizeFeatures({
    applied: true,
    summary: '摘要',
    source: 'ai',
    rules: { probability: 'weighted', remember: false, extra: 'drop' },
    answers: { probability: 'weighted', remember: false },
    features: { huge: 'x' },
    plan: { version: 1, rules: RULES },
    acceptance: { preview: { passed: true } },
  });
  assert.deepEqual(cleaned.rules, { probability: 'weighted', remember: false });
  assert.equal(cleaned.source, 'ai');
  assert.deepEqual(cleaned.plan.rules, RULES);
  assert.equal(cleaned.acceptance.preview.passed, true);
});

test('applyFeaturePlan：转盘转原生 Wheel 时保留原切图图层，画板预览不丢转盘', () => {
  const doc = baseDoc();
  const wheel = doc.pages[0].root.children.find(x => x.id === 'wheel-legacy');
  wheel.children = [
    { id: 'wheel-cut-disc', type: 'Image', name: 'IMG_独立圆盘', text: '', props: { x: 0, y: 0, width: 300, height: 300, visible: true, align: 'start', fit: 'crop' }, children: [] },
    { id: 'wheel-cut-text', type: 'Text', name: 'TXT_轻食', text: '轻食', props: { x: 60, y: 120, width: 40, height: 20, visible: true, align: 'start', fit: 'crop', fontSize: 15, color: '#773548' }, children: [] },
  ];
  const { document: applied } = applyFeaturePlan(validateDocument(doc), planFor(), { probability: 'equal', remember: 'true' });
  const checked = validateDocument(applied);
  const wheelNode = findNode(checked, 'wheel-legacy');
  assert.equal(wheelNode.type, 'Wheel');
  assert.equal(wheelNode.props.dataKey, 'options');
  assert.deepEqual(wheelNode.children.map(c => c.name), ['IMG_独立圆盘', 'TXT_轻食']);
  // 重复应用同一份清单也不清掉原有切图图层
  const again = applyFeaturePlan(checked, planFor(), { probability: 'equal', remember: 'true' }).document;
  assert.deepEqual(findNode(again, 'wheel-legacy').children.map(c => c.id), ['wheel-cut-disc', 'wheel-cut-text']);
});

// ---------- 通用跳转识别：不依赖转盘项目，任何多页项目都应自动连上导航/标签/卡片/返回 ----------
const navDoc = () => ({
  name: '通用导航测试',
  brief: '',
  activePage: 'p-home',
  pages: [
    {
      id: 'p-home', name: '001_首页_翻牌模式',
      root: {
        id: 'r-home', type: 'Column', name: '首页', props: { width: 393, height: 852 }, children: [
          n('home-tab-wheel', 'Text', 'TXT_转盘模式', { x: 10, y: 20, width: 70, height: 24, visible: true }, { text: '转盘模式' }),
          n('home-tab-me', 'Text', 'TXT_我的', { x: 274, y: 820, width: 24, height: 16, visible: true }, { text: '我的' }),
          n('home-tab-home', 'Text', 'TXT_首页', { x: 95, y: 820, width: 24, height: 16, visible: true }, { text: '首页' }),
        ],
      },
    },
    {
      id: 'p-wheel', name: '002_转盘模式',
      root: {
        id: 'r-wheel', type: 'Column', name: '转盘', props: { width: 393, height: 852 }, children: [
          n('wheel-tab-wheel', 'Text', 'TXT_转盘模式', { x: 10, y: 20, width: 70, height: 24, visible: true }, { text: '转盘模式' }),
          n('wheel-tab-more', 'Text', 'TXT_更多玩法', { x: 160, y: 820, width: 60, height: 16, visible: true }, { text: '更多玩法' }),
          n('wheel-tab-me', 'Text', 'TXT_我的', { x: 330, y: 820, width: 24, height: 16, visible: true }, { text: '我的' }),
        ],
      },
    },
    {
      id: 'p-more', name: '003_更多玩法',
      root: {
        id: 'r-more', type: 'Column', name: '更多玩法', props: { width: 393, height: 852 }, children: [
          n('more-card-coin', 'Text', 'TXT_抛硬币', { x: 40, y: 120, width: 90, height: 24, visible: true }, { text: '抛硬币' }),
          n('more-card-coin-nick', 'Text', 'TXT_抛猫猫硬币', { x: 40, y: 160, width: 90, height: 24, visible: true }, { text: '抛猫猫硬币' }),
        ],
      },
    },
    {
      id: 'p-coin', name: '004_抛硬币',
      root: {
        id: 'r-coin', type: 'Column', name: '抛硬币', props: { width: 393, height: 852 }, children: [
          n('coin-back', 'Column', 'INST_BackButton', { x: 16, y: 40, width: 26, height: 26, visible: true }, {
            children: [n('coin-back-icon', 'Image', 'ICON_Back', { x: 5, y: 5, width: 17, height: 17 })],
          }),
        ],
      },
    },
    {
      id: 'p-me', name: '005_我的',
      root: { id: 'r-me', type: 'Column', name: '我的', props: { width: 393, height: 852 }, children: [n('me-title', 'Text', 'TXT_我的', { x: 150, y: 40, width: 60, height: 24, visible: true }, { text: '我的' })] },
    },
  ],
});

test('analyzeFeaturesLocal：自动识别跨页跳转（底部导航/标签/卡片/返回），任何项目都适用', () => {
  const local = analyzeFeaturesLocal(navDoc());
  const targetOf = nodeId => {
    const action = local.bindings.find(b => b.nodeId === nodeId)?.action;
    if (!action) return undefined;
    if (action.type === 'navigate') return action.target;
    if (action.type === 'back') return action.fallback;
    return undefined;
  };
  assert.equal(targetOf('home-tab-wheel'), 'p-wheel', '首页的「转盘模式」标签应跳到转盘页');
  assert.equal(targetOf('home-tab-me'), 'p-me', '底部导航「我的」应跳到我的页');
  assert.equal(targetOf('home-tab-home'), undefined, '当前页正在显示的「首页」标签不绑定');
  assert.equal(targetOf('wheel-tab-more'), 'p-more', '底部导航「更多玩法」应跳到更多玩法页');
  assert.equal(targetOf('wheel-tab-me'), 'p-me');
  assert.equal(targetOf('wheel-tab-wheel'), undefined, '转盘页自己正在显示的标签不绑定');
  assert.equal(targetOf('more-card-coin'), 'p-coin', '卡片入口「抛硬币」应跳到抛硬币页');
  assert.equal(targetOf('more-card-coin-nick'), 'p-coin', '带叠字的卡片标题「抛猫猫硬币」也能跳到抛硬币页');
  assert.equal(targetOf('coin-back'), 'p-more', '返回按钮应回到进入它的页面');
  assert.equal(local.bindings.find(b => b.nodeId === 'coin-back')?.action.type, 'back', '返回按钮使用运行时返回栈动作');
  assert.equal(targetOf('me-title'), undefined, '页面标题不是跨页入口');
  // 关键控件包含这些跳转节点
  for (const id of ['home-tab-wheel', 'home-tab-me', 'wheel-tab-more', 'more-card-coin', 'coin-back']) {
    assert.ok(local.keyControls.includes(id), `关键控件应包含 ${id}`);
  }
});

test('buildFeaturePrompt：页面目录与底部导航等边缘入口都进入提示词', () => {
  const prompt = buildFeaturePrompt(navDoc());
  assert.ok(prompt.includes('页面目录'));
  for (const id of ['p-home', 'p-wheel', 'p-more', 'p-coin', 'p-me']) assert.ok(prompt.includes(id), `页面目录应包含 ${id}`);
  for (const label of ['更多玩法', '我的', '抛硬币']) assert.ok(prompt.includes(label), `提示词应包含导航文案 ${label}`);
  assert.ok(/底部导航|页面跳转/.test(prompt), '提示词应明确要求识别页面跳转');
});

test('mergeFeaturePlan：同页多个 navigate 绑定都保留，重复页目标归一化到规范页', () => {
  const doc = validateDocument({
    name: '合并测试', activePage: 'home',
    pages: [
      { id: 'home', name: '001_首页', root: { id: 'rh', type: 'Column', name: '首页', props: { width: 393, height: 852 }, children: [
        n('h-tab-more', 'Text', 'TXT_更多玩法', { x: 10, y: 820, width: 60, height: 16, visible: true }, { text: '更多玩法' }),
        n('h-tab-me', 'Text', 'TXT_我的', { x: 300, y: 820, width: 24, height: 16, visible: true }, { text: '我的' }),
      ] } },
      { id: 'more', name: '002_更多玩法', root: { id: 'rm', type: 'Column', name: '更多玩法', props: { width: 393, height: 852 }, children: [] } },
      { id: 'me-first', name: '003_我的', root: { id: 'rm1', type: 'Column', name: '我的', props: { width: 393, height: 852 }, children: [] } },
      { id: 'me-dup', name: '003_我的', root: { id: 'rm2', type: 'Column', name: '我的', props: { width: 393, height: 852 }, children: [] } },
    ],
  });
  const ai = {
    summary: 'AI 跳转', bindings: [
      { pageId: 'home', nodeId: 'h-tab-more', role: 'navigate', label: '更多玩法', action: { type: 'navigate', target: 'more' } },
      { pageId: 'home', nodeId: 'h-tab-me', role: 'navigate', label: '我的', action: { type: 'navigate', target: 'me-dup' } },
    ],
  };
  const local = { bindings: [
    { pageId: 'home', nodeId: 'h-tab-more', role: 'navigate', label: '更多玩法', action: { type: 'navigate', target: 'more' } },
    { pageId: 'home', nodeId: 'h-tab-me', role: 'navigate', label: '我的', action: { type: 'navigate', target: 'me-dup' } },
  ] };
  const merged = mergeFeaturePlan(ai, local, doc);
  const nav = merged.bindings.filter(b => b.action?.type === 'navigate');
  assert.equal(nav.length, 2, '同一页面的两个 navigate 绑定都要保留');
  assert.equal(nav.find(b => b.nodeId === 'h-tab-more').action.target, 'more');
  assert.equal(nav.find(b => b.nodeId === 'h-tab-me').action.target, 'me-first', '重复页目标应归一化到最先出现的规范页');
  // 应用后点击都能跳转
  const applied = validateDocument(applyFeaturePlan(doc, merged, {}).document);
  assert.equal(findNode(applied, 'h-tab-me').action.type, 'navigate');
  assert.equal(findNode(applied, 'h-tab-me').action.target, 'me-first');
});
