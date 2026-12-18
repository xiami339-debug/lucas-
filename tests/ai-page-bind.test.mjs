import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pageOutline, chunkPages, sanitizePagePlan, bindPagesWithAI, mergePaginatedAI,
} from '../lib/ai-page-bind.mjs';
import { analyzeFeaturesLocal, auditFeatureCompleteness, applyFeaturePlan } from '../lib/feature-plan.mjs';
import { validateDocument } from '../android-native.mjs';

const node = (id, type, name, props = {}, extra = {}) => ({
  id, type, name, text: '', props: { width: 100, height: 40, ...props }, children: [], ...extra,
});
const text = (id, name, value, props = {}, extra = {}) => node(id, 'Text', name, props, { text: value, ...extra });
const box = (id, name, props = {}, children = [], extra = {}) => node(id, 'Column', name, props, { children, ...extra });

function sampleDoc() {
  const home = {
    id: 'page-home', name: '首页',
    root: box('p1-ds-2eba-root', '首页', { width: 393, height: 852 }, [
      box('p1-ds-2eba-more', 'More menu', { x: 320, y: 40, width: 32, height: 32 }, []),
      text('p1-ds-2eba-title', 'Title', '我的设备', { x: 20, y: 12, width: 160, height: 26 }),
    ]),
  };
  const profile = {
    id: 'page-profile', name: '我的',
    root: box('p2-ds-2eba-root', '我的', { width: 393, height: 852 }, [
      box('p2-ds-2eba-banner', 'Member banner', { x: 12, y: 100, width: 360, height: 80 }, [
        text('p2-ds-2eba-banner-text', '会员中心', '会员中心', { x: 20, y: 20, width: 120, height: 24 }),
      ]),
      box('p2-ds-2eba-row', 'Group 1', { x: 20, y: 240, width: 340, height: 48 }, [
        text('p2-ds-2eba-row-text', 'Row title', '通知设置', { x: 16, y: 12, width: 160, height: 24 }),
      ]),
      text('p2-ds-2eba-help-text', 'Row title 帮助中心', '帮助中心', { x: 96, y: 400, width: 168, height: 25 }),
      box('p2-ds-2eba-help-chevron', 'Chevron 帮助中心', { x: 354, y: 405, width: 17, height: 17 }, []),
    ]),
  };
  return {
    name: 'AI 分页测试', brief: '', activePage: 'page-home', entryPage: 'page-home',
    tokens: { background: '#ffffff' }, pages: [home, profile],
  };
}

test('pageOutline：输出节点短 id、名称、文本、坐标与已有动作，不带图片数据', () => {
  const doc = sampleDoc();
  doc.pages[0].root.children.push(node('p1-ds-2eba-img', 'Image', 'Banner', { width: 393, height: 100, src: 'data:image/png;base64,AAAA' }));
  const outline = pageOutline(doc.pages[0]);
  assert.match(outline, /more Column More menu @320,40 32x32/);
  assert.match(outline, /title Text Title 「我的设备」/);
  assert.doesNotMatch(outline, /base64/);
});

test('chunkPages：按页数与字符上限分批，每批都带完整页面目录', () => {
  const doc = sampleDoc();
  const chunks = chunkPages(doc, { maxPages: 1 });
  assert.equal(chunks.length, 2);
  assert.deepEqual(chunks[0].pageIds, ['page-home']);
  assert.deepEqual(chunks[1].pageIds, ['page-profile']);
  assert.match(chunks[0].prompt, /页面目录（共 2 页）/);
  assert.match(chunks[0].prompt, /page-profile = 我的/);
  assert.match(chunks[1].prompt, /banner-text Text 会员中心 「会员中心」/);
  const single = chunkPages(doc, { maxPages: 5, maxChars: 50000 });
  assert.equal(single.length, 1);
  assert.deepEqual(single[0].pageIds, ['page-home', 'page-profile']);
});

test('sanitizePagePlan：过滤幻觉页面/节点、不支持的动作和非法跳转', () => {
  const doc = sampleDoc();
  const raw = JSON.stringify({
    summary: '补充两处',
    bindings: [
      { pageId: 'page-home', nodeId: 'p1-ds-2eba-more', role: 'menu', label: '更多', action: { type: 'toast', message: '更多' }, feedback: '提示' },
      { pageId: 'page-profile', nodeId: 'p2-ds-2eba-banner', role: 'toast', label: '会员中心', action: { type: 'toast', message: '会员中心即将上线，敬请期待' } },
      { pageId: 'page-home', nodeId: 'not-exist', label: 'x', action: { type: 'toast', message: 'x' } },
      { pageId: 'page-unknown', nodeId: 'p1-ds-2eba-more', label: 'x', action: { type: 'toast', message: 'x' } },
      { pageId: 'page-home', nodeId: 'p1-ds-2eba-title', label: 'x', action: { type: 'hackScript', code: '1' } },
      { pageId: 'page-home', nodeId: 'p1-ds-2eba-title', label: '跳', action: { type: 'navigate', target: 'page-missing' } },
      { pageId: 'page-home', nodeId: 'p1-ds-2eba-more', label: '重复', action: { type: 'toast', message: '重复' } },
    ],
    transforms: [
      { kind: 'hideNode', pageId: 'page-home', nodeId: 'p1-ds-2eba-more' },
      { kind: 'hideNode', pageId: 'page-home', nodeId: 'p1-ds-2eba-nope' },
      { kind: 'deletePage', pageId: 'page-home' },
    ],
    vars: { ok_key: '值', 'bad key!': 'x', empty: '' },
  });
  const part = sanitizePagePlan(raw, doc, ['page-home', 'page-profile']);
  assert.equal(part.bindings.length, 2);
  assert.deepEqual(part.bindings.map(b => b.nodeId), ['p1-ds-2eba-more', 'p2-ds-2eba-banner']);
  assert.equal(part.postsanitized, undefined);
  assert.ok(part.rejected.some(r => /不存在/.test(r)));
  assert.ok(part.rejected.some(r => /不在本批范围/.test(r)));
  assert.ok(part.rejected.some(r => /hackScript/.test(r)));
  assert.ok(part.rejected.some(r => /跳转目标页面不存在/.test(r)));
  assert.ok(part.rejected.some(r => /重复绑定/.test(r)));
  assert.equal(part.transforms.length, 1);
  assert.deepEqual(part.vars, { ok_key: '值' });
  // 只接受本批页面：节点存在但不在本批时丢弃
  const limited = sanitizePagePlan(raw, doc, ['page-home']);
  assert.ok(limited.bindings.every(b => b.pageId === 'page-home'));
  assert.ok(limited.rejected.some(r => /不在本批范围/.test(r)));
});

