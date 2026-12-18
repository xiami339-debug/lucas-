import test from 'node:test';
import assert from 'node:assert/strict';
import {
  auditFeatureCompleteness, exportGateDecision, findPlaceholderInteractions, sanitizeFeatures,
} from '../lib/feature-plan.mjs';
import {
  collectReplayPlan, replayRequired, adjustBoundaryState, describeReplayPlan, REPLAY_ACTIONS,
} from '../lib/interaction-replay.mjs';

const toggleAction = (key = 'power', extra = {}) => ({
  type: 'toggle', key, initial: 'off',
  states: { on: { patch: {}, message: '已开启' }, off: { patch: {}, message: '已关闭' } },
  ...extra,
});
const cycleAction = (key = 'mode') => ({
  type: 'cycle', key,
  steps: [{ value: '制冷', patch: {} }, { value: '制热', patch: {} }],
});
const adjustAction = (key = 'temp', extra = {}) => ({ type: 'adjust', key, initial: 26, delta: 1, min: 16, max: 30, ...extra });

function makeDoc({ actions = [toggleAction()], extraChildren = [], steps = [], pagesExtra = [] } = {}) {
  const children = [
    ...actions.map((action, i) => ({
      id: `ctl-${i}`, type: 'Button', name: `控件${i}`, text: `控件${i}`,
      props: { x: 10 + i * 20, y: 40, width: 60, height: 40 }, action,
    })),
    ...extraChildren,
  ];
  return {
    name: '质量门禁测试',
    activePage: 'home',
    appState: { lists: {}, values: {}, result: '' },
    features: {
      applied: true, source: 'rules', summary: '测试清单',
      plan: { summary: '测试清单', controls: [], keyControls: [], acceptance: { flowTitle: steps.length ? '流程' : '', steps }, transforms: [], bindings: [] },
    },
    pages: [
      { id: 'home', name: '首页', figmaSource: { logicalWidth: 393 }, root: { id: 'root', type: 'Column', props: {}, children } },
      ...pagesExtra,
    ],
  };
}

test('findPlaceholderInteractions：识别占位提示、原地跳转与失效跳转，不误伤真实提示', () => {
  const doc = makeDoc({
    actions: [
      { type: 'toast', message: '测试' },
      { type: 'navigate', target: 'home' },
      { type: 'navigate', target: 'ghost' },
      { type: 'toast', message: '通知设置即将上线，敬请期待' },
      { type: 'navigate', target: 'other' },
    ],
    pagesExtra: [{ id: 'other', name: '其它', root: { id: 'root2', type: 'Column', props: {}, children: [] } }],
  });
  const list = findPlaceholderInteractions(doc);
  assert.equal(list.length, 3, JSON.stringify(list));
  assert.match(list[0].reason, /占位提示/);
  assert.match(list[1].reason, /跳转指向当前页/);
  assert.match(list[2].reason, /跳转目标页不存在/);
  assert.equal(findPlaceholderInteractions(makeDoc({ actions: [{ type: 'toast', message: '已开启' }] })).length, 0);
});

test('collectReplayPlan：按导航图 BFS 生成路径，累加坐标并跳过隐藏面板', () => {
  const pagesExtra = [
    {
      id: 'ac', name: '空调遥控器', figmaSource: { logicalWidth: 393 },
      root: {
        id: 'ac-root', type: 'Column', props: {},
        children: [
          { id: 'ac-power', type: 'Button', name: '电源', text: '电源', props: { x: 10, y: 20, width: 50, height: 50 }, action: toggleAction('ac_power') },
          {
            id: 'ac-card', type: 'Card', name: '模式卡片', props: { x: 100, y: 30 }, children: [
              { id: 'ac-mode', type: 'Card', name: '模式', props: { x: 5, y: 6, width: 40, height: 40 }, action: cycleAction('ac_mode') },
            ],
          },
          {
            id: 'ac-hidden', type: 'Card', name: '隐藏菜单', props: { visible: false }, children: [
              { id: 'ac-hidden-toggle', type: 'Button', name: '隐藏开关', props: { x: 1, y: 1, width: 20, height: 20 }, action: toggleAction('hidden') },
            ],
          },
          { id: 'ac-temp', type: 'Button', name: '升温', props: { x: 10, y: 200, width: 40, height: 40 }, action: adjustAction('ac_temp') },
        ],
      },
    },
    {
      id: 'unreachable', name: '孤立页', root: { id: 'u-root', type: 'Column', props: {}, children: [
        { id: 'u-toggle', type: 'Button', name: '孤立开关', props: { x: 0, y: 0, width: 10, height: 10 }, action: toggleAction('u') },
      ] },
    },
  ];
  const doc = makeDoc({
    actions: [{ type: 'navigate', target: 'ac' }],
    extraChildren: [],
    pagesExtra,
  });
  // 给首页导航按钮改成可读名称
  doc.pages[0].root.children[0].name = 'Add 空调';
  doc.pages[0].root.children[0].text = 'Add 空调';
  const plan = collectReplayPlan(doc, { startPageId: 'home' });
  assert.equal(plan.startPageId, 'home');
  assert.equal(plan.total, 3); // 首页 0 个（只有导航）+ 空调页 3 个（隐藏开关不算）
  assert.deepEqual(plan.unreachable, ['孤立页']);
  assert.deepEqual(plan.actions.sort(), ['adjust', 'cycle', 'toggle']);
  const ac = plan.pages.find(p => p.pageId === 'ac');
  assert.equal(ac.path.length, 1);
  assert.equal(ac.path[0].label, 'Add 空调');
  assert.equal(ac.path[0].target, 'ac');
  const mode = ac.controls.find(c => c.nodeId === 'ac-mode');
  assert.equal(mode.x, 105); // 100 + 5
  assert.equal(mode.y, 36); // 30 + 6
  assert.equal(ac.controls.some(c => c.key === 'hidden'), false);
  assert.equal(replayRequired(doc), true);
  assert.match(describeReplayPlan(plan), /可回放 3 个交互控件/);
  // 孤立页的控件不被计入回放；没有交互动作的文档不需要回放
  const plain = makeDoc({ actions: [{ type: 'toast', message: '提示' }] });
  assert.equal(replayRequired(plain), false);
  assert.equal(collectReplayPlan(plain).total, 0);
  assert.match(describeReplayPlan(collectReplayPlan(plain)), /没有需要回放/);
});

