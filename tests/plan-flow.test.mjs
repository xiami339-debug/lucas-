import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePlanTasks, createPlanRun, applyTaskPatch, nextRunnableIndex, planSummary } from '../lib/plan-executor.mjs';
import { applyDocumentOps } from '../lib/doc-patch.mjs';
import { prdAcceptance, prdReviewResults, requirementFingerprint, isPassedReviewStatus } from '../lib/prd.mjs';
import { actionTier, isFakeBusinessToast } from '../lib/feature-plan.mjs';

const node = (id, type, name, extra = {}) => ({ id, type, name, text: name, props: { width: 100, height: 40 }, children: [], ...extra });
const baseDoc = () => ({
  name: '计划测试', brief: '', activePage: 'p1', entryPage: 'p1',
  tokens: { background: '#ffffff' },
  pages: [
    { id: 'p1', name: '首页', root: node('root1', 'Column', '首页', { children: [
      node('btn-save', 'Button', '保存'),
      node('txt-title', 'Text', '标题', { text: '旧标题' }),
      { id: 'img-bg', type: 'Image', name: '背景', text: '', props: { width: 300, height: 200, src: 'workbench-asset:abc' }, children: [] },
    ] }) },
    { id: 'p2', name: '我的', root: node('root2', 'Column', '我的', { children: [node('btn-other', 'Button', '其它')] }) },
  ],
  appState: { lists: {}, values: {}, result: '' },
  prd: '确认的 PRD 正文',
  prdItems: [
    { id: 'r1', title: '保存按钮', page: '首页', pageId: 'p1', action: '点击保存', expected: '保存当前内容', nodeIds: ['btn-save'], acceptance: { method: 'manual', steps: ['点击保存'] } },
    { id: 'r2', title: '标题显示', page: '首页', pageId: 'p1', action: '查看标题', expected: '显示新标题', nodeIds: ['txt-title'], acceptance: { method: 'either', steps: ['打开首页'] } },
  ],
});

test('normalizePlanTasks：每条 PRD 必须且只能对应一项任务，阻塞项直接标记 blocked', () => {
  const doc = baseDoc();
  const tasks = normalizePlanTasks([
    { prdId: 'r1', title: '实现保存', implementation: '给按钮绑定真实动作', verification: '点击后状态变化' },
    { prdId: 'r2', title: '标题更新', implementation: '更新标题文案', verification: '检查文字', blocker: '缺少标题数据接口' },
  ], doc.prdItems);
  assert.equal(tasks.length, 2);
  assert.equal(tasks[0].id, 'task:r1');
  assert.equal(tasks[0].pageId, 'p1');
  assert.deepEqual(tasks[0].nodeIds, ['btn-save']);
  assert.equal(tasks[0].status, 'pending');
  assert.equal(tasks[1].status, 'blocked');
  assert.match(tasks[1].message, /缺少标题数据接口/);
  const run = createPlanRun('proj', tasks, 1000);
  assert.equal(run.status, 'idle');
  assert.equal(nextRunnableIndex(run), 0);
  assert.equal(planSummary(run).total, 2);
  assert.equal(planSummary(run).blocked, 1);
  // 缺一条需求 → 拒绝
  assert.throws(() => normalizePlanTasks([{ prdId: 'r1', title: 't', implementation: 'i', verification: 'v' }], doc.prdItems), /没有覆盖全部 PRD/);
  // 重复需求 → 拒绝
  assert.throws(() => normalizePlanTasks([
    { prdId: 'r1', title: 't', implementation: 'i', verification: 'v' },
    { prdId: 'r1', title: 't2', implementation: 'i', verification: 'v' },
  ], doc.prdItems), /重复或缺失/);
  // 不存在的需求 → 拒绝
  assert.throws(() => normalizePlanTasks([
    { prdId: 'r9', title: 't', implementation: 'i', verification: 'v' },
  ], doc.prdItems), /不存在的需求/);
});