test('sanitizePagePlan：非法 JSON / Markdown 代码块 / 字符串输入', () => {
  const doc = sampleDoc();
  assert.deepEqual(sanitizePagePlan('not json', doc, ['page-home']).bindings, []);
  const fenced = '```json\n{"bindings":[{"pageId":"page-home","nodeId":"p1-ds-2eba-more","action":{"type":"toast","message":"hi"}}]}\n```';
  assert.equal(sanitizePagePlan(fenced, doc, ['page-home']).bindings.length, 1);
  assert.equal(sanitizePagePlan({ bindings: [{ pageId: 'page-home', nodeId: 'p1-ds-2eba-more', action: { type: 'toast', message: 'obj' } }] }, doc, ['page-home']).bindings.length, 1);
});

test('bindPagesWithAI：逐批调用模型、汇总去重、失败批次记录原因不中断', async () => {
  const doc = sampleDoc();
  const calls = [];
  const callModel = async (prompt, meta) => {
    calls.push(meta);
    if (meta.index === 1) throw new Error('模型超时');
    return JSON.stringify({
      summary: '首页补充提示',
      bindings: [{ pageId: 'page-home', nodeId: 'p1-ds-2eba-more', role: 'toast', label: '更多', action: { type: 'toast', message: '更多操作' } }],
    });
  };
  const result = await bindPagesWithAI(doc, callModel, { maxPages: 1 });
  assert.equal(calls.length, 2);
  assert.equal(result.chunks, 2);
  assert.equal(result.bindings, 1);
  assert.equal(result.plan.bindings[0].nodeId, 'p1-ds-2eba-more');
  assert.ok(result.rejected.some(r => /第 2 批调用失败：模型超时/.test(r)));
  assert.match(result.plan.summary, /AI 分页识别：2 批 \/ 2 页/);
});

test('mergePaginatedAI：本地规则优先，AI 只补缺并可被应用/审计', async () => {
  const doc = sampleDoc();
  const local = analyzeFeaturesLocal(doc);
  // 本地已识别「通知设置」行提示；AI 再给它和会员中心横幅补充提示
  const aiResult = await bindPagesWithAI(doc, async () => JSON.stringify({
    bindings: [
      { pageId: 'page-profile', nodeId: 'p2-ds-2eba-row', role: 'toast', label: '通知设置', action: { type: 'toast', message: 'AI 重复' } },
      { pageId: 'page-profile', nodeId: 'p2-ds-2eba-banner', role: 'toast', label: '会员中心', action: { type: 'toast', message: '会员中心即将上线，敬请期待' } },
    ],
  }), { maxPages: 1 });
  // 本地规则不再伪造「通知设置/会员中心/帮助中心」提示，而是标记阻塞。
  assert.equal(local.bindings.length, 0, '信息行与横幅不生成假业务提示');
  const localBlockedIds = local.blocked.map(b => b.nodeId);
  for (const id of ['p2-ds-2eba-row', 'p2-ds-2eba-banner', 'p2-ds-2eba-help-text']) assert.ok(localBlockedIds.includes(id), id + ' 标记为阻塞');
  const merged = mergePaginatedAI(doc, local, aiResult.plan);
  // AI 的「即将上线，敬请期待」同样不能变成绑定，转为阻塞项。
  assert.ok(!merged.bindings.some(b => b.nodeId === 'p2-ds-2eba-banner'), 'AI 的假业务提示不得应用为动作');
  assert.ok(merged.blocked.some(b => b.nodeId === 'p2-ds-2eba-banner' && /只是提示文字/.test(b.reason)), 'AI 假业务提示标记阻塞');
  const profileBindings = merged.bindings.filter(b => b.pageId === 'page-profile');
  const rowBindings = profileBindings.filter(b => b.nodeId === 'p2-ds-2eba-row');
  assert.equal(rowBindings.length, 1, '同一节点不重复绑定');
  assert.equal(rowBindings[0].action.message, 'AI 重复', '同一节点沿用 AI 结果，不重复追加本地绑定');
  assert.ok(local.blocked.every(b => merged.blocked.some(m => m.nodeId === b.nodeId)), '本地阻塞项未被丢弃');

  const out = validateDocument(applyFeaturePlan(doc, merged).document);
  const audit = auditFeatureCompleteness(out);
  assert.equal(audit.structural, true, JSON.stringify(audit.checks.filter(c => !c.ok)));
  assert.equal(audit.blockers.length >= 3, true, '阻塞项随功能计划保存并返回审计');
  assert.equal(out.pages[1].root.children.find(n => n.id === 'p2-ds-2eba-banner')?.action, undefined, '没有给横幅写入假动作');
});