test('adjustBoundaryState：步进到边界时跳过而不是判失败', () => {
  assert.deepEqual(REPLAY_ACTIONS, ['toggle', 'cycle', 'adjust']);
  assert.equal(adjustBoundaryState(adjustAction('t'), { t: '26' }).skip, false);
  assert.equal(adjustBoundaryState(adjustAction('t'), { t: '30' }).skip, true);
  assert.match(adjustBoundaryState(adjustAction('t'), { t: '30' }).reason, /最大值/);
  assert.equal(adjustBoundaryState(adjustAction('t', { delta: -1 }), { t: '16' }).skip, true);
  assert.equal(adjustBoundaryState(adjustAction('t', { delta: -1 }), { t: '26' }).skip, false);
  assert.equal(adjustBoundaryState(adjustAction(''), {}).skip, true);
});

test('exportGateDecision：纯交互项目由交互回放作为运行时门禁，未回放拦截、通过后放行', () => {
  const doc = makeDoc({ actions: [toggleAction('ac_power'), cycleAction('ac_mode')] });
  // 审计里出现待回放项，不再要求不存在的流程验收
  const pending = auditFeatureCompleteness(doc, { revision: 5 });
  assert.equal(pending.structural, true, JSON.stringify(pending.checks.filter(c => !c.ok)));
  const replayCheck = pending.checks.find(c => c.id === 'acceptance-replay');
  assert.ok(replayCheck);
  assert.equal(replayCheck.ok, false);
  assert.equal(pending.checks.some(c => c.id === 'acceptance-preview'), false);
  assert.equal(pending.passed, false);

  const blocked = exportGateDecision(doc, { revision: 5 });
  assert.equal(blocked.applies, true);
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.skipped, false);
  assert.match(blocked.error, /交互回放通过/);
  assert.match(blocked.error, /尚未运行交互回放/);
  assert.deepEqual(blocked.failed.map(c => c.id), ['acceptance-replay']);

  // 回放通过且版本一致 → 放行
  const passedDoc = structuredClone(doc);
  passedDoc.features.quality = {
    replay: { passed: true, summary: '交互回放通过：2 个', total: 2, passedCount: 2, revision: 5, at: Date.now(), steps: [{ page: '首页', label: '控件0', action: 'toggle', key: 'ac_power', ok: true }] },
  };
  const passed = exportGateDecision(passedDoc, { revision: 5 });
  assert.equal(passed.blocked, false);
  assert.equal(passed.skipped, false);
  assert.equal(passed.failed.length, 0);
  assert.equal(auditFeatureCompleteness(passedDoc, { revision: 5 }).passed, true);

  // 文档改过（revision 6）旧回放记录失效 → 拦截并说明版本
  const stale = exportGateDecision(passedDoc, { revision: 6 });
  assert.equal(stale.blocked, true);
  assert.match(stale.failed[0].detail, /旧版本.*rev 5.*当前 rev 6/);

  // 回放失败 → 拦截
  const failedDoc = structuredClone(passedDoc);
  failedDoc.features.quality.replay = { ...failedDoc.features.quality.replay, passed: false, summary: '交互回放未通过：1 个控件未生效' };
  const failedDecision = exportGateDecision(failedDoc, { revision: 5 });
  assert.equal(failedDecision.blocked, true);
  assert.match(failedDecision.error, /交互回放未通过/);

  // 明确跳过后放行并记录 skip
  const skipped = exportGateDecision(doc, { skipAcceptance: true, revision: 5 });
  assert.equal(skipped.blocked, false);
  assert.equal(skipped.skipped, true);
  assert.ok(skipped.failed.some(c => c.id === 'acceptance-replay'));
});

