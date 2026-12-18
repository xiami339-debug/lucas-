#!/usr/bin/env node
// 交接任务的命令行工具
//
//   node tools/vibe-handoff.mjs list                    看还有哪些任务没做
//   node tools/vibe-handoff.mjs show <id>               打印任务全文（prompt + 期望结构）
//   node tools/vibe-handoff.mjs done <id> <结果文件>     把结果写回去（文件内容应是 JSON）
//   node tools/vibe-handoff.mjs clean                   清掉已完成的任务文件

import { readFileSync, existsSync, readdirSync, unlinkSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHandoff } from '../lib/handoff/index.mjs';

const base = dirname(fileURLToPath(import.meta.url)).replace(/\/tools$/, '');
const root = process.env.VIBE_HANDOFF_DIR || join(base, '.workspace', 'handoff');
const handoff = createHandoff({ root });
const [command, id, file] = process.argv.slice(2);

if (command === 'list' || !command) {
  const pending = handoff.listPending();
  if (!pending.length) {
    console.log('没有等待执行的任务。');
    process.exit(0);
  }
  console.log('等待执行 ' + pending.length + ' 个任务：\n');
  for (const task of pending) {
    console.log('  ' + task.id + '  [' + task.kind + ']  ' + new Date(task.createdAt).toLocaleString('zh-CN'));
    console.log('    ' + String(task.prompt).replace(/\s+/g, ' ').slice(0, 100) + '…\n');
  }
  console.log('查看全文：node tools/vibe-handoff.mjs show <id>');
  process.exit(0);
}

if (command === 'show') {
  if (!id) throw new Error('要指定任务 id');
  const task = handoff.readTask(id);
  if (!task) throw new Error('没有这个任务：' + id);
  console.log('任务：' + task.id + '  [' + task.kind + ']  ' + task.status);
  console.log('创建：' + new Date(task.createdAt).toLocaleString('zh-CN'));
  console.log('\n===== 期望结构 =====\n');
  console.log(JSON.stringify(task.schema || {}, null, 2));
  console.log('\n===== 提示词 =====\n');
  console.log(task.prompt);
  process.exit(0);
}

if (command === 'done') {
  if (!id || !file) throw new Error('用法：done <id> <结果文件>');
  const text = readFileSync(resolve(file), 'utf8');
  JSON.parse(text); // 先确认是合法 JSON
  const task = handoff.complete(id, text);
  console.log('已写回结果：' + task.id + '，工作台会自动继续。');
  process.exit(0);
}

if (command === 'clean') {
  const pending = new Set(handoff.listPending().map((t) => t.id));
  let removed = 0;
  for (const name of readdirSync(root)) {
    if (name === '待执行.md') continue;
    const id = name.replace(/\.(task|result)\.json$/, '').replace(/\.md$/, '');
    if (!pending.has(id)) {
      try {
        unlinkSync(join(root, name));
        removed += 1;
      } catch {}
    }
  }
  handoff.writeIndex();
  console.log('已清理 ' + removed + ' 个文件。');
  process.exit(0);
}

console.log('用法：list | show <id> | done <id> <文件> | clean');