test('applyTaskPatch：只改本需求关联页面与控件，不改变其它页面和素材', () => {
  const doc = baseDoc();
  const [task] = normalizePlanTasks([
    { prdId: 'r1', title: '实现保存', implementation: '绑定动作', verification: '点击可用' },
    { prdId: 'r2', title: '标题更新', implementation: '更新标题', verification: '看文字' },
  ], doc.prdItems);
  const result = applyTaskPatch(doc, task, { summary: '给保存按钮绑定真实动作', ops: [
    { op: 'setAction', pageId: 'p1', nodeId: 'btn-save', action: { type: 'toggle', key: 'saved', initial: 'off', states: { on: { patch: {}, message: '已开启' }, off: { patch: {}, message: '已关闭' } } } },
    { op: 'setProps', pageId: 'p1', nodeId: 'btn-save', props: { background: '#7250D5', radius: 12 } },
  ] });
  assert.equal(result.changed, true);
  assert.equal(result.applied.length, 2);
  const btn = result.document.pages[0].root.children.find(n => n.id === 'btn-save');
  assert.equal(btn.action.type, 'toggle');
  assert.equal(btn.props.background, '#7250D5');
  // 原文档未被修改
  assert.equal(doc.pages[0].root.children.find(n => n.id === 'btn-save').action, undefined);
  // 其它页面、图片素材引用、标题保持原样
  assert.deepEqual(result.document.pages[1], doc.pages[1]);
  assert.equal(result.document.pages[0].root.children.find(n => n.id === 'img-bg').props.src, 'workbench-asset:abc');
  assert.equal(result.document.pages[0].root.children.find(n => n.id === 'txt-title').text, '旧标题');
  assert.throws(() => applyTaskPatch(doc, task, { ops: [{ op: 'setText', pageId: 'p2', nodeId: 'btn-other', text: 'x' }] }), /只能修改本条需求关联的页面/);
  assert.throws(() => applyTaskPatch(doc, task, { ops: [{ op: 'setText', pageId: 'p1', nodeId: 'txt-title', text: 'x' }] }), /只能修改本条需求关联的控件/);
  assert.throws(() => applyTaskPatch(doc, task, { ops: [{ op: 'setProps', pageId: 'p1', nodeId: 'btn-save', props: { src: 'data:image/png;base64,xxx' } }] }), /不允许通过开发计划修改属性 src/);
  assert.throws(() => applyTaskPatch(doc, task, { ops: [{ op: 'setProps', pageId: 'p1', nodeId: 'img-bg', props: { width: 1 } }] }), /只能修改本条需求关联的控件/);
  assert.throws(() => applyTaskPatch(doc, task, { ops: [{ op: 'setProps', pageId: 'p1', nodeId: 'btn-save', props: { children: 'x' } }] }), /不允许通过开发计划修改属性 children/);
});

test('applyTaskPatch：假业务提示、空修改与原样修改都标记阻塞而不是成功', () => {
  const doc = baseDoc();
  const [task] = normalizePlanTasks([
    { prdId: 'r1', title: '实现保存', implementation: '绑定动作', verification: '点击可用' },
    { prdId: 'r2', title: '标题更新', implementation: '更新标题', verification: '看文字' },
  ], doc.prdItems);
  for (const action of [
    { type: 'toast', message: '保存成功' },
    { type: 'toast', message: '即将上线，敬请期待' },
    { type: 'toast', message: '已点击' },
  ]) {
    assert.throws(
      () => applyTaskPatch(doc, task, { ops: [{ op: 'setAction', pageId: 'p1', nodeId: 'btn-save', action }] }),
      error => error.blocked === true,
      JSON.stringify(action),
    );
  }
  assert.throws(() => applyTaskPatch(doc, task, { ops: [] }), error => error.blocked === true && /没有产生任何页面修改|未生成可执行修改/.test(error.message));
  assert.throws(() => applyTaskPatch(doc, task, { blocker: '当前运行时不支持保存动作', ops: [] }), error => error.blocked === true && /阻塞/ .test(error.message) || /当前运行时不支持/.test(error.message));
  assert.throws(() => applyTaskPatch(doc, task, { ops: [{ op: 'setText', pageId: 'p1', nodeId: 'btn-save', text: '保存' }] }), error => error.blocked === true && /没有实际变化/.test(error.message));
});