test('exportGateDecision：带验收步骤的项目仍需模拟器完整流程验收，且新旧版本记录要匹配', () => {
  const steps = [{ type: 'spin', pageId: 'home', nodeId: 'start', label: '转盘' }];
  const doc = makeDoc({ actions: [toggleAction('power')], steps });
  const pending = auditFeatureCompleteness(doc, { revision: 8 });
  const ids = pending.checks.filter(c => c.id.startsWith('acceptance-')).map(c => c.id);
  assert.deepEqual(ids, ['acceptance-preview', 'acceptance-replay']);
  assert.equal(pending.structural, true, JSON.stringify(pending.checks.filter(c => !c.ok)));

  const done = structuredClone(doc);
  done.features.acceptance = { preview: { passed: true, summary: '流程通过', revision: 8 } };
  done.features.quality = { replay: { passed: true, summary: '回放通过', total: 1, passedCount: 1, revision: 8, steps: [] } };
  assert.equal(exportGateDecision(done, { revision: 8 }).blocked, false);
  // 只通过完整流程验收、没有回放 → 仍拦截
  const noReplay = structuredClone(done);
  delete noReplay.features.quality;
  const d1 = exportGateDecision(noReplay, { revision: 8 });
  assert.equal(d1.blocked, true);
  assert.deepEqual(d1.failed.map(c => c.id), ['acceptance-replay']);
  // 完整流程验收记录属于旧版本 → 拦截
  const stalePreview = structuredClone(done);
  stalePreview.features.acceptance.preview.revision = 7;
  const d2 = exportGateDecision(stalePreview, { revision: 8 });
  assert.equal(d2.blocked, true);
  assert.deepEqual(d2.failed.map(c => c.id), ['acceptance-preview']);
  assert.match(d2.failed[0].detail, /旧版本/);
  // APK 复验记录不参与导出前拦截
  const apkFailed = structuredClone(done);
  apkFailed.features.acceptance.apk = { passed: false, summary: 'APK 复验未通过' };
  assert.equal(exportGateDecision(apkFailed, { revision: 8 }).blocked, false);
  assert.equal(auditFeatureCompleteness(apkFailed, { revision: 8 }).passed, false);
});

test('exportGateDecision：占位交互与原地跳转会让结构审计失败', () => {
  const doc = makeDoc({ actions: [toggleAction('power'), { type: 'navigate', target: 'home' }] });
  doc.features.quality = { replay: { passed: true, summary: '回放通过', revision: 3, total: 1, passedCount: 1, steps: [] } };
  const audit = auditFeatureCompleteness(doc, { revision: 3 });
  assert.equal(audit.structural, false);
  assert.equal(audit.checks.find(c => c.id === 'no-placeholder-interactions').ok, false);
  const decision = exportGateDecision(doc, { revision: 3 });
  assert.equal(decision.blocked, true);
  assert.match(decision.error, /没有占位提示/);
  // 旧的「已点击」占位仍由 no-stub-toasts 与 key-controls 拦截
  const stub = makeDoc({ actions: [toggleAction('power'), { type: 'toast', message: '已点击' }] });
  const stubAudit = auditFeatureCompleteness(stub, { revision: 3 });
  assert.equal(stubAudit.checks.find(c => c.id === 'no-stub-toasts').ok, false);
});

test('sanitizeFeatures：保留并清洗 quality.replay 记录（含版本戳与步骤白名单）', () => {
  const out = sanitizeFeatures({
    applied: true, summary: 'x',
    quality: {
      replay: {
        passed: true, summary: '回放通过', total: 3, passedCount: 2, skippedCount: 1, revision: 55, at: 123,
        evil: 'drop-me',
        steps: [{ page: '首页', label: '电源', action: 'toggle', key: 'power', ok: true, tap: [100, 200], attempts: 2, repaired: true, extra: 'x' }, 'bad'],
      },
      other: { ignored: true },
    },
  });
  assert.equal(out.quality.other, undefined);
  assert.equal(out.quality.replay.passed, true);
  assert.equal(out.quality.replay.revision, 55);
  assert.equal(out.quality.replay.skippedCount, 1);
  assert.equal(out.quality.replay.evil, undefined);
  assert.equal(out.quality.replay.steps.length, 1);
  assert.deepEqual(out.quality.replay.steps[0].tap, [100, 200]);
  assert.equal(out.quality.replay.steps[0].extra, undefined);
  assert.equal(sanitizeFeatures({ applied: true }).quality, undefined);
});
