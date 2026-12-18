import test from 'node:test';
import assert from 'node:assert/strict';
import { auditInteractions, autofillInteractions, starterDocument, validateDocument } from '../android-native.mjs';

const button = (id, text, action) => ({
  id, type: 'Button', name: text, text, props: {}, children: [],
  ...(action ? { action } : {}),
});
const column = (id, children) => ({ id, type: 'Column', name: '容器', text: '', props: {}, children });

function twoPages(homeChildren, detailChildren = []) {
  return {
    name: '测试', brief: '', activePage: 'home', entryPage: 'home',
    tokens: { background: '#FFFFFF' },
    pages: [
      { id: 'home', name: '首页', root: column('root-home', homeChildren) },
      { id: 'detail', name: '详情', root: column('root-detail', detailChildren) },
    ],
  };
}

test('审计能数出按钮总数、已连线数和缺失原因', () => {
  const doc = twoPages([
    button('b1', '去详情', { type: 'navigate', target: 'detail' }),
    button('b2', '提交'),
    button('b3', '坏目标', { type: 'navigate', target: 'nowhere' }),
    { id: 't1', type: 'Text', name: '标题', text: '不该被统计', props: {}, children: [] },
  ]);

  const audit = auditInteractions(doc);
  assert.equal(audit.total, 3);
  assert.equal(audit.linked, 1);
  assert.deepEqual(audit.missing.map(item => item.nodeId), ['b2', 'b3']);
  assert.equal(audit.missing[0].reason, 'no-action');
  assert.equal(audit.missing[1].reason, 'bad-target');
  assert.equal(audit.missing[0].pageId, 'home');
});

test('嵌套在卡片里的按钮也会被审计到', () => {
  const nested = {
    id: 'card1', type: 'Card', name: '卡片', text: '', props: {},
    children: [button('inner', '立即预约')],
  };
  const audit = auditInteractions(twoPages([nested]));
  assert.equal(audit.total, 1);
  assert.equal(audit.missing[0].nodeId, 'inner');
});

test('补齐只给没有动作的按钮补，已有动作原样保留', () => {
  const doc = twoPages([
    button('b1', '去详情', { type: 'navigate', target: 'detail' }),
    button('b2', '提交订单'),
    button('b3', '坏目标', { type: 'navigate', target: 'nowhere' }),
  ]);

  const result = autofillInteractions(doc);
  assert.equal(result.filled, 1);

  const [b1, b2, b3] = doc.pages[0].root.children;
  assert.deepEqual(b1.action, { type: 'navigate', target: 'detail' });
  assert.equal(b2.action.type, 'toast');
  assert.match(b2.action.message, /提交订单/);
  assert.equal(b3.action.target, 'nowhere', '坏目标不会被擅自改写，留给用户确认');
  assert.equal(result.missing.length, 1);
  assert.equal(result.missing[0].reason, 'bad-target');
});

test('返回类按钮跳到入口页，而不是弹提示', () => {
  const doc = twoPages([button('go', '进入详情', { type: 'navigate', target: 'detail' })], [
    button('back', '返回'),
    button('save', '收藏'),
  ]);

  const result = autofillInteractions(doc);
  assert.equal(result.filled, 2);
  const [back, save] = doc.pages[1].root.children;
  assert.deepEqual(back.action, { type: 'navigate', target: 'home', message: '已返回' });
  assert.equal(save.action.type, 'toast');
});

test('入口页上的返回按钮不会自跳，退化成提示', () => {
  const doc = twoPages([button('back', '返回')]);
  autofillInteractions(doc);
  assert.equal(doc.pages[0].root.children[0].action.type, 'toast');
});

test('补齐后的文档能通过 validateDocument', () => {
  const doc = starterDocument('补齐测试');
  doc.pages[0].root.children.push(button('extra', '立即预约'));
  doc.pages[0].root.children.push(button('extra2', '了解更多'));

  const result = autofillInteractions(doc);
  assert.equal(result.filled, 2);
  assert.doesNotThrow(() => validateDocument(doc));

  const audit = auditInteractions(validateDocument(doc));
  assert.equal(audit.missing.length, 0);
  assert.equal(audit.linked, audit.total);
});

test('文案里出现页面名时跳到那一页，而不是弹提示', () => {
  const doc = twoPages([
    button('go', '查看详情'),
    button('order', '提交订单'),
  ]);

  autofillInteractions(doc);
  const [go, order] = doc.pages[0].root.children;
  assert.deepEqual(go.action, { type: 'navigate', target: 'detail', message: '已打开详情' });
  assert.equal(order.action.type, 'toast', '没有匹配到页面名就退化成提示');
});

test('返回类按钮优先于页面名匹配', () => {
  const doc = twoPages([], [button('back', '返回详情')]);
  autofillInteractions(doc);
  assert.deepEqual(doc.pages[1].root.children[0].action,
    { type: 'navigate', target: 'home', message: '已返回' });
});

test('单字页面名不参与匹配，避免误伤', () => {
  const doc = {
    name: 't', brief: '', activePage: 'home', entryPage: 'home', tokens: { background: '#FFFFFF' },
    pages: [
      { id: 'home', name: '首页', root: column('r1', [button('b', '打开列表')]) },
      { id: 'list', name: '表', root: column('r2', []) },
    ],
  };
  autofillInteractions(doc);
  assert.equal(doc.pages[0].root.children[0].action.type, 'toast');
});

test('全部已连线时不改动任何节点', () => {
  const doc = twoPages([button('b1', '去详情', { type: 'navigate', target: 'detail' })]);
  const snapshot = JSON.stringify(doc);
  const result = autofillInteractions(doc);
  assert.equal(result.filled, 0);
  assert.equal(JSON.stringify(doc), snapshot);
});
