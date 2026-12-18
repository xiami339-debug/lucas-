// 解析层入口 + 适配器注册表
//
// 设计原则：上层（编辑器、预览、写回）只认这里导出的统一结构，
// 不关心工程是 Compose 还是 XML。新增一种工程写法 = 新增一个 adapter 文件，
// 在 ADAPTERS 里注册即可，不用改任何调用方。
//
// 适配器接口（每个导出模块需提供）：
//   id           唯一标识，如 'compose' / 'xml'
//   label        展示名
//   detect(dir)  -> { score, reason }   打分，分数高的被选中
//   listPages(dir)-> [{ id, name, file, rel, entry, adapter }]
//   parsePage(dir, page) -> 节点树（见 schema.mjs）
//   writeProp(prop, value) -> 代码片段字符串；不支持返回 null
//   capabilities { read: [], write: [] }

import * as compose from './compose-adapter.mjs';
import * as xml from './xml-adapter.mjs';
import { findNode, walk, countNodes, flatten, TYPE_LIST } from './schema.mjs';
import { applyEdit as applyEditFile, previewEdit } from './edit.mjs';
import { readText } from './fs-utils.mjs';

const ADAPTERS = new Map([
  [compose.id, compose],
  [xml.id, xml],
]);

export function listAdapters() {
  return [...ADAPTERS.values()].map((a) => ({
    id: a.id,
    label: a.label,
    capabilities: a.capabilities,
  }));
}

export function getAdapter(id) {
  const adapter = ADAPTERS.get(id);
  if (!adapter) throw new Error(`未知的适配器：${id}`);
  return adapter;
}

// 自动识别工程类型；force 可指定
export function detectAdapter(dir, force) {
  if (force) {
    return { adapter: getAdapter(force), scores: [], reason: `指定 ${force}` };
  }
  const scores = [...ADAPTERS.values()].map((a) => {
    let result = { score: 0, reason: '' };
    try {
      result = a.detect(dir) || result;
    } catch (error) {
      result = { score: 0, reason: String(error.message || error) };
    }
    return { id: a.id, label: a.label, ...result };
  });
  const best = scores.slice().sort((a, b) => b.score - a.score)[0];
  return {
    adapter: best && best.score > 0 ? getAdapter(best.id) : null,
    scores,
    reason: best ? best.reason : '没能识别出工程类型',
  };
}

export function analyzeProject(dir, options = {}) {
  const detection = detectAdapter(dir, options.adapter);
  if (!detection.adapter) {
    return {
      ok: false,
      dir,
      error: '没能识别出工程类型：既没有 @Composable 页面，也没有 res/layout 布局',
      scores: detection.scores,
    };
  }
  const pages = detection.adapter.listPages(dir);
  return {
    ok: true,
    dir,
    adapter: detection.adapter.id,
    label: detection.adapter.label,
    detectedBy: detection.reason,
    scores: detection.scores,
    pages,
    stats: {
      pages: pages.length,
      entries: pages.filter((p) => p.entry).length,
    },
  };
}

export function openPage(dir, pageId, options = {}) {
  const analysis = analyzeProject(dir, options);
  if (!analysis.ok) throw new Error(analysis.error);
  const adapter = getAdapter(analysis.adapter);
  const page = pageId
    ? analysis.pages.find((p) => p.id === pageId || p.name === pageId || p.layoutName === pageId)
    : analysis.pages[0];
  if (!page) throw new Error(`找不到页面：${pageId}`);
  const root = adapter.parsePage(dir, page);
  return { analysis, adapter: analysis.adapter, page, root, nodeCount: countNodes(root) };
}

// 读：某页全部图层（扁平，供左侧列表）
export function readLayers(dir, pageId, options = {}) {
  const { root, page } = openPage(dir, pageId, options);
  return { page, layers: flatten(root) };
}

// 写：算出一次修改对应的文件改动（不落盘）
export function setProp({ dir, pageId, nodeId, prop, value, adapter }) {
  const session = openPage(dir, pageId, { adapter });
  const node = findNode(session.root, nodeId);
  if (!node) throw new Error(`找不到节点：${nodeId}`);

  const impl = getAdapter(session.adapter);
  const span = node.spans[prop];
  if (!span) {
    throw new Error(
      `节点「${node.id}」没有 ${prop} 的可写位置（当前可写：${(impl.capabilities.write || []).join(' / ') || '无'}）`,
    );
  }
  const replacement = impl.writeProp(prop, value, span);
  if (replacement == null) throw new Error(`适配器 ${impl.id} 不支持写 ${prop}`);

  const src = readText(node.source.file);
  const edit = {
    file: node.source.file,
    start: span.start,
    end: span.end,
    replacement,
    prop,
    nodeId: node.id,
    from: src.slice(span.start, span.end),
  };
  edit.preview = previewEdit(src, edit);
  return { adapter: session.adapter, page: session.page, node, edit };
}

export function applyEdit(root, edit, options = {}) {
  return applyEditFile(root, edit, options);
}

// 一次性导出整页结构（给规格表 / 交接包用）
export function dumpPage(dir, pageId, options = {}) {
  const { root, page, analysis } = openPage(dir, pageId, options);
  const rows = [];
  walk(root, (node, depth, parent) => {
    rows.push({
      depth,
      id: node.id,
      type: node.type,
      name: node.name,
      text: node.text,
      parentId: parent ? parent.id : null,
      file: node.source.file,
      line: node.source.line,
      props: node.props,
    });
  });
  return { adapter: analysis.adapter, page, rows };
}

export { TYPE_LIST, flatten, findNode, countNodes };
