import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createHandoff } from '../lib/handoff/index.mjs';

function tempRoot() {
  return mkdtempSync(join(tmpdir(), 'vibe-handoff-'));
}

test('生成任务文件、索引与可读的 md', () => {
  const root = tempRoot();
  const handoff = createHandoff({ root });
  const task = handoff.create({
    id: 'job-1',
    kind: 'android',
    prompt: '把首页标题改大',
    schema: { type: 'object', properties: { document: { type: 'string' } } },
    meta: { canvasSize: '375x812' },
  });

  assert.equal(task.status, 'pending');
  assert.ok(existsSync(join(root, 'job-1.task.json')));
  assert.ok(existsSync(join(root, 'job-1.md')));
  const index = readFileSync(join(root, '待执行.md'), 'utf8');
  assert.match(index, /job-1/);
  assert.match(index, /把首页标题改大/);
});

test('listPending 只返回未完成的', () => {
  const root = tempRoot();
  const handoff = createHandoff({ root });
  handoff.create({ id: 'a', kind: 'plan', prompt: 'A', schema: null });
  handoff.create({ id: 'b', kind: 'code', prompt: 'B', schema: null });
  handoff.complete('a', '{"ok":true}');

  const pending = handoff.listPending();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].id, 'b');
});

test('等待结果：结果写入后 resolve', async () => {
  const root = tempRoot();
  const handoff = createHandoff({ root, intervalMs: 30 });
  handoff.create({ id: 'job-2', kind: 'wireframe', prompt: '画三套', schema: null });

  setTimeout(() => handoff.complete('job-2', '{"A":"x","B":"y","C":"z"}'), 120);
  const text = await handoff.wait('job-2', { timeout: 3000 });
  assert.equal(JSON.parse(text).A, 'x');
});

test('超时会报错，任务文件保留', async () => {
  const root = tempRoot();
  const handoff = createHandoff({ root, intervalMs: 30 });
  handoff.create({ id: 'job-3', kind: 'plan', prompt: '超时', schema: null });

  await assert.rejects(() => handoff.wait('job-3', { timeout: 200 }), /超时/);
  assert.ok(existsSync(join(root, 'job-3.task.json')));
  assert.equal(handoff.readTask('job-3').status, 'expired');
  assert.deepEqual(handoff.listPending(), []);
  assert.doesNotMatch(readFileSync(join(root, '待执行.md'), 'utf8'), /job-3/);
});

test('取消会中断等待', async () => {
  const root = tempRoot();
  const handoff = createHandoff({ root, intervalMs: 30 });
  handoff.create({ id: 'job-4', kind: 'plan', prompt: '取消', schema: null });

  const controller = new AbortController();
  setTimeout(() => controller.abort(), 80);
  await assert.rejects(() => handoff.wait('job-4', { timeout: 5000, signal: controller.signal }), /停止/);
  assert.equal(handoff.readTask('job-4').status, 'cancelled');
  assert.deepEqual(handoff.listPending(), []);
  assert.doesNotMatch(readFileSync(join(root, '待执行.md'), 'utf8'), /job-4/);
  assert.throws(() => handoff.complete('job-4', '{"ok":true}'), /已停止或超时/);
});

test('读取 WorkBuddy 直接写入的结果后移出待执行列表', async () => {
  const handoff = createHandoff({ root: tempRoot() });
  handoff.create({ id: 'external', kind: 'plan', prompt: '生成方案' });
  writeFileSync(handoff.resultPath('external'), '{"text":"{}"}');
  assert.equal(await handoff.wait('external'), '{}');
  assert.equal(handoff.readTask('external').status, 'done');
  assert.deepEqual(handoff.listPending(), []);
});

test('空结果被拒绝', () => {
  const root = tempRoot();
  const handoff = createHandoff({ root });
  handoff.create({ id: 'job-5', kind: 'plan', prompt: 'x', schema: null });
  assert.throws(() => handoff.complete('job-5', '   '), /为空/);
});

test('暂停交接时冻结时限并推迟接收结果，继续后可读取', async () => {
  const handoff = createHandoff({ root: tempRoot(), intervalMs: 5 });
  handoff.create({ id: 'paused', kind: 'android', prompt: '还原页面', timeout: 80 });
  let control, received = false;
  const result = handoff.wait('paused', { timeout: 80, onControl: value => { control = value; } })
    .then(value => { received = true; return value; });
  control.pause();
  await delay(105);
  assert.equal(handoff.listPending().length, 1);
  handoff.complete('paused', '{"ok":true}');
  await delay(15);
  assert.equal(received, false);
  control.resume();
  assert.equal(await result, '{"ok":true}');
});