test('applyDocumentOps：增量保存只应用指定字段，拒绝素材与非法动作', () => {
  const doc = baseDoc();
  const result = applyDocumentOps(doc, [
    { op: 'setNodeText', pageId: 'p1', nodeId: 'txt-title', value: '新标题' },
    { op: 'setNodeProp', pageId: 'p1', nodeId: 'btn-save', key: 'radius', value: 16 },
    { op: 'deleteNodeProp', pageId: 'p1', nodeId: 'img-bg', key: 'fit' },
    { op: 'setNodeAction', pageId: 'p1', nodeId: 'btn-save', action: { type: 'navigate', target: 'p2', message: '已打开我的' } },
  ]);
  assert.equal(result.applied.length, 4);
  const title = result.document.pages[0].root.children.find(n => n.id === 'txt-title');
  assert.equal(title.text, '新标题');
  assert.equal(result.document.pages[0].root.children.find(n => n.id === 'btn-save').props.radius, 16);
  assert.equal(result.document.pages[0].root.children.find(n => n.id === 'btn-save').action.target, 'p2');
  assert.equal(result.document.pages[0].root.children.find(n => n.id === 'img-bg').props.src, 'workbench-asset:abc');
  assert.equal(doc.pages[0].root.children.find(n => n.id === 'txt-title').text, '旧标题');
  assert.equal(doc.pages[0].root.children.find(n => n.id === 'img-bg').props.fit, undefined);
  assert.throws(() => applyDocumentOps(doc, [{ op: 'setNodeProp', pageId: 'p1', nodeId: 'img-bg', key: 'src', value: 'data:image/png;base64,AA' }]), /图片素材请使用图片替换入口保存/);
  assert.throws(() => applyDocumentOps(doc, [{ op: 'setNodeAction', pageId: 'p1', nodeId: 'btn-save', action: { type: 'hack' } }]), /交互动作类型无效/);
  assert.throws(() => applyDocumentOps(doc, [{ op: 'setMeta', key: 'prd', value: '越权' }]), /不允许修改字段/);
  assert.throws(() => applyDocumentOps(doc, []), /没有要保存的修改/);
});

test('PRD 验收：逐条指纹失效，只影响被改动的需求；必须填写实测记录', () => {
  const doc = baseDoc();
  const r1 = requirementFingerprint(doc, doc.prdItems[0]);
  const r2 = requirementFingerprint(doc, doc.prdItems[1]);
  assert.notEqual(r1, r2);
  const firstReport = prdAcceptance(doc, null);
  assert.equal(firstReport.items.every(item => item.status === 'unverified' && item.issue === ''), true);
  const results = prdReviewResults(firstReport, [
    { id: 'r1', status: 'passed', note: '点击后按钮切换为开启', device: 'MuMu 12', steps: ['打开首页', '点击保存'], result: '状态变为开启' },
    { id: 'r2', status: 'failed', note: '标题仍显示旧标题', device: 'MuMu 12' },
  ]);
  assert.equal(results[0].fingerprint, r1);
  assert.equal(results[0].device, 'MuMu 12');
  assert.deepEqual(results[0].steps, ['打开首页', '点击保存']);
  assert.equal(results[0].result, '状态变为开启');
  const saved = { key: firstReport.key, results };
  // 修改 r2 关联的标题文字：r2 失效，r1 的人工通过记录保留
  const edited = structuredClone(doc);
  edited.pages[0].root.children.find(n => n.id === 'txt-title').text = '新标题';
  const second = prdAcceptance(edited, saved);
  const item1 = second.items.find(item => item.id === 'r1');
  const item2 = second.items.find(item => item.id === 'r2');
  assert.equal(item1.status, 'passed');
  assert.equal(item1.record.mode, 'manual');
  assert.equal(item1.staleRecord, undefined);
  assert.equal(item2.status, 'unverified');
  assert.equal(item2.record, null);
  assert.equal(item2.staleRecord, true);
  // 人工保存必须有实测记录；自动通过只能由 allowAuto 的自动验收写入
  assert.throws(() => prdReviewResults(second, [{ id: 'r1', status: 'passed', note: '' }]), /请填写/);
  assert.throws(() => prdReviewResults(second, [{ id: 'r2', status: 'auto-passed', note: '自动' }]), /无法记录/);
  const auto = prdReviewResults(second, [{ id: 'r2', status: 'auto-passed', note: '自动回放通过', mode: 'auto' }], { allowAuto: true });
  assert.throws(() => prdReviewResults(second, [{ id: 'r2', status: 'auto-passed', note: '冒充自动', mode: 'auto' }]), /无法记录/);
  assert.equal(auto[0].mode, 'auto');
  assert.equal(isPassedReviewStatus('auto-passed'), true);
  assert.equal(isPassedReviewStatus('failed'), false);
});

test('动作分级：假业务提示只算外观，不算动作已绑定', () => {
  assert.equal(isFakeBusinessToast({ type: 'toast', message: '支付成功' }), true);
  assert.equal(isFakeBusinessToast({ type: 'toast', message: '已添加到购物车' }), false);
  assert.equal(actionTier({ type: 'toast', message: '支付成功' }), 'appearance');
  assert.equal(actionTier({ type: 'toast', message: '已点击' }), 'appearance');
  assert.equal(actionTier({ type: 'toast', message: '提示' }), 'appearance');
  assert.equal(actionTier({ type: 'navigate', target: 'p2', message: '已打开' }), 'action-bound');
  assert.equal(actionTier({ type: 'toggle', key: 'k' }), 'action-bound');
});
