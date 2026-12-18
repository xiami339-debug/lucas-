// 分页 AI 绑定（阶段 3）：把整份文档按页面切成小批次交给模型补充语义绑定，
// 每批只带页面目录 + 本批页面的紧凑节点清单，返回后用严格的本地校验过滤后再与本地规则清单合并。
// 这样即使文档很大也不会超出模型上下文，模型幻觉出的节点/动作也会被丢弃。

import { ALL_ACTIONS, mergeFeaturePlan } from './feature-plan.mjs';

const ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const KEY_RE = /^[a-zA-Z0-9_]{1,40}$/;

const PAGE_RULES = [
  '你是移动端原型的交互绑定助手。输入是一份 UI 文档的页面目录和其中几页的节点清单（含节点 id、类型、名称、文本、位置、当前动作）。',
  '请为这些页面补充「有意义但仅靠通用规则识别不到」的交互绑定，不要重复已有动作的节点。',
  '可用动作类型：',
  '- navigate: {type:"navigate", target:"页面目录里的 pageId", message:"已打开xx"}（仅页面入口/标签/卡片/列表项/引导按钮）',
  '- back: {type:"back", fallback:"返回目标页pageId", message:"已返回"}',
  '- toast: {type:"toast", message:"提示文案"}（提示/占位功能入口、遥控器独立按键）',
  '- toggle: {type:"toggle", key:"变量名", initial:"on|off", states:{on:{patch:{短节点id:{text:"..."或props:{...}}},message:"..."},off:{...}}}',
  '- cycle: {type:"cycle", key:"变量名", steps:[{value:"取值", patch:{短节点id:{text:"取值"}}, message:"..."}]}',
  '- adjust: {type:"adjust", key:"变量名", delta:1|-1, target:"数值文本短节点id", initial:26, prefix:"", suffix:"", min:16, max:30, message:"温度 {value}°C"}',
  '- prompt: {type:"prompt", mode:"input|confirm", title, message, initialVar?, patch:{短节点id:{text:"{text}"}}, setVars?, toast?}',
  '- patch: {type:"patch", patch:{短节点id:{props:{...}或text:"..."}}, message?:""}（选中态/分段切换等一次性补丁）',
  '- openMenu/closeMenu/filter/back 等已有规则能处理的不要重复输出。',
  '输出 JSON（不要 Markdown）：{"summary":"本批补充说明","bindings":[{"pageId":"页面id","nodeId":"完整节点id","role":"navigate|back|toast|toggle|cycle|adjust|prompt|patch|menu","label":"简短中文名","action":{...},"feedback":"点击效果说明"}],"transforms":[],"vars":{}}。',
  '要求：pageId 必须来自页面目录；nodeId 用节点清单里显示的短 id（-ds-2eba- 之后的部分，系统会还原为完整 id）；一个节点只输出一个绑定；纯装饰图标、纯文字说明不要绑定；不要输出 acceptance。',
].join('\n');

const MARK = '-ds-2eba-';
const shortId = id => {
  const s = String(id ?? '');
  const at = s.lastIndexOf(MARK);
  return at >= 0 ? s.slice(at + MARK.length) : s;
};

function clampText(value, max = 80) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

// 单页紧凑大纲：只给模型看会决定交互的信息，不带样式细节和 base64
export function pageOutline(page, { maxNodes = 220 } = {}) {
  const lines = [];
  const walk = (node, depth, ox, oy) => {
    if (!node || lines.length >= maxNodes) return;
    const p = node.props || {};
    const x = Math.round(ox + (Number(p.x) || 0));
    const y = Math.round(oy + (Number(p.y) || 0));
    const w = Math.round(Number(p.width) || 0);
    const h = Math.round(Number(p.height) || 0);
    if ((p.visible === false) && !node.action) return;
    const name = clampText(node.name, 32);
    const text = clampText(node.text, 28);
    const action = node.action ? ` action=${node.action.type}` : '';
    if (depth === 0 || action || text || /button|btn|icon|card|tab|nav|row|pill|field|menu|group|chevron|power|plus|minus|search|input/i.test(name)) {
      const indented = '  '.repeat(Math.min(depth, 6));
      lines.push(`${indented}${shortId(node.id)} ${node.type}${name ? ' ' + name : ''}${text ? ' 「' + text + '」' : ''} @${x},${y} ${w}x${h}${action}`);
    }
    for (const child of node.children || []) walk(child, depth + 1, x, y);
  };
  walk(page.root, 0, 0, 0);
  return lines.join('\n');
}

