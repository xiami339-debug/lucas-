#!/usr/bin/env node
// 解析层命令行：不依赖工作台的界面，单独跑就能验证"能不能读懂一个工程"
//
//   node tools/vibe-parse.mjs <工程目录>                  # 识别 + 列出页面
//   node tools/vibe-parse.mjs <工程目录> --tree --page 首页  # 打印节点树
//   node tools/vibe-parse.mjs <工程目录> --json > out.json  # 结构化输出
//   node tools/vibe-parse.mjs <工程目录> --set title fontSize 28        # 只预览改什么
//   node tools/vibe-parse.mjs <工程目录> --set title fontSize 28 --write # 真正写回（自动备份）
//   --adapter compose|xml 强制指定适配器

import path from 'node:path';
import { analyzeProject, openPage, dumpPage, setProp, applyEdit, listAdapters } from '../lib/parser/index.mjs';

const args = process.argv.slice(2);
const flags = new Map();
const positional = [];
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--set') {
    flags.set('set', [args[i + 1], args[i + 2], args[i + 3]]);
    i += 3;
  } else if (arg === '--page' || arg === '--adapter' || arg === '--out') {
    flags.set(arg.slice(2), args[i + 1]);
    i += 1;
  } else if (arg.startsWith('--')) {
    flags.set(arg.slice(2), true);
  } else {
    positional.push(arg);
  }
}

const dir = path.resolve(positional[0] || '.');
const adapter = flags.get('adapter');
const pageId = flags.get('page');

function printPages(report) {
  console.log(`工程：${report.dir}`);
  console.log(`识别：${report.label}（${report.detectedBy}）`);
  console.log(`页面：${report.stats.pages} 个（入口 ${report.stats.entries} 个）`);
  for (const page of report.pages) {
    console.log(`  ${page.entry ? '★' : ' '} ${page.name}  ${page.rel || page.id}`);
  }
}

function printTree(root, depth = 0) {
  const pad = '  '.repeat(depth);
  const text = root.text ? ` «${root.text}»` : '';
  const props = Object.entries(root.props || {})
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => `${k}=${v}`)
    .join(' ');
  console.log(`${pad}[${root.type}] ${root.id}${text}${props ? `  ${props}` : ''}  @${root.source.line}`);
  for (const child of root.children || []) printTree(child, depth + 1);
}

try {
  if (flags.get('adapters')) {
    for (const item of listAdapters()) {
      console.log(`${item.id}\t${item.label}\t可写：${(item.capabilities.write || []).join(', ')}`);
    }
    process.exit(0);
  }

  const analysis = analyzeProject(dir, { adapter });
  if (!analysis.ok) {
    console.error(`✗ ${analysis.error}`);
    for (const score of analysis.scores || []) console.error(`  - ${score.id}: ${score.score} (${score.reason})`);
    process.exit(2);
  }

  if (!pageId && !flags.get('set')) {
    if (flags.get('json')) {
      console.log(JSON.stringify(analysis, null, 2));
    } else {
      printPages(analysis);
      console.log('\n加 --tree --page <页面> 看页面结构；加 --json 看完整数据。');
    }
    process.exit(0);
  }

  if (flags.get('set')) {
    const [nodeId, prop, value] = flags.get('set');
    const result = setProp({ dir, pageId, nodeId, prop, value, adapter });
    console.log(`页面：${result.page.name}`);
    console.log(`节点：${result.node.id}（${result.node.type}）`);
    console.log(`文件：${result.edit.file}`);
    console.log(`修改：${prop}  ${result.edit.from}  ->  ${result.edit.replacement}`);
    if (flags.get('write')) {
      const applied = applyEdit(dir, result.edit);
      console.log(applied.changed ? `✓ 已写回（备份：${applied.backup}）` : `· ${applied.reason}`);
    } else {
      console.log('（预览模式，加 --write 才会真正写入；写入前会自动备份）');
    }
    process.exit(0);
  }

  const dump = dumpPage(dir, pageId, { adapter });
  if (flags.get('json')) {
    console.log(JSON.stringify(dump, null, 2));
  } else {
    const session = openPage(dir, pageId, { adapter });
    console.log(`页面：${dump.page.name}   适配器：${dump.adapter}   节点：${session.nodeCount}`);
    printTree(session.root);
    if (flags.get('out')) {
      console.log(`\n（--out 仅配合 --json 使用）`);
    }
  }
} catch (error) {
  console.error(`✗ ${error.message}`);
  process.exit(1);
}