export function chunkPages(document, { maxChars = 26000, maxPages = 3 } = {}) {
  const pages = (document?.pages || []).filter(pg => pg && pg.root);
  const directory = pages.map(pg => `${pg.id} = ${clampText(pg.name, 30) || '未命名页面'}`).join('\n');
  const base = `页面目录（共 ${pages.length} 页）：\n${directory}`;
  const chunks = [];
  let current = [];
  let size = base.length;
  for (const page of pages) {
    const outline = `页面 ${page.id}「${clampText(page.name, 30)}」：\n${pageOutline(page)}`;
    const cost = outline.length + 8;
    if (current.length && (size + cost > maxChars || current.length >= maxPages)) {
      chunks.push({ pageIds: current.map(pg => pg.id), pages: current });
      current = [];
      size = base.length;
    }
    current.push(page);
    size += cost;
  }
  if (current.length) chunks.push({ pageIds: current.map(pg => pg.id), pages: current });
  return chunks.map(chunk => ({
    pageIds: chunk.pageIds,
    prompt: [
      PAGE_RULES,
      base,
      '本批需要补充绑定的页面：',
      ...chunk.pages.map(page => `页面 ${page.id}「${clampText(page.name, 30)}」：\n${pageOutline(page)}`),
    ].join('\n\n'),
  }));
}

function parseJsonLoose(text) {
  let t = String(text ?? '').trim();
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  try { return JSON.parse(t); } catch {}
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(t.slice(start, end + 1)); } catch {}
  }
  return null;
}

function parseModelJson(raw) {
  const parsed = typeof raw === 'string' ? parseJsonLoose(raw) : (raw && typeof raw === 'object' ? raw : null);
  if (!parsed || typeof parsed !== 'object') return parsed;
  // 兼容带结构化外壳 {summary, plan:"JSON 字符串"} 的模型返回
  if (parsed.bindings === undefined && parsed.transforms === undefined && parsed.plan !== undefined) {
    const inner = typeof parsed.plan === 'string' ? parseJsonLoose(parsed.plan) : parsed.plan;
    if (inner && typeof inner === 'object') {
      if (!inner.summary && parsed.summary) inner.summary = parsed.summary;
      return inner;
    }
  }
  return parsed;
}

// 校验单批模型输出：只保留本批页面里真实存在的节点与受支持的动作，返回清理后的结果与拒绝原因
export function sanitizePagePlan(raw, document, batchPageIds) {
  const parsed = parseModelJson(raw);
  const rejected = [];
  if (!parsed || typeof parsed !== 'object') return { bindings: [], transforms: [], vars: {}, rejected: ['返回内容不是合法 JSON'] };
  const pageMap = new Map();
  const nodeIdsByPage = new Map();
  for (const page of document?.pages || []) {
    if (!page || !page.root) continue;
    pageMap.set(page.id, page);
    const ids = new Set();
    const walk = n => { if (!n) return; ids.add(n.id); for (const c of n.children || []) walk(c); };
    walk(page.root);
    nodeIdsByPage.set(page.id, ids);
  }
  const nodeShortToFull = new Map();
  for (const page of document?.pages || []) {
    if (!page || !page.root) continue;
    const map = new Map();
    const walk = n => {
      if (!n) return;
      const sid = shortId(n.id);
      if (sid && !map.has(sid)) map.set(sid, n.id);
      for (const c of n.children || []) walk(c);
    };
    walk(page.root);
    nodeShortToFull.set(page.id, map);
  }
  const allowedPages = new Set((batchPageIds || []).filter(id => pageMap.has(id)));
  const bindings = [];
  const seen = new Set();
  for (const rawBinding of Array.isArray(parsed.bindings) ? parsed.bindings : []) {
    if (!rawBinding || typeof rawBinding !== 'object') continue;
    const pageId = String(rawBinding.pageId || '');
    let nodeId = String(rawBinding.nodeId || '');
    if (!allowedPages.has(pageId)) { rejected.push(`页面 ${pageId.slice(-8)} 不在本批范围`); continue; }
    if (!nodeIdsByPage.get(pageId)?.has(nodeId)) {
      // 模型可返回短 id（节点清单里显示的形式）或带 -ds-2eba- 的后半段，这里还原成完整节点 id
      const full = nodeShortToFull.get(pageId)?.get(shortId(nodeId)) || nodeShortToFull.get(pageId)?.get(nodeId);
      if (full) nodeId = full;
    }
    if (!nodeIdsByPage.get(pageId)?.has(nodeId)) { rejected.push(`节点 ${String(rawBinding.nodeId || '').slice(-10)} 不存在`); continue; }
    if (seen.has(nodeId)) { rejected.push(`节点 ${nodeId.slice(-10)} 重复绑定`); continue; }
    const action = rawBinding.action;
    if (!action || typeof action !== 'object' || !ALL_ACTIONS.includes(action.type)) { rejected.push(`动作 ${action?.type} 不受支持`); continue; }
    if (action.type === 'navigate' && !pageMap.has(String(action.target || ''))) { rejected.push('跳转目标页面不存在'); continue; }
    if (action.type === 'back' && action.fallback && !pageMap.has(String(action.fallback))) { rejected.push('返回目标页面不存在'); continue; }
    seen.add(nodeId);
    const cleanAction = structuredClone(action);
    if (cleanAction.key !== undefined) cleanAction.key = KEY_RE.test(String(cleanAction.key)) ? String(cleanAction.key) : `p_${nodeId.slice(-6).replace(/[^a-zA-Z0-9_]/g, '')}`;
    bindings.push({
      pageId, nodeId,
      role: clampText(rawBinding.role, 20) || action.type,
      label: clampText(rawBinding.label, 40) || action.type,
      action: cleanAction,
      feedback: clampText(rawBinding.feedback, 80),
    });
  }
  const transforms = [];
  for (const rawTr of Array.isArray(parsed.transforms) ? parsed.transforms : []) {
    if (!rawTr || typeof rawTr !== 'object') continue;
    const kind = String(rawTr.kind || '');
    if (!['hideNode', 'insertNode', 'bindText'].includes(kind)) { rejected.push(`转换 ${kind} 不接受`); continue; }
    const pageId = String(rawTr.pageId || '');
    if (!allowedPages.has(pageId)) { rejected.push('转换所属页面不在本批范围'); continue; }
    if (kind === 'hideNode' && !nodeIdsByPage.get(pageId)?.has(String(rawTr.nodeId || ''))) { rejected.push('隐藏节点不存在'); continue; }
    if (kind === 'insertNode' && !ID_RE.test(String(rawTr.node?.id || ''))) { rejected.push('插入节点 id 无效'); continue; }
    transforms.push(structuredClone(rawTr));
  }
  const vars = {};
  for (const [k, v] of Object.entries(parsed.vars && typeof parsed.vars === 'object' ? parsed.vars : {})) {
    if (!KEY_RE.test(k)) continue;
    const val = String(v ?? '').slice(0, 200);
    if (val) vars[k] = val;
  }
  return { bindings, transforms, vars, rejected, summary: clampText(parsed.summary, 200) };
}

// 逐批调用模型并汇总为一份 AI 清单（尚未与本地规则合并）
export async function bindPagesWithAI(document, callModel, { maxChars = 26000, maxPages = 3, onProgress } = {}) {
  if (typeof callModel !== 'function') throw new Error('缺少模型调用函数。');
  const chunks = chunkPages(document, { maxChars, maxPages });
  const bindings = [];
  const transforms = [];
  const vars = {};
  const rejected = [];
  const summaries = [];
  const seenNodes = new Set();
  let done = 0;
  for (const chunk of chunks) {
    let raw;
    try {
      raw = await callModel(chunk.prompt, { pageIds: chunk.pageIds, index: done, total: chunks.length });
    } catch (error) {
      rejected.push(`第 ${done + 1} 批调用失败：${error.message}`);
      done++;
      if (onProgress) onProgress({ done, total: chunks.length, pageIds: chunk.pageIds, error: error.message });
      continue;
    }
    const part = sanitizePagePlan(raw, document, chunk.pageIds);
    for (const b of part.bindings) {
      if (seenNodes.has(b.nodeId)) continue;
      seenNodes.add(b.nodeId);
      bindings.push(b);
    }
    for (const tr of part.transforms) {
      if (transforms.some(x => x.kind === tr.kind && x.pageId === tr.pageId && (x.nodeId || '') === (tr.nodeId || ''))) continue;
      transforms.push(tr);
    }
    for (const [k, v] of Object.entries(part.vars)) if (!(k in vars)) vars[k] = v;
    for (const reason of part.rejected) rejected.push(reason);
    if (part.summary) summaries.push(part.summary);
    done++;
    if (onProgress) onProgress({ done, total: chunks.length, pageIds: chunk.pageIds, accepted: part.bindings.length, rejected: part.rejected.length });
  }
  return {
    plan: {
      summary: `AI 分页识别：${chunks.length} 批 / ${document?.pages?.length || 0} 页，补充 ${bindings.length} 个交互绑定${summaries.length ? '。' + summaries.slice(0, 3).join('；') : ''}`,
      bindings,
      transforms,
      vars,
      controls: [],
    },
    chunks: chunks.length,
    bindings: bindings.length,
    rejected,
  };
}

// 分页 AI 结果 + 本地规则清单合并（本地优先，AI 只补缺）
export function mergePaginatedAI(document, localPlan, aiPlan) {
  return mergeFeaturePlan(aiPlan || {}, localPlan || {}, document);
}
