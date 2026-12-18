// 「AI 补齐功能」核心：把 AI/规则产出的功能清单应用到页面文档，并提供验收审计。
// 与 android-native.mjs 的文档模型保持一致：节点是页面树，文档带 appState（运行期数据初值）和 features（清单与验收结果）。

import { INTERACTION_ACTIONS, inferInteractionPlan, describeInteractionStats } from './interaction-rules.mjs';
import { replayRequired } from './interaction-replay.mjs';

export const FEATURE_ACTIONS = [
  'navigate', 'toast', 'count',
  'addItemDialog', 'appendItem', 'removeItem', 'clearInput', 'saveData', 'spinWheel',
];
// 通用运行时动作：FeatureRuntime.perform 支持的状态补丁/开关/循环/步进/弹窗/菜单/筛选/返回。
export const RUNTIME_ACTIONS = INTERACTION_ACTIONS;
export const ALL_ACTIONS = [...FEATURE_ACTIONS, ...RUNTIME_ACTIONS];

export const FEATURE_ROLES = {
  input: '原生输入框',
  list: '原生列表',
  wheel: '转盘组件',
  add: '新增入口（弹窗输入）',
  delete: '删除该项',
  spin: '开始抽取',
  result: '结果展示',
  save: '保存并返回',
  back: '返回',
  navigate: '页面跳转',
  toggle: '开关',
  cycle: '循环切换',
  adjust: '数值步进',
  prompt: '弹窗输入/确认',
  menu: '更多菜单',
  filter: '搜索筛选',
  toast: '按键提示',
  decorative: '装饰元素（不绑定动作）',
};

const ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const KEY_RE = /^[a-zA-Z0-9_]{1,40}$/;
const HEX_RE = /^#[a-fA-F0-9]{6}$/;
const DATA_KEY = key => `data-${String(key)}`;
const uuid = () => {
  // 生成符合节点编号规则的稳定短 id（不依赖 crypto.randomUUID 的格式限制）
  const rand = Math.random().toString(36).slice(2, 10);
  return `${Date.now().toString(36)}-${rand}`;
};

export function staleToastAction(action) {
  if (!action || action.type !== 'toast') return false;
  const message = String(action.message || '');
  return /已点击$/.test(message) || /^点击了?/.test(message) || !message.trim();
}

// 阶段 4：除旧的「已点击 / 点击了…」占位提示外，再识别明显的测试/占位文案与原地跳转。
const PLACEHOLDER_TOAST_RE = /^(?:已?点击(?:了?(?:按钮)?)?|按钮|占位|测试|待实现|todo|test|click(?:ed)?|button)$/i;
export function placeholderMessage(action) {
  if (!action || action.type !== 'toast') return false;
  if (staleToastAction(action)) return true;
  return PLACEHOLDER_TOAST_RE.test(String(action.message || '').trim());
}

// 「操作成功 / 已发送 / 即将上线」这类提示只证明界面能弹字，不能证明业务真的发生。
const FAKE_BUSINESS_TOAST_RE = /(?:操作|提交|支付|收藏|关注|点赞|购买|下单|保存|登录|注册|发送|联网|同步|上传|下载|删除|修改|解锁|开通|预约|发布|评论|分享|绑定|退出)(?:已)?成功|成功(?:提交|支付|保存|发送|收藏|关注|下单|购买|上传|发布)|^已发送[:：]|^已(?:提交|支付|收藏|关注|下单|购买|保存|删除|修改|解锁|开通|预约|发布|评论|分享|上传|下载|绑定|退出)|即将上线|敬请期待|稍后推出|正在开发中/;
export function isFakeBusinessToast(action) {
  if (!action || action.type !== 'toast') return false;
  const message = String(action.message || '').trim();
  return Boolean(message) && FAKE_BUSINESS_TOAST_RE.test(message);
}
// 任何把 toast 当作业务成功反馈的动作都视为伪造；调用方据此阻塞，而不是绑定动作。
export function isFakeBusinessAction(action) {
  return placeholderMessage(action) || isFakeBusinessToast(action);
}
// 状态分级：外观已还原（节点存在）→ 动作已绑定（真实动作）→ 业务已实现（审计结构通过）→ 验证通过（当前版本运行验收通过）。
export function actionTier(action) {
  if (!action || typeof action !== 'object' || typeof action.type !== 'string') return 'appearance';
  if (isFakeBusinessToast(action) || staleToastAction(action)) return 'appearance';
  if (action.type === 'toast') return 'appearance';
  return 'action-bound';
}

// 列出「点了也不产生真实效果」的占位交互：占位提示、跳回当前页的原地跳转、指向不存在页面的跳转。
// 旧「已点击」占位提示另有 no-stub-toasts 检查，这里只补充其它类型，避免同一问题重复刷屏。
export function findPlaceholderInteractions(document) {
  const out = [];
  const pageIds = new Set((document?.pages || []).map(pg => pg.id));
  walkPages(document, (node, page) => {
    const action = node.action;
    if (!action || typeof action !== 'object' || typeof action.type !== 'string') return;
    const label = node.name || node.id;
    const base = { pageId: page?.id || '', page: page?.name || '', nodeId: node.id, label };
    if (action.type === 'toast' && placeholderMessage(action) && !staleToastAction(action)) {
      out.push({ ...base, reason: `占位提示「${String(action.message || '').slice(0, 30)}」` });
    } else if (action.type === 'navigate' && page && action.target === page.id) {
      out.push({ ...base, reason: '跳转指向当前页，点击不会产生任何变化' });
    } else if (action.type === 'navigate' && action.target && !pageIds.has(action.target)) {
      out.push({ ...base, reason: `跳转目标页不存在 ${String(action.target).slice(0, 40)}` });
    }
  });
  return out;
}

function walkNodes(root, visit, parent = null, page = null) {
  if (!root || typeof root !== 'object') return;
  visit(root, parent, page);
  if (Array.isArray(root.children)) root.children.forEach(child => walkNodes(child, visit, root, page));
}

function walkPages(document, visitNode, visitPage) {
  for (const page of document?.pages || []) {
    if (visitPage) visitPage(page);
    walkNodes(page.root, node => visitNode(node, page), null, page);
  }
}

export function normalizeAppState(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const clean = { lists: {}, values: {}, result: '' };
  const lists = raw.lists && typeof raw.lists === 'object' ? raw.lists : {};
  let count = 0;
  for (const [key, value] of Object.entries(lists)) {
    if (!KEY_RE.test(key) || count++ >= 24 || !Array.isArray(value)) continue;
    const items = [];
    for (const item of value.slice(0, 100)) {
      let text = '', weight = 1;
      if (typeof item === 'string') text = item;
      else if (item && typeof item === 'object') {
        text = String(item.text ?? item.name ?? '');
        const w = Number(item.weight);
        if (Number.isFinite(w)) weight = Math.max(1, Math.min(99, Math.round(w)));
      }
      text = String(text).trim().slice(0, 100);
      if (!text) continue;
      items.push({ text, weight });
    }
    clean.lists[key] = items;
  }
  const values = raw.values && typeof raw.values === 'object' ? raw.values : {};
  count = 0;
  for (const [key, value] of Object.entries(values)) {
    if (!KEY_RE.test(key) || count++ >= 24) continue;
    clean.values[key] = String(value ?? '').slice(0, 200);
  }
  if (typeof raw.result === 'string') clean.result = raw.result.slice(0, 200);
  return clean;
}

// 规划里的关键控件：允许绑定动作的节点 id 集合。
export function keyControlIds(document) {
  const ids = new Set();
  const plan = document?.features?.plan;
  if (Array.isArray(plan?.keyControls) && plan.keyControls.length) {
    plan.keyControls.forEach(id => { if (typeof id === 'string') ids.add(id); });
    return ids;
  }
  if (Array.isArray(plan?.controls)) plan.controls.forEach(c => {
    if (c && typeof c.nodeId === 'string' && !['decorative', 'result'].includes(c.role)) ids.add(c.nodeId);
  });
  return ids;
}

export function sanitizeFeatures(input) {
  if (!input || typeof input !== 'object') return undefined;
  let clone;
  try { clone = JSON.parse(JSON.stringify(input)); } catch { return undefined; }
  if (JSON.stringify(clone).length > 1.5 * 1024 * 1024) throw new Error('功能清单数据过大。');
  const out = {};
  if (typeof clone.applied === 'boolean') out.applied = clone.applied;
  if (typeof clone.summary === 'string') out.summary = clone.summary.slice(0, 4000);
  if (clone.source === 'ai' || clone.source === 'rules') out.source = clone.source;
  if (clone.rules && typeof clone.rules === 'object' && !Array.isArray(clone.rules)) {
    out.rules = {
      probability: clone.rules.probability === 'weighted' ? 'weighted' : 'equal',
      remember: clone.rules.remember !== false,
    };
  }
  if (Array.isArray(clone.answers) || (clone.answers && typeof clone.answers === 'object')) {
    out.answers = {};
    for (const [k, v] of Object.entries(clone.answers && typeof clone.answers === 'object' ? clone.answers : {})) {
      if (KEY_RE.test(k)) out.answers[k] = typeof v === 'string' || typeof v === 'boolean' || typeof v === 'number' ? v : String(v).slice(0, 100);
    }
  }
  if (clone.plan && typeof clone.plan === 'object') out.plan = clone.plan;
  if (clone.acceptance && typeof clone.acceptance === 'object') out.acceptance = clone.acceptance;
  if (clone.quality && typeof clone.quality === 'object' && clone.quality.replay && typeof clone.quality.replay === 'object') {
    const r = clone.quality.replay;
    out.quality = {
      replay: {
        passed: r.passed === true,
        summary: String(r.summary || '').slice(0, 2000),
        total: Math.max(0, Number(r.total) || 0),
        passedCount: Math.max(0, Number(r.passedCount) || 0),
        skippedCount: Math.max(0, Number(r.skippedCount) || 0),
        revision: Number(r.revision) || 0,
        at: Number(r.at) || 0,
        steps: Array.isArray(r.steps) ? r.steps.filter(s => s && typeof s === 'object').slice(0, 120).map(s => ({
          page: String(s?.page || '').slice(0, 60), label: String(s?.label || '').slice(0, 80),
          action: String(s?.action || '').slice(0, 20), key: String(s?.key || '').slice(0, 40),
          ok: s?.ok === true, skipped: s?.skipped === true,
          tap: Array.isArray(s?.tap) ? s.tap.slice(0, 2).map(Number) : undefined,
          attempts: Number(s?.attempts) || 0, repaired: s?.repaired === true,
          error: s?.error ? String(s.error).slice(0, 240) : undefined,
        })) : [],
      },
    };
  }
  if (Array.isArray(clone.appliedLog)) out.appliedLog = clone.appliedLog.slice(0, 200).map(String);
  return out;
}

// ---------- 通用控件 / 页面跳转识别辅助（不依赖具体项目，任何项目都适用） ----------
const navTextKey = value => String(value ?? '')
  .replace(/[\s\u00a0]+/g, '')
  .replace(/[·•\-—_，,。.！!？?：:；;'"“”‘’()（）【】\[\]<>《》|/\\]/g, '')
  .trim();
const pageNameKey = name => navTextKey(String(name ?? '')
  .replace(/^\s*\d+\s*[_\-.、\s]\s*/, '')
  .replace(/\d+\s*[×xX*]\s*\d+/g, '')
  .replace(/切图净化版|切图版|净化版|高保真版?|设计稿|最终版?|定稿/g, ''));
const labelBigrams = s => {
  const out = [];
  for (let i = 0; i + 1 < s.length; i++) out.push(s.slice(i, i + 2));
  return out;
};
const commonPrefixLength = (a, b) => {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
};
// 同名画板（重复导入/多版本）只保留最先出现的那一张，作为跳转目标的规范页。
function canonicalPagesOf(pages) {
  const seen = new Set();
  const out = [];
  for (const pg of pages || []) {
    const key = String(pg?.name || '').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(pg);
  }
  return out;
}
// 把一段界面文案（底部导航/顶部标签/卡片标题/按钮）按页面名称语义匹配到目标页；匹配不到或有歧义返回 null。
function matchNavPage(label, canonicalPages, currentPageId) {
  const raw = navTextKey(label);
  if (raw.length < 2 || raw.length > 12 || /^[\d.,:%]+$/.test(raw)) return null;
  const variants = [raw];
  // 「抛猫猫硬币」这类叠字昵称：去掉叠字后再匹配（→「抛硬币」）。
  const collapsed = raw.replace(/(.)\1+/g, '');
  if (collapsed && collapsed !== raw && collapsed.length >= 2) variants.unshift(collapsed);
  // 「立即开通 / 去抛硬币 / 选择管理」这类带前缀的入口文案，去掉前缀再匹配一次。
  const stripped = raw.replace(/^(立即|马上|去|点击|查看|进入|前往|打开|选择)/, '');
  if (stripped && stripped !== raw && stripped.length >= 2) variants.unshift(stripped);
  let result = null;
  let resultScore = 0;
  for (const t of variants) {
    const scored = [];
    for (const pg of canonicalPages) {
      const key = pageNameKey(pg.name);
      if (!key) continue;
      let score = 0;
      if (key === t) score = 1.5;
      else if (key.startsWith(t)) score = 1.3;
      else if (t.length >= 2 && key.includes(t)) score = 1.0;
      else if (t.length >= 3 && t.length <= 8 && t.includes(key) && key.length >= 3) score = 0.95;
      else if (t.length >= 3 && t.length <= 8) {
        const chars = [...t];
        const covered = chars.filter(ch => key.includes(ch)).length / chars.length;
        const grams = labelBigrams(t);
        const gramRatio = grams.length ? grams.filter(g => key.includes(g)).length / grams.length : 0;
        if (covered >= 0.9 && gramRatio >= 0.5) score = 0.75;
      }
      if (score > 0) scored.push({ pg, key, score });
    }
    if (!scored.length) continue;
    const best = Math.max(...scored.map(item => item.score));
    const topItems = scored.filter(item => item.score === best);
    const distinctKeys = [...new Set(topItems.map(item => pageNameKey(item.pg.name)))];
    let chosen = null;
    if (distinctKeys.length === 1) {
      chosen = topItems[0].pg;
    } else if (t.length >= 3 && topItems.every(item => commonPrefixLength(topItems[0].key, item.key) >= 3)) {
      // 同一功能的系列状态页（如「随机数生成器_空状态 / _结果」）名称共享≥3字前缀：取页面顺序最靠前的一张。
      const order = new Map(canonicalPages.map((pg, i) => [pg.id, i]));
      chosen = [...topItems].sort((a, b) => (order.get(a.pg.id) ?? 0) - (order.get(b.pg.id) ?? 0))[0].pg;
    }
    if (chosen && chosen.id === currentPageId) chosen = null; // 已在目标页（当前标签不绑定）
    if (best > resultScore) {
      result = chosen;
      resultScore = best;
    }
  }
  return resultScore >= 0.65 ? result : null;
}

// 给 AI 的输入：PRD + 页面目录 + 页面结构与可行动/可跳转控件摘要（图由调用方按需附加）。
// 页面很多时只挑出可能是控件/入口/数据容器的图层并压缩成短数组，避免提示词过大导致模型超时。
export function buildFeaturePrompt(document) {
  const controlName = /button|btn|input|start|add|delete|trash|save|edit|back|wheel|rotate|plus|minus|recycle|checkbox|switch|toggle|tab|nav|menu|icon|card|bar|按钮|输入|转盘|轮盘|新增|添加|删除|保存|编辑|返回|开始|新建|垃圾桶|加号|选择|入口|卡片|标签|导航|弹窗|关闭|搜索/i;
  const containerName = /输入框|搜索框|选项|列表|转盘|轮盘|ROTATE|Group|卡片|card|bar|tab|nav|入口/i;
  const controlText = /^(开始|开始转动|开始生成|生成|生成随机数|抽取|随机|新建|新增|添加|编辑|保存|完成|返回|取消|确定|\+|-|×|✕|删除|清空|重置|重置全部卡片|登录|退出|退出登录|分享|设置|管理|首页|主页|更多|更多玩法|我的|个人中心|主题|切换主题|开通会员|立即开通|去抛硬币|抛硬币|抛猫猫硬币|摇骰子|比点数|重试|刷新|关于我们|联系客服|隐私中心|用户协议|清理缓存|历史记录|选择管理|关闭|继续|跳过|下一步|上一步)$/;
  const shortLabel = text => {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t || t.length > 12) return false;
    if (/^[\d.,:%+\-×xX/]+$/.test(t)) return false;
    if (/[。！？!?，,；;：:]/.test(t)) return false;
    return true;
  };
  const pages = document?.pages || [];
  const canonicalPages = canonicalPagesOf(pages);
  const directory = pages.map(pg => ({ id: pg.id, name: String(pg.name || '').slice(0, 40) }));
  const relevant = [];
  const others = [];
  const seenNames = new Set();
  for (const page of pages) {
    const pageName = String(page.name || '').slice(0, 40);
    if (seenNames.has(pageName)) continue;
    seenNames.add(pageName);
    const pageHeight = Number(page.root?.props?.height) || 852;
    const all = [];
    const parents = new Map();
    const abs = new Map();
    let order = 0;
    const walk = (node, parent, ox, oy) => {
      if (!node || typeof node !== 'object') return;
      const p = node.props || {};
      const ax = ox + (Number(p.x) || 0);
      const ay = oy + (Number(p.y) || 0);
      all.push(node); parents.set(node, parent); abs.set(node, { x: ax, y: ay });
      (node.children || []).forEach(c => walk(c, node, ax, ay));
    };
    walk(page.root, null, 0, 0);
    const textLeafCount = node => {
      let count = 0;
      const visit = cur => {
        if (!cur) return;
        if (cur.type === 'Text' && String(cur.text || '').trim()) count++;
        (cur.children || []).forEach(visit);
      };
      visit(node);
      return count;
    };
    const boxFits = (node, maxW, maxH) => {
      const p = node.props || {};
      const w = Number(p.width), h = Number(p.height);
      if (!Number.isFinite(w) || w <= 0 || w > maxW) return false;
      return !Number.isFinite(h) || h <= maxH;
    };
    const ranks = new Map();
    const offer = (node, prio, label) => {
      if (!node || !node.id) return;
      const prev = ranks.get(node.id);
      if (prev && prev.prio <= prio) return;
      ranks.set(node.id, { prio, order: order++, node, label });
    };
    // 同一文案在页内出现多次的（如主题卡片里多个「编辑」），不当作页面跳转入口猜测，避免误判。
    const textCounts = new Map();
    for (const node of all) {
      if (!node || node.type !== 'Text') continue;
      const key = navTextKey(node.text);
      if (key) textCounts.set(key, (textCounts.get(key) || 0) + 1);
    }
    for (const node of all) {
      if (!node || typeof node !== 'object') continue;
      const p = node.props || {};
      const name = String(node.name || '');
      const text = String(node.text || '').replace(/\s+/g, ' ').trim();
      if (node.action || ['Button', 'Input', 'List', 'Wheel'].includes(node.type)) offer(node, 1);
      const navTarget = node.type === 'Text' && text && (textCounts.get(navTextKey(text)) || 0) === 1
        ? matchNavPage(text, canonicalPages, page.id) : null;
      if (navTarget) offer(node, 2, text);
      if (controlText.test(text) || /backbutton|back_button|icon_back|nav_?back/i.test(name)) offer(node, 2);
      if (controlName.test(name) || containerName.test(name)) offer(node, 3);
      if ((node.type === 'Text' || node.type === 'Button') && shortLabel(text) && p.visible !== false) {
        const pos = abs.get(node) || { x: 0, y: 0 };
        const nearEdge = pos.y <= 150 || pos.y >= pageHeight - 160;
        if (nearEdge) {
          let target = node;
          let parent = parents.get(node);
          while (parent && parent !== page.root && textLeafCount(parent) <= 1 && boxFits(parent, 393, 140)) {
            target = parent;
            parent = parents.get(parent);
          }
          if (target !== node) offer(target, 4, text);
          offer(node, 4);
        }
      }
    }
    const ordered = [...ranks.values()].sort((a, b) => a.prio - b.prio || a.order - b.order).slice(0, 45);
    const tupleOf = ({ node, label }) => {
      const p = node.props || {};
      const rawText = label !== undefined ? label : String(node.text || '').replace(/\s+/g, ' ').trim();
      const rect = [p.x, p.y, p.width, p.height].map(v => v === undefined || v === null ? null : Math.round(Number(v)));
      return [node.id, node.type, String(node.name || '').slice(0, 32), rawText.slice(0, 28), ...rect, node.action?.type || ''];
    };
    const ranked = [...ranks.values()].sort((a, b) => a.prio - b.prio || a.order - b.order);
    const nodes = ranked.slice(0, 36).map(tupleOf);
    if (nodes.length) {
      const compactSource = ranked.filter(item => item.prio <= 2).slice(0, 10);
      const compact = (compactSource.length ? compactSource : ranked.slice(0, 5)).map(tupleOf);
      const keyCount = ranked.filter(item => item.prio <= 2).length;
      relevant.push({ id: page.id, name: pageName, total: all.length, nodes, compact, keyCount });
    } else {
      others.push({ id: page.id, name: pageName });
    }
  }
  // 两档预算：每页先放关键节点（compact），再用剩余预算按控件数量优先展开完整节点列表，
  // 保证所有页面的导航入口/控件都能进入提示词，不会因为页面靠后被整页丢弃。
  let budget = 26000;
  const entries = relevant.map(pg => ({ pg, full: pg.nodes, compact: pg.compact, keyCount: pg.keyCount }));
  for (const e of entries) budget -= JSON.stringify(e.compact).length;
  const chosen = new Map(entries.map(e => [e, e.compact]));
  const byPriority = [...entries].sort((a, b) => b.keyCount - a.keyCount);
  for (const e of byPriority) {
    const extra = JSON.stringify(e.full).length - JSON.stringify(e.compact).length;
    if (extra <= 0) { chosen.set(e, e.full); continue; }
    if (extra <= budget) { budget -= extra; chosen.set(e, e.full); }
  }
  const listed = entries.map(e => ({ id: e.pg.id, name: e.pg.name, total: e.pg.total, nodes: chosen.get(e) }));
  return [
    '你是 Android 原生 App 的功能补齐分析器。工作台已经把设计稿页面还原成可编辑原生节点树，但多数只是外观。',
    '请基于产品需求、页面目录、页面结构与图层语义，自动识别所有控件、点击后的动作、改哪份数据、成功后显示什么，以及所有页面之间的跳转。',
    '要求：',
    '1. 输出必须是一个 JSON 对象，字段：summary、confidence、rules、state、transforms、bindings、keyControls、acceptance、controls（按当前项目实际需要填写）。',
    '2. 页面跳转是重点：页面上每个可点的跳转入口都要写进 bindings（底部导航、顶部标签/分段切换、卡片入口、列表项、管理/设置/主题/会员/个人中心/历史等入口、返回/关闭按钮），action={type:"navigate",target:目标页面的 pageId}。',
    '   目标页从「页面目录」和页面名称语义匹配，只能使用目录里真实存在的 pageId；同名重复画板一律使用目录里最先出现的那个 id；当前页正在显示的标签不要绑定。',
    '   找不到对应目标页的可点入口用 {type:"toast",message:"…"}，不要硬绑到无关页面；纯装饰图标不绑定动作（role=decorative），也不要放进 keyControls。',
    '3. 同一页面允许有多个 navigate 绑定（如底部导航每一项各自绑定到对应节点）；一个节点只绑定一个动作。',
    '4. 输入框/列表/转盘这类组件用 transforms 声明（kind=input/list/wheel/bindText），不要要求重写整页；业务动作放进 bindings：{pageId,nodeId,role,label,action,feedback}，可用动作：navigate、addItemDialog、appendItem、removeItem、clearInput、saveData、spinWheel、toast、count。',
    '5. 从画面看不出来的规则（如抽取概率、是否记住数据）才写进 rules；项目没有这类规则就不要输出 rules。',
    '6. 已有绑定不要覆盖；不确定的规则集中放到 rules，由用户确认。',
    '7. 只有当项目有完整业务流程时 acceptance.flow 才写验收步骤；没有就省略。',
    '节点数组格式：[节点id, 类型, 图层名, 文字, x, y, 宽, 高, 已有动作类型]。坐标为设计稿手机画布上的设计坐标；节点文字为空时取它内部的主文案。',
    '项目需求：' + String(document?.brief || document?.name || '（未填写）').slice(0, 1200),
    '页面目录（全部页面，跳转 target 只能取这里的 pageId）：' + JSON.stringify(directory),
    '重点页面（含可行动/导航/数据控件）：' + JSON.stringify(listed),
    others.length ? '其它页面（仅名称）：' + JSON.stringify(others) : '',
  ].filter(Boolean).join('\n');
}

// 本地规则分析：不依赖网络/模型，作为 AI 不可用时的兜底，也能为常见模式给出高置信度清单。
// 本地规则的通用页面跳转识别：任何项目都能按页面名称语义连上底部导航/标签/卡片/返回入口。
function inferNavigationBindings(pages, addBinding, isTaken, bindings) {
  const canonical = canonicalPagesOf(pages);
  const pageById = new Map(pages.map(pg => [pg.id, pg]));
  const canonicalOrder = canonical.map(pg => pg.id);
  let count = 0;
  const backCandidates = [];
  for (const page of canonical) {
    const all = [];
    const parents = new Map();
    const walk = (node, parent) => {
      if (!node || typeof node !== 'object') return;
      all.push(node); parents.set(node, parent);
      (node.children || []).forEach(c => walk(c, node));
    };
    walk(page.root, null);
    const textCounts = new Map();
    for (const node of all) {
      if (node.type !== 'Text') continue;
      const key = navTextKey(node.text);
      if (key) textCounts.set(key, (textCounts.get(key) || 0) + 1);
    }
    const textLeafCount = node => {
      let c = 0;
      const visit = cur => {
        if (!cur) return;
        if (cur.type === 'Text' && String(cur.text || '').trim()) c++;
        (cur.children || []).forEach(visit);
      };
      visit(node);
      return c;
    };
    const fitsBox = (node, maxW, maxH) => {
      const p = node.props || {};
      const w = Number(p.width), h = Number(p.height);
      if (!Number.isFinite(w) || w <= 0 || w > maxW) return false;
      return !Number.isFinite(h) || h <= maxH;
    };
    const clickTargetFor = node => {
      let target = node;
      let parent = parents.get(node);
      while (parent && parent !== page.root && textLeafCount(parent) <= 1 && fitsBox(parent, 393, 140)) {
        target = parent;
        parent = parents.get(parent);
      }
      return target;
    };
    for (const node of all) {
      if (!node || node.props?.visible === false) continue;
      const name = String(node.name || '');
      const isBackName = /backbutton|back_button|icon_back|nav_?back|btn_?back|^inst_back|(^|[_\-\s])back($|[_\-\s])|返回/i.test(name)
        && !/background|feedback|反馈|coin/i.test(name);
      const text = node.type === 'Text' ? String(node.text || '').replace(/\s+/g, ' ').trim() : '';
      if (isBackName || (text && /^(返回|返回上一页|上一步)$/.test(navTextKey(text)))) {
        const clickTarget = clickTargetFor(node);
        // 旧清单里返回按钮绑定的是固定页面跳转，重新识别时允许升级为返回栈动作。
        if (!isTaken(clickTarget) || clickTarget.action?.type === 'navigate') backCandidates.push({ page, node: clickTarget, label: text || '返回' });
        continue;
      }
      if (node.type !== 'Text' || !text) continue;
      const key = navTextKey(text);
      // 短通用词在页内出现多次（如主题卡片里多个「编辑」）时不当跳转入口，避免误判；长文案（如「生成随机数」标题+按钮）重复也允许。
      if (!key || ((textCounts.get(key) || 0) > 1 && key.length <= 3)) continue;
      const target = matchNavPage(text, canonical, page.id);
      if (!target) continue;
      const clickTarget = clickTargetFor(node);
      if (isTaken(clickTarget)) continue;
      addBinding(page, clickTarget, 'navigate', text, { type: 'navigate', target: target.id, message: '已打开' + target.name }, { feedback: '点击后进入「' + target.name + '」', confidence: 0.82 });
      count++;
    }
  }
  // 返回按钮：优先回到「有入口指向当前页」的页面（反向边），找不到再回首页。
  const edges = new Map();
  for (const b of bindings) {
    if (b?.action?.type !== 'navigate' || !b.action.target || b.role === 'back') continue;
    const list = edges.get(b.action.target) || [];
    if (!list.includes(b.pageId)) list.push(b.pageId);
    edges.set(b.action.target, list);
  }
  const home = canonical.find(pg => /首页|主页|home/i.test(String(pg.name || ''))) || null;
  const isModal = pg => /弹窗|弹层|弹框|dialog|modal|popup|sheet|toast/i.test(String(pg?.name || ''));
  const backTargetByPage = new Map();
  for (const item of backCandidates) {
    if (isTaken(item.node) && item.node.action?.type !== 'navigate') continue;
    if (!backTargetByPage.has(item.page.id)) {
      const curIdx = canonicalOrder.indexOf(item.page.id);
      const sources = (edges.get(item.page.id) || []).filter(id => id !== item.page.id && pageById.has(id) && !isModal(pageById.get(id)));
      const before = sources.filter(id => canonicalOrder.indexOf(id) < curIdx).sort((a, b) => canonicalOrder.indexOf(b) - canonicalOrder.indexOf(a));
      const after = sources.filter(id => canonicalOrder.indexOf(id) > curIdx).sort((a, b) => canonicalOrder.indexOf(a) - canonicalOrder.indexOf(b));
      backTargetByPage.set(item.page.id, before[0] || after[0] || (home && home.id !== item.page.id ? home.id : ''));
    }
    const targetId = backTargetByPage.get(item.page.id);
    if (!targetId) continue;
    const targetPage = pageById.get(targetId);
    addBinding(item.page, item.node, 'back', item.label || '返回', { type: 'back', fallback: targetPage.id, message: '已返回' }, { feedback: '返回上一页（没有历史时回到入口页）', confidence: 0.8 });
    count++;
  }
  return count;
}

export function analyzeFeaturesLocal(document) {
  const pages = document?.pages || [];
  const controls = [];
  const transforms = [];
  const bindings = [];
  const keyControls = [];
  const seenBinding = new Set();

  const pageByName = pattern => pages.find(pg => pattern.test(String(pg.name || '')));
  const addControl = (page, node, role, label, extra = {}) => {
    controls.push({ pageId: page.id, nodeId: node.id, type: node.type, name: node.name, label: label || node.text || node.name, role, confidence: extra.confidence ?? 0.92, ...extra });
  };
  const addBinding = (page, node, role, label, action, extra = {}) => {
    if (!node || seenBinding.has(node.id)) return;
    seenBinding.add(node.id);
    bindings.push({ pageId: page.id, nodeId: node.id, role, label: label || node.text || node.name, action, feedback: extra.feedback || '', ...extra });
    addControl(page, node, role, label, { action, ...extra });
    if (role !== 'decorative' && !keyControls.includes(node.id)) keyControls.push(node.id);
  };

  // ---- 1) 识别编辑/列表页 ----
  const editPage = pages.find(pg => /编辑.*事件|编辑选项|选项编辑/.test(pg.name || '')) ||
    pages.find(pg => {
      let rows = 0;
      walkNodes(pg.root, n => { if (/^选项[_-]/.test(String(n.name || ''))) rows++; });
      return rows >= 2;
    });
  let optionsInitial = [];
  let listNodeId = null;
  let listPage = null;
  if (editPage) {
    const rows = [];
    const parentMap = new Map();
    const walkCollect = (node, parent) => {
      parentMap.set(node, parent);
      if (/^选项[_-]/.test(String(node.name || ''))) rows.push(node);
      (node.children || []).forEach(c => walkCollect(c, node));
    };
    walkCollect(editPage.root, null);
    const validRows = rows.filter(node => {
      const p = node.props || {};
      return Number(p.width) >= 120 && Number(p.height) >= 24 && JSON.stringify(node).includes('trash');
    });
    if (validRows.length >= 2) {
      const first = validRows[0], p0 = first.props || {};
      const parent = parentMap.get(first) || editPage.root;
      const rowTexts = [];
      validRows.forEach(row => {
        const all = [];
        let preferred = '';
        walkNodes(row, (n, parent) => {
          if (n.type !== 'Text') return;
          const t = String(n.text || '').trim();
          if (!t) return;
          all.push(t);
          // 选项名称在「选项文本框」里；权重值（如 1）属于权重列，不当作选项。
          let p = parent;
          while (p) {
            if (/选项文本框|选项文字/.test(String(p.name || ''))) { if (!preferred) preferred = t; break; }
            p = null;
          }
        });
        const pick = preferred || all.find(t => !/^\d+$/.test(t)) || '';
        if (pick) rowTexts.push(pick);
      });
      optionsInitial = rowTexts.filter((t, i) => rowTexts.indexOf(t) === i).slice(0, 20);
      const maxY = Math.max(...validRows.map(r => Number(r.props?.y) || 0));
      const minY = Math.min(...validRows.map(r => Number(r.props?.y) || 0));
      const maxH = Math.max(...validRows.map(r => Number(r.props?.height) || 0));
      // 把静态行替换成一个动态 List 节点
      const listHeight = Math.max(48, Math.min(Number(parent.props?.height) || 999, (Number(p0.y) + maxY - minY + maxH < (Number(p0.y) || 0) ? maxH : maxY - minY + maxH)));
      listNodeId = `${editPage.id}-list-options`;
      transforms.push({
        kind: 'list', pageId: editPage.id, nodeId: listNodeId, removeNodeIds: validRows.map(r => r.id),
        props: {
          layout: 'absolute', x: Number(p0.x) || 0, y: Number(p0.y) || 0, width: Number(p0.width) || 340,
          height: Math.max(96, maxY - minY + maxH), dataKey: 'options',
          itemHeight: Math.max(36, Math.round(maxH)), itemGap: Math.max(4, Math.round((maxY - minY) / Math.max(1, validRows.length - 1) - maxH)),
          itemBg: '#FFFFFF', itemRadius: 10, itemPaddingX: 8,
          itemTextColor: '#2C1004', itemFontSize: 15, itemFontWeight: 500,
          deletable: true, deleteColor: '#FF5B7F', deleteSize: 22, emptyText: '还没有选项，点「添加选项」新增',
          background: '#FFFFFF', radius: 12, paddingX: 0, paddingY: 0,
        },
      });
      const listKey = listNodeId;
      keyControls.push(listKey);
      listPage = editPage;
    } else {
      // 已经补齐过的页面：静态行已被替换成原生 List，沿用现有列表节点。
      let existingList = null;
      walkNodes(editPage.root, n => { if (!existingList && n.type === 'List') existingList = n; });
      if (existingList) {
        listNodeId = existingList.id;
        const key = existingList.props?.dataKey || 'options';
        if (!optionsInitial.length) {
          const saved = normalizeAppState(document.appState).lists[key] || [];
          optionsInitial = saved.map(it => it.text).slice(0, 20);
        }
        keyControls.push(listNodeId);
        listPage = editPage;
      }
    }
  }

  // ---- 2) 识别转盘页 ----
  const wheelInfo = (() => {
    for (const pg of pages) {
      let found = null;
      walkNodes(pg.root, node => {
        if (found) return;
        if (node.type === 'Wheel') {
          // 已经补齐过的页面：直接识别原生 Wheel 节点，避免重复分析时跑到同名的另一张画板。
          const p = node.props || {};
          const key = p.dataKey || 'options';
          const saved = normalizeAppState(document.appState).lists[key] || [];
          found = { page: pg, node, labels: saved.map(it => it.text), rect: p };
          return;
        }
        if (/ROTATE.*(圆盘|转盘)|轮盘|wheel/i.test(String(node.name || ''))) {
          const labels = [];
          walkNodes(node, n => { if (n.type === 'Text' && String(n.text || '').trim()) labels.push(String(n.text).trim()); });
          if (labels.length >= 2) {
            const p = node.props || {};
            found = { page: pg, node, labels, rect: p };
          }
        }
      });
      if (found) return found;
      // 兜底：页面名含转盘且能找到一组环形排列的文案
      if (/转盘|抽签|幸运转盘/.test(pg.name || '')) {
        const labels = [];
        walkNodes(pg.root, n => {
          if (n.type === 'Text') {
            const t = String(n.text || '').trim();
            if (t && t.length <= 6 && /^[\u4e00-\u9fa5A-Za-z0-9]+$/.test(t)) labels.push({ node: n, text: t });
          }
        });
        if (labels.length >= 2) {
          // 选择与这些标签最近的方形容器
          let best = null;
          walkNodes(pg.root, n => {
            const p = n.props || {};
            const w = Number(p.width) || 0, h = Number(p.height) || 0;
            if (n.type === 'Column' && w >= 200 && h >= 200 && Math.abs(w - h) <= 4) {
              const hasLabels = labels.some(l => { let inside = false; walkNodes(n, c => { if (c === l.node) inside = true; }); return inside; });
              if (hasLabels && (!best || w < Number(best.props?.width || 9999))) best = n;
            }
          });
          if (best) {
            const foundLabels = labels.filter(l => { let inside = false; walkNodes(best, c => { if (c === l.node) inside = true; }); return inside; });
            if (foundLabels.length >= 2) return { page: pg, node: best, labels: foundLabels.map(l => l.text), rect: best.props || {} };
          }
        }
      }
    }
    return null;
  })();

  let wheelPage = null, wheelNodeId = null, resultKey = 'result', initialResult = '';
  if (wheelInfo) {
    wheelPage = wheelInfo.page;
    wheelNodeId = wheelInfo.node.id;
    if (!optionsInitial.length) optionsInitial = [...new Set(wheelInfo.labels)].slice(0, 20);
    const wp = wheelInfo.node.props || {};
    const w = Number(wp.width) || 340, h = Number(wp.height) || 340;
    const palette = ['#F5A9B8', '#9ED0F0', '#FFD28E', '#BBA7F2', '#9FE0C8', '#F7B7A3', '#B7D6F2', '#F4C2E0'];
    const alreadyWheel = wheelInfo.node.type === 'Wheel';
    transforms.push({
      kind: 'wheel', pageId: wheelPage.id, nodeId: wheelNodeId,
      props: alreadyWheel ? {
        dataKey: wp.dataKey || 'options', resultKey: wp.resultKey || resultKey,
        minItems: Number(wp.minItems) || 2, spinDuration: Number(wp.spinDuration) || 2600,
        colors: Array.isArray(wp.colors) && wp.colors.length ? wp.colors : palette,
        textColor: wp.textColor || '#3C2014', textSize: Number(wp.textSize) || 14, layout: 'absolute',
      } : {
        dataKey: 'options', resultKey, minItems: 2, spinDuration: 2600,
        colors: palette, textColor: '#3C2014', textSize: 14, layout: 'absolute',
      },
    });
    keyControls.push(wheelNodeId);

    // 绑定结果文案：优先在转盘区域外找当前显示的已选文案
    let resultNode = null, resultText = '';
    const inWheel = node => { let inside = false; walkNodes(wheelInfo.node, c => { if (c === node) inside = true; }); return inside; };
    walkNodes(wheelPage.root, n => {
      if (n.type !== 'Text' || inWheel(n)) return;
      const t = String(n.text || '').trim();
      if (!t || t.length > 8) return;
      if ('刚刚选出'.includes(t)) return;
      const nearResult = /结果|选出|选中|result/i.test(String(n.name || '')) || t === '火锅';
      if (nearResult && (!resultNode || /结果|选出/.test(String(n.name || '')))) { resultNode = n; resultText = t; }
    });
    if (resultNode) {
      transforms.push({ kind: 'bindText', pageId: wheelPage.id, nodeId: resultNode.id, textKey: resultKey });
      addControl(wheelPage, resultNode, 'result', resultText || '结果显示', { confidence: 0.86 });
      initialResult = resultText || optionsInitial[0] || '';
    }

    // 开始按钮：找中心按钮文案 + 中心按钮底图
    let spinText = null, spinPad = null;
    walkNodes(wheelPage.root, n => {
      const t = String(n.text || '').replace(/\s+/g, '');
      if (n.type === 'Text' && /^(开始转动|开始|抽取|随机一下|抽一下)$/.test(t)) spinText = n;
      if (n.type === 'Image' && /中心按钮|start|spin|开始/i.test(String(n.name || ''))) spinPad = n;
    });
    const spinAction = { type: 'spinWheel', target: wheelNodeId, message: '已选出结果' };
    if (spinText) addBinding(wheelPage, spinText, 'spin', String(spinText.text || '开始').replace(/\n/g, ''), spinAction, { feedback: '转盘旋转并停在选中项' });
    if (spinPad) addBinding(wheelPage, spinPad, 'spin', '开始转动按钮', spinAction, { feedback: '转盘旋转并停在选中项' });

    // 新建 / + 按钮：打开新增选项弹窗
    let addNode = null;
    walkNodes(wheelPage.root, n => {
      if (addNode) return;
      const t = String(n.text || '').trim();
      if (n.type === 'Text' && /^(新建|新增|添加|\+)$/.test(t)) {
        // 向上找带按钮背景/图标的最小容器
        addNode = n;
      }
    });
    if (addNode) {
      let target = addNode;
      // 找最近的 Column 父级（带图标或背景），或使用文本本身
      let p = null;
      const findParent = (node, parent) => { if (node === addNode) { p = parent; return; } (node.children || []).forEach(c => findParent(c, node)); };
      findParent(wheelPage.root, null);
      if (p && p.type === 'Column' && (Number(p.props?.width) || 0) <= 200) target = p;
      addBinding(wheelPage, target, 'add', '新增选项', {
        type: 'addItemDialog', target: 'options', title: '添加选项', placeholder: '输入选项名称',
        message: '已添加', validation: { nonEmpty: true, maxLength: 12 },
      }, { feedback: '弹出输入框，保存后列表与转盘同时出现新选项' });
    }

    // 编辑入口：跳转到编辑事件页
    if (editPage) {
      let editNode = null;
      walkNodes(wheelPage.root, n => { if (editNode) return; if (n.type === 'Text' && String(n.text || '').trim() === '编辑') editNode = n; });
      if (editNode) {
        let target = editNode, p = null;
        const findParent = (node, parent) => { if (node === editNode) { p = parent; return; } (node.children || []).forEach(c => findParent(c, node)); };
        findParent(wheelPage.root, null);
        // 编辑栏容器（包含编辑与切换主题）通常比单个文字大；取文字自身区域也足够点击
        addBinding(wheelPage, target, 'navigate', '编辑', { type: 'navigate', target: editPage.id, message: '已打开编辑事件' }, { feedback: '进入选项编辑页' });
      }
    }
  }

  if (editPage) {
    // 事件名称输入框 -> 原生 Input；并移除压在上面的静态文案
    const textOverlays = [];
    walkNodes(editPage.root, (n, parent) => {
      if (n.type === 'Input') {
        const p = n.props || {};
        const valueKey = p.valueKey || 'eventName';
        const saved = normalizeAppState(document.appState).values[valueKey];
        transforms.push({
          kind: 'input', pageId: editPage.id, nodeId: n.id, removeNodeIds: [],
          props: {
            ...p, valueKey,
            initialValue: p.initialValue !== undefined && p.initialValue !== '' ? p.initialValue : (saved || ''),
          },
        });
        keyControls.push(n.id);
        addControl(editPage, n, 'input', n.name, { confidence: 0.9, feedback: '聚焦后弹出系统键盘，可输入与清空' });
        return;
      }
      if (n.type === 'Column' && /输入框|输入框|搜索框/.test(String(n.name || ''))) {
        const p = n.props || {};
        const w = Number(p.width) || 0, h = Number(p.height) || 0;
        if (w >= 80 && w <= 600 && h >= 24 && h <= 90) {
          // 找附近与其重叠的文本节点作为初始值
          let overlay = null;
          walkNodes(editPage.root, cand => {
            if (overlay || cand.type !== 'Text') return;
            const cp = cand.props || {};
            const tx = Number(cp.x) || 0, ty = Number(cp.y) || 0;
            const nxp = Number(p.x) || 0, nyp = Number(p.y) || 0;
            if (tx >= nxp - 2 && tx <= nxp + w && ty >= nyp - 4 && ty <= nyp + h + 4) overlay = cand;
          });
          // 排除选项行内部的输入框（它们属于列表）
          let insideRow = false;
          walkNodes(editPage.root, row => {
            if (!/^选项[_-]/.test(String(row.name || '')) || row === n) return;
            let has = false; walkNodes(row, c => { if (c === n) has = true; });
            if (has) insideRow = true;
          });
          if (!overlay || insideRow) return;
          const op = overlay.props || {};
          const initial = String(overlay.text || '').trim();
          const isName = /事件名称|名称/.test(String(n.name || ''));
          transforms.push({
            kind: 'input', pageId: editPage.id, nodeId: n.id, removeNodeIds: [overlay.id],
            props: {
              valueKey: isName ? 'eventName' : 'value_' + n.id.slice(-6),
              initialValue: initial,
              placeholder: isName ? '请输入事件名称' : '请输入',
              maxLength: isName ? 20 : 30, clearable: true,
              background: p.background || '#FBFAF9', borderWidth: 1, borderColor: '#E5E0D8', radius: Number(p.radius) || 10,
              color: op.color || '#2C1004', fontSize: Math.round(Number(op.fontSize) || 16), fontWeight: Number(op.fontWeight) || 400,
              paddingX: 12, paddingY: 0, align: 'start', valign: 'center',
            },
          });
          keyControls.push(n.id);
          addControl(editPage, n, 'input', n.name, { confidence: 0.9, feedback: '聚焦后弹出系统键盘，可输入与清空' });
          textOverlays.push(overlay.id);
        }
      }
    });

    // 添加选项按钮
    let addText = null;
    walkNodes(editPage.root, n => { if (!addText && n.type === 'Text' && /添加选项|新增选项/.test(String(n.text || ''))) addText = n; });
    if (addText) {
      let target = addText, p = null;
      const findParent = (node, parent) => { if (node === addText) { p = parent; return; } (node.children || []).forEach(c => findParent(c, node)); };
      findParent(editPage.root, null);
      if (p) target = p;
      addBinding(editPage, target, 'add', '添加选项', {
        type: 'addItemDialog', target: 'options', title: '添加选项', placeholder: '输入选项名称',
        message: '已添加', validation: { nonEmpty: true, maxLength: 12 },
      }, { feedback: '弹窗输入后追加到选项列表' });
    }

    // 保存按钮：持久化并返回转盘页
    let saveText = null;
    walkNodes(editPage.root, n => { if (!saveText && n.type === 'Text' && /^(保存|完成)$/.test(String(n.text || '').trim())) saveText = n; });
    if (saveText && wheelPage) {
      let target = saveText, p = null;
      const findParent = (node, parent) => { if (node === saveText) { p = parent; return; } (node.children || []).forEach(c => findParent(c, node)); };
      findParent(editPage.root, null);
      if (p) target = p;
      addBinding(editPage, target, 'save', '保存', { type: 'saveData', target: wheelPage.id, message: '已保存' }, { feedback: '保存选项并返回转盘页' });
    }
    // 返回按钮
    if (wheelPage) {
      let backNode = null;
      walkNodes(editPage.root, n => { if (!backNode && /back|返回/i.test(String(n.name || ''))) backNode = n; });
      if (backNode) addBinding(editPage, backNode, 'back', '返回', { type: 'navigate', target: wheelPage.id, message: '已返回' });
    }
  }

  // ---- 3) 通用页面跳转识别：底部导航/顶部标签/卡片/各入口/返回（任何项目通用） ----
  const navCount = inferNavigationBindings(pages, addBinding, node => seenBinding.has(node.id) || Boolean(node.action && !staleToastAction(node.action)), bindings);

  // ---- 3.5) 通用交互识别：开关 / 循环 / 步进 / 弹窗 / 菜单 / 筛选 / 按键提示（模板库驱动，任何项目通用） ----
  const interaction = inferInteractionPlan(document, {
    addBinding,
    isTaken: node => seenBinding.has(node.id) || Boolean(node.action && !staleToastAction(node.action)),
  });
  for (const tr of interaction.transforms) transforms.push(tr);
  for (const c of interaction.controls) {
    if (!controls.some(x => x && x.nodeId === c.nodeId && x.role === c.role)) controls.push(c);
    if (c.nodeId && !['result', 'decorative'].includes(c.role) && !keyControls.includes(c.nodeId)) keyControls.push(c.nodeId);
  }
  for (const id of interaction.keyControls) if (id && !keyControls.includes(id)) keyControls.push(id);
  const interactionSummary = describeInteractionStats(interaction.stats, interaction.vars);

  // 列表/轮播类数据初值：只有项目确实存在转盘或可增删选项列表时才生成；
  // 不能用兜底的两项默认选项反推项目有选项数据，否则任何新项目都会被塞入转盘规则。
  const hasOptionData = Boolean(wheelInfo || listNodeId || optionsInitial.length >= 2);
  const options = (optionsInitial.length ? optionsInitial : ['选项 1', '选项 2']).map(text => ({ text, weight: 1 }));
  const savedState = normalizeAppState(document.appState);
  const state = {
    lists: hasOptionData ? { options } : {},
    values: { ...(editPage ? { eventName: '今天吃什么' } : {}), ...(interaction.stateValues || {}), ...savedState.values },
    result: hasOptionData ? (savedState.result || initialResult || options[0]?.text || '') : '',
  };
  // 如果事件名称输入框提取到了初始值，回填到 state.values.eventName
  const nameTransform = transforms.find(t => t.kind === 'input' && t.props?.valueKey === 'eventName');
  if (nameTransform?.props?.initialValue) state.values.eventName = nameTransform.props.initialValue;

  const rules = [];
  if (hasOptionData) {
    rules.push({
      id: 'probability', title: '抽取概率', question: '转盘上的选项被抽中的概率怎么算？',
      options: [
        { value: 'equal', label: '等概率', desc: '每个选项机会相同，新增的选项也一视同仁' },
        { value: 'weighted', label: '按权重加权', desc: '每个选项按权重计算概率（默认权重 1，可在列表里调整）' },
      ],
      defaultValue: 'equal',
      why: '页面只画了转盘外观，无法从画面看出是否按权重。',
    });
    rules.push({
      id: 'remember', title: '记住选项', question: '关掉 App 重新打开后，新增/删除的选项是否保留？',
      options: [
        { value: 'true', label: '记住（本地保存）', desc: '选项列表、事件名称和上次结果写入本机存储' },
        { value: 'false', label: '不记住（每次恢复初始）', desc: '每次启动恢复设计稿里的选项' },
      ],
      defaultValue: 'true',
      why: '是否持久化属于业务规则，无法从画面判断。',
    });
  }

  const acceptanceSteps = [
      ...(wheelInfo ? [{ id: 'blank-reject', label: '空白内容不能添加', type: 'add-dialog-blank', pageId: wheelPage.id, openNodeId: (bindings.find(b => b.role === 'add') || {}).nodeId || null }] : []),
      ...(wheelInfo ? [{ id: 'add', label: '输入「奶茶」并新增', type: 'add-dialog', pageId: wheelPage.id, openNodeId: (bindings.find(b => b.role === 'add') || {}).nodeId || null, text: '奶茶', expect: 'options-count+1' }] : []),
      ...(wheelInfo ? [{ id: 'spin', label: '点开始，转盘旋转并出结果', type: 'spin', pageId: wheelPage.id, nodeId: (bindings.find(b => b.role === 'spin') || {}).nodeId || null, wheelNodeId, waitMs: 3600, expect: 'result-in-options' }] : []),
      ...(editPage && listNodeId ? [{ id: 'delete', label: '在列表删除刚新增的选项（只删该项）', type: 'delete-item', pageId: editPage.id, listNodeId, itemText: '奶茶', editEntryNodeId: (bindings.find(b => b.role === 'navigate' && b.action?.target === editPage.id) || {}).nodeId || null, expect: 'only-target-removed' }] : []),
  ];
  const acceptance = { flowTitle: acceptanceSteps.length ? '输入→新增→转盘→出结果→删除' : '', steps: acceptanceSteps };

  const summaryBits = [];
  if (wheelInfo) summaryBits.push(`转盘页「${wheelPage.name}」：识别转盘组件、开始按钮与结果展示`);
  if (editPage) summaryBits.push(`编辑页「${editPage.name}」：事件名称换原生输入框，选项行换成可增删列表，补上添加选项与保存`);
  if (navCount) summaryBits.push(`识别到 ${navCount} 个页面跳转入口（导航/标签/卡片/返回等）`);
  if (interactionSummary) summaryBits.push(interactionSummary);
  if (rules.length) summaryBits.push(`${rules.length} 条从画面看不出的规则待确认（${rules.map(r => r.title).join('、')}）`);
  const interactionVars = interaction.vars && Object.keys(interaction.vars).length ? interaction.vars : null;
  return {
    version: 1,
    source: 'rules',
    summary: summaryBits.length ? summaryBits.join('；') + '。' : '没有识别到需要补齐的控件，当前页面已有交互可直接保留。',
    confidence: wheelInfo ? 0.86 : (interactionSummary ? 0.78 : 0.6),
    rules, state, transforms, bindings, keyControls, acceptance, controls,
    blocked: Array.isArray(interaction.blocked) ? interaction.blocked : [],
    ...(interactionVars ? { vars: interactionVars } : {}),
    notes: ['由本地规则分析生成；接入 AI 引擎后会给出更细的控件语义。'],
  };
}

// 从 nodeId 找到节点及父级
function findNodeWithParent(page, nodeId) {
  let found = null;
  const walk = (node, parent, index) => {
    if (!node || found) return;
    if (node.id === nodeId) { found = { node, parent, index }; return; }
    (node.children || []).forEach((child, i) => walk(child, node, i));
  };
  walk(page.root, null, -1);
  return found;
}

function removeNodeById(page, nodeId) {
  const hit = findNodeWithParent(page, nodeId);
  if (!hit || !hit.parent) return false;
  hit.parent.children.splice(hit.index, 1);
  return true;
}

function cleanInputProps(base, extra) {
  const out = { ...base };
  const keep = ['x', 'y', 'width', 'height', 'layout', 'visible'];
  const merged = { ...out, ...extra };
  const result = {};
  for (const key of [...keep, 'background', 'radius', 'borderWidth', 'borderColor', 'paddingX', 'paddingY', 'fontSize', 'fontWeight', 'color', 'align', 'valign', 'lineHeight', 'letterSpacing', 'fontFamily', 'opacity', 'valueKey', 'initialValue', 'placeholder', 'maxLength', 'clearable', 'textKey']) {
    if (merged[key] !== undefined) result[key] = merged[key];
  }
  return result;
}

export function applyFeaturePlan(inputDocument, inputPlan, inputAnswers = {}) {
  const document = structuredClone(inputDocument);
  const plan = structuredClone(inputPlan || {});
  const answers = { ...(plan.answers || {}), ...(inputAnswers || {}) };
  const pageMap = new Map(document.pages.map(pg => [pg.id, pg]));
  const log = [];
  let appliedCount = 0, preservedCount = 0;

  // 规则与答案：只有清单确实带了规则（转盘/可增删选项列表项目）才写默认概率与持久化设置；
  // 普通项目不落 features.rules，避免新项目带着与自身无关的「抽取概率 / 记住选项」。
  const planRules = Array.isArray(plan.rules) ? plan.rules : [];
  const rules = {};
  for (const rule of planRules) {
    const raw = answers[rule.id] ?? rule.defaultValue ?? (Array.isArray(rule.options) ? rule.options[0]?.value : '');
    if (rule.id === 'probability') rules.probability = raw === 'weighted' ? 'weighted' : 'equal';
    else if (rule.id === 'remember') rules.remember = raw === true || raw === 'true' || raw === '1' || raw === 1;
  }
  if (planRules.length) {
    if (!rules.probability) rules.probability = 'equal';
    if (rules.remember === undefined) rules.remember = true;
  }

  // 运行期数据初值（保留已有值？应用清单以清单为准，但若已有 appState 则沿用/合并）
  const baseState = normalizeAppState(plan.state);
  const existingState = normalizeAppState(document.appState);
  // 没有选项数据（无转盘/可增删列表）的项目不保留 result，顺带清掉旧版误写入的默认「选项 1」。
  const hasListItems = Object.values(baseState.lists).some(items => items.length > 0) || Object.values(existingState.lists).some(items => items.length > 0);
  document.appState = {
    lists: { ...baseState.lists, ...Object.fromEntries(Object.entries(existingState.lists).filter(([k]) => !(k in baseState.lists))) },
    // 清单里的初始值优先于旧数据（重新应用时把被 AI 清空的初始值恢复回来）。
    values: { ...existingState.values, ...baseState.values },
    result: hasListItems ? (existingState.result || baseState.result) : '',
  };

  // 交互状态初值（循环切换的当前值等）：运行时从 document.vars 读取，重新应用时以清单为准。
  const planVars = plan.vars && typeof plan.vars === 'object' && !Array.isArray(plan.vars) ? plan.vars : {};
  const existingVars = document.vars && typeof document.vars === 'object' && !Array.isArray(document.vars) ? document.vars : {};
  const runtimeVars = {};
  for (const [key, value] of Object.entries({ ...existingVars, ...planVars })) {
    if (!KEY_RE.test(key) || value === undefined || value === null) continue;
    runtimeVars[key] = String(value).slice(0, 200);
  }
  if (Object.keys(runtimeVars).length) document.vars = runtimeVars;
  else delete document.vars;

  // 转换组件
  for (const tr of Array.isArray(plan.transforms) ? plan.transforms : []) {
    const page = pageMap.get(tr.pageId);
    if (!page) { log.push(`跳过转换 ${tr.kind}：页面不存在`); continue; }
    if (tr.kind === 'input') {
      const hit = findNodeWithParent(page, tr.nodeId);
      if (!hit) { log.push(`跳过输入框转换：节点 ${tr.nodeId} 不存在`); continue; }
      const node = hit.node;
      if (node.type !== 'Input') appliedCount++;
      node.type = 'Input';
      node.name = String(node.name || '输入框').slice(0, 60);
      node.props = cleanInputProps(node.props || {}, tr.props || {});
      node.text = '';
      node.children = [];
      for (const removeId of tr.removeNodeIds || []) if (removeId !== node.id) removeNodeById(page, removeId);
      const styleNode = (tr.props && tr.props.style) || {};
      Object.assign(node.props, styleNode);
      log.push(`输入框 ${node.id} → 原生 Input（${node.props.valueKey}）`);
      continue;
    }
    if (tr.kind === 'list') {
      const removeIds = Array.isArray(tr.removeNodeIds) ? tr.removeNodeIds : [];
      const listId = tr.nodeId && ID_RE.test(tr.nodeId) ? tr.nodeId : `${page.id}-list-${uuid().slice(0, 6)}`;
      const props = { visible: true, layout: 'absolute', ...tr.props };
      // 重复应用同一份清单（如改规则后重新应用）：沿用已生成的 List 节点并刷新属性，避免重复插入同 id 节点。
      const existingList = findNodeWithParent(page, listId);
      if (existingList) {
        for (const rid of removeIds) if (rid !== listId) removeNodeById(page, rid);
        const node = existingList.node;
        node.type = 'List';
        node.name = String(tr.name || node.name || '选项列表').slice(0, 60);
        node.props = { ...(node.props || {}), ...props };
        node.text = '';
        node.children = [];
        log.push(`沿用已有动态 List（${node.props.dataKey}）`);
        continue;
      }
      let parent = page.root, refIndex = 0;
      for (const rid of removeIds) {
        const hit = findNodeWithParent(page, rid);
        if (hit && hit.parent) {
          if (parent === page.root && hit.parent !== page.root) parent = hit.parent;
          refIndex = Math.max(0, hit.index);
        }
      }
      // 优先用第一个被替换行的父级与顺序
      const firstHit = removeIds.length ? findNodeWithParent(page, removeIds[0]) : null;
      if (firstHit?.parent) { parent = firstHit.parent; refIndex = firstHit.index; }
      for (const rid of removeIds) removeNodeById(page, rid);
      const node = { id: listId, type: 'List', name: String(tr.name || '选项列表').slice(0, 60), text: '', props, children: [] };
      if (!parent.children) parent.children = [];
      parent.children.splice(Math.min(refIndex, parent.children.length), 0, node);
      log.push(`静态选项行 ${removeIds.length} 个 → 动态 List（${props.dataKey}）`);
      appliedCount++;
      continue;
    }
    if (tr.kind === 'wheel') {
      const hit = findNodeWithParent(page, tr.nodeId);
      if (!hit) { log.push(`跳过转盘转换：节点 ${tr.nodeId} 不存在`); continue; }
      const node = hit.node;
      node.type = 'Wheel';
      const base = node.props || {};
      node.props = {
        ...cleanInputProps(base, {}),
        ...tr.props,
        visible: base.visible !== false,
        width: tr.props?.width ?? base.width ?? 340,
        height: tr.props?.height ?? base.height ?? 340,
        x: tr.props?.x ?? base.x,
        y: tr.props?.y ?? base.y,
        layout: 'absolute',
      };
      node.text = '';
      // 转盘原有子图层（圆盘/食物切图、选项文字）是画板缩略图和编辑器里唯一的外观来源，必须保留；
      // 安卓运行期由原生 Wheel 按选项动态绘制，不读取这些子图层。
      if (!Array.isArray(node.children)) node.children = [];
      log.push(`转盘容器 ${node.id} → 原生 Wheel（${node.props.dataKey}）`);
      appliedCount++;
      continue;
    }
    if (tr.kind === 'bindText') {
      const hit = findNodeWithParent(page, tr.nodeId);
      if (!hit) { log.push(`跳过结果绑定：节点 ${tr.nodeId} 不存在`); continue; }
      hit.node.props = { ...(hit.node.props || {}), textKey: String(tr.textKey || 'result') };
      log.push(`文字 ${tr.nodeId} 绑定数据 ${hit.node.props.textKey}`);
      appliedCount++;
      continue;
    }
    if (tr.kind === 'hideNode') {
      const hit = findNodeWithParent(page, tr.nodeId);
      if (!hit) { log.push(`跳过隐藏节点：${tr.nodeId} 不存在`); continue; }
      hit.node.props = { ...(hit.node.props || {}), visible: false };
      appliedCount++;
      log.push(`隐藏初始浮层 ${hit.node.name || hit.node.id}`);
      continue;
    }
    if (tr.kind === 'insertNode') {
      const node = tr.node;
      if (!node || typeof node !== 'object' || !ID_RE.test(String(node.id || ''))) { log.push('跳过辅助节点：数据无效'); continue; }
      if (findNodeWithParent(page, node.id)) { log.push(`辅助节点 ${node.id} 已存在，跳过`); continue; }
      page.root.children = page.root.children || [];
      const before = tr.beforeId ? findNodeWithParent(page, tr.beforeId) : null;
      if (before && before.parent && Array.isArray(before.parent.children)) {
        // 插在目标节点之前：同级后绘制的菜单面板保持在遮罩之上，避免遮罩拦截菜单点击
        const at = before.parent.children.indexOf(before.node);
        if (at >= 0) before.parent.children.splice(at, 0, structuredClone(node));
        else before.parent.children.push(structuredClone(node));
      } else {
        page.root.children.push(structuredClone(node));
      }
      appliedCount++;
      log.push(`插入辅助节点 ${node.name || node.id}`);
      continue;
    }
  }

  // 绑定动作：已有非占位动作不覆盖
  for (const b of Array.isArray(plan.bindings) ? plan.bindings : []) {
    const page = pageMap.get(b.pageId);
    if (!page) { log.push(`跳过绑定：页面 ${b.pageId} 不存在`); continue; }
    const hit = findNodeWithParent(page, b.nodeId);
    if (!hit) { log.push(`跳过绑定：节点 ${b.nodeId} 不存在`); continue; }
    const node = hit.node;
    const existing = node.action;
    // 旧清单把返回按钮绑成了固定页面跳转，重新应用时升级为返回栈动作，获得正确的逐级返回。
    const upgradeBack = existing && existing.type === 'navigate' && b.role === 'back' && b.action?.type === 'back';
    if (existing && !staleToastAction(existing) && !upgradeBack) {
      preservedCount++;
      log.push(`保留已有动作 ${node.id}（${existing.type}）`);
      continue;
    }
    if (!b.action || typeof b.action !== 'object' || !ALL_ACTIONS.includes(b.action.type)) {
      log.push(`跳过无效动作 ${b.nodeId}`);
      continue;
    }
    node.action = structuredClone(b.action);
    if (node.action.type === 'addItemDialog') {
      node.action.validation = { ...(node.action.validation || {}), nonEmpty: true };
    }
    appliedCount++;
    log.push(`绑定 ${node.id} → ${node.action.type}${b.label ? '（' + b.label + '）' : ''}`);
  }

  // 转换会移除被列表替换的静态行等节点：清单里指向已移除节点的条目要过滤掉，避免交付检查误报。
  const aliveNodeIds = new Set();
  walkPages(document, node => aliveNodeIds.add(node.id));
  const aliveControls = (Array.isArray(plan.controls) ? plan.controls : []).filter(c => c && aliveNodeIds.has(c.nodeId));
  const aliveKeyControls = (Array.isArray(plan.keyControls) ? plan.keyControls : []).filter(id => aliveNodeIds.has(id));
  const aliveBindings = (Array.isArray(plan.bindings) ? plan.bindings : []).filter(b => b && aliveNodeIds.has(b.nodeId));

  // 记录功能清单
  const planClean = {
    version: 1,
    source: plan.source === 'ai' ? 'ai' : 'rules',
    summary: String(plan.summary || '').slice(0, 4000),
    rules: Array.isArray(plan.rules) ? plan.rules.slice(0, 20) : [],
    controls: aliveControls.slice(0, 200),
    keyControls: aliveKeyControls.slice(0, 200),
    acceptance: plan.acceptance || { flowTitle: '', steps: [] },
    transforms: Array.isArray(plan.transforms) ? plan.transforms.slice(0, 60) : [],
    bindings: aliveBindings.slice(0, 200),
    blocked: Array.isArray(plan.blocked) ? plan.blocked.filter(b => b && aliveNodeIds.has(b.nodeId)).slice(0, 200) : [],
    ...(Object.keys(planVars).length ? { vars: runtimeVars } : {}),
  };
  document.features = {
    applied: true,
    source: planClean.source,
    summary: planClean.summary,
    ...(planRules.length ? { rules } : {}),
    answers,
    plan: planClean,
    acceptance: null,
    appliedLog: log.slice(0, 200),
  };
  return {
    document,
    report: {
      applied: appliedCount,
      preserved: preservedCount,
      log,
      rules,
      summary: planClean.summary,
      keyControls: planClean.keyControls,
    },
  };
}

// 文档里是否已有原生转盘/列表组件（已应用过功能清单的项目会以节点类型体现）。
function hasOptionNodes(document) {
  let found = false;
  walkPages(document, node => { if (node && (node.type === 'Wheel' || node.type === 'List')) found = true; });
  return found;
}

// 结构审计：关键控件没有动作、跳转目标不存在、仍只是「已点击」提示，都算未完成。
// ctx.revision 传入项目当前修订号时，验收/回放记录必须与该修订号一致，文档改动后旧记录自动失效。
export function auditFeatureCompleteness(document, ctx = {}) {
  const revision = ctx.revision !== null && ctx.revision !== undefined && Number.isFinite(Number(ctx.revision)) ? Number(ctx.revision) : null;
  const checks = [];
  const add = (id, label, ok, detail = '') => checks.push({ id, label, ok: Boolean(ok), detail });
  const pages = document?.pages || [];
  const pageIds = new Set(pages.map(pg => pg.id));
  const nodes = new Map();
  const refsByPage = new Map();
  const shortRef = id => {
    const value = String(id ?? '');
    const mark = '-ds-2eba-';
    const at = value.lastIndexOf(mark);
    return at >= 0 ? value.slice(at + mark.length) : value;
  };
  walkPages(document, (node, page) => {
    nodes.set(node.id, { node, page });
    if (!page) return;
    let refs = refsByPage.get(page.id);
    if (!refs) { refs = new Set(); refsByPage.set(page.id, refs); }
    refs.add(node.id);
    refs.add(shortRef(node.id));
  });

  const features = document?.features;
  const applied = Boolean(features?.applied);
  add('plan-applied', '功能清单已应用到页面', applied, applied ? `来源：${features.source === 'ai' ? 'AI' : '本地规则'}；${String(features.summary || '').slice(0, 80)}` : '还没有应用功能清单');

  const keys = keyControlIds(document);
  const missingKeys = [];
  for (const id of keys) {
    const hit = nodes.get(id);
    if (!hit) { missingKeys.push({ id, reason: '节点不存在' }); continue; }
    const { node } = hit;
    const p = node.props || {};
    if (node.type === 'Input') {
      if (!p.valueKey) missingKeys.push({ id, reason: '输入框未绑定数据 key' });
      continue;
    }
    if (node.type === 'Wheel') {
      if (!p.dataKey) missingKeys.push({ id, reason: '转盘未绑定选项数据' });
      continue;
    }
    if (node.type === 'List') {
      if (!p.dataKey) missingKeys.push({ id, reason: '列表未绑定数据 key' });
      continue;
    }
    const action = node.action;
    if (!action || !ALL_ACTIONS.includes(action.type) || staleToastAction(action)) {
      missingKeys.push({ id, name: node.name, reason: !action ? '没有动作' : staleToastAction(action) ? '仍是占位提示' : '动作类型无效' });
    }
  }
  add('key-controls', '关键控件都有真实动作', missingKeys.length === 0, missingKeys.length ? missingKeys.map(m => `${m.name || m.id}：${m.reason}`).join('；') : `已检查 ${keys.size} 个关键控件`);

  const stubToasts = [];
  const fakeBusiness = [];
  const badTargets = [];
  const badActions = [];
  walkPages(document, (node, page) => {
    const action = node.action;
    if (node.type === 'Button' && !action) badActions.push(`${node.name || node.id}：按钮没有动作`);
    if (!action) return;
    if (staleToastAction(action)) stubToasts.push(`${node.name || node.id}：${action.message || '已点击'}`);
    if (isFakeBusinessToast(action)) fakeBusiness.push(`${node.name || node.id}：「${String(action.message || '').slice(0, 40)}」只弹提示，没有真实业务结果`);
    if (!ALL_ACTIONS.includes(action.type)) { badActions.push(`${node.name || node.id}：未知动作 ${action.type}`); return; }
    if (RUNTIME_ACTIONS.includes(action.type)) {
      const refs = refsByPage.get(page?.id) || new Set();
      const label = node.name || node.id;
      const hasRef = key => refs.has(String(key)) || refs.has(shortRef(key));
      const badPatchKey = patch => {
        if (!patch || typeof patch !== 'object') return '';
        for (const key of Object.keys(patch)) {
          const raw = String(key);
          if (raw.startsWith('{') && raw.endsWith('}')) continue;
          if (!hasRef(raw)) return raw;
        }
        return '';
      };
      const bad = reason => badActions.push(`${label}：${reason}`);
      if (action.type === 'toggle') {
        if (!action.key) bad('开关缺少状态 key');
        if (!action.states || typeof action.states !== 'object' || !action.states.on || !action.states.off) bad('开关缺少 on/off 状态补丁');
        else {
          const missing = badPatchKey(action.states.on.patch) || badPatchKey(action.states.off.patch);
          if (missing) bad(`开关补丁指向不存在的节点 ${missing}`);
        }
      } else if (action.type === 'cycle') {
        if (!action.key) bad('循环切换缺少状态 key');
        if (!Array.isArray(action.steps) || action.steps.length < 2) bad('循环切换至少需要 2 个步骤');
        else {
          for (const step of action.steps) {
            const missing = badPatchKey(step?.patch);
            if (missing) { bad(`循环步骤补丁指向不存在的节点 ${missing}`); break; }
          }
        }
      } else if (action.type === 'adjust') {
        if (!action.key) bad('步进缺少状态 key');
        if (!Number.isFinite(Number(action.delta)) || Number(action.delta) === 0) bad('步进缺少有效步长');
        if (action.target && !hasRef(action.target)) bad(`步进目标不存在 ${action.target}`);
      } else if (action.type === 'prompt') {
        const missing = badPatchKey(action.patch);
        if (missing) bad(`弹窗补丁指向不存在的节点 ${missing}`);
      } else if (action.type === 'openMenu') {
        if (!action.menu || !hasRef(action.menu)) bad(`菜单面板不存在 ${action.menu || '（空）'}`);
        if (!action.anchor || !hasRef(action.anchor)) bad(`菜单锚点不存在 ${action.anchor || '（空）'}`);
        if (action.scrim && !hasRef(action.scrim)) bad(`菜单遮罩不存在 ${action.scrim}`);
      } else if (action.type === 'filter') {
        if (!action.inputKey) bad('搜索筛选缺少输入框 key');
        if (!action.items || typeof action.items !== 'object' || !Object.keys(action.items).length) bad('搜索筛选缺少筛选条目');
        else {
          for (const key of Object.keys(action.items)) {
            if (!hasRef(key)) { bad(`筛选条目不存在 ${key}`); break; }
          }
        }
      } else if (action.type === 'back') {
        if (action.fallback && !pageIds.has(action.fallback)) bad(`返回兜底页不存在 ${action.fallback}`);
      } else if (action.type === 'patch') {
        const missing = badPatchKey(action.patch);
        if (missing) bad(`补丁指向不存在的节点 ${missing}`);
      }
      return;
    }
    if (action.type === 'navigate' && !pageIds.has(action.target)) badTargets.push(`${node.name || node.id} → ${action.target || '（空）'}`);
    if (action.type === 'spinWheel') {
      const target = nodes.get(action.target);
      if (!target || target.node.type !== 'Wheel') badTargets.push(`${node.name || node.id} → 转盘 ${action.target || '（空）'}`);
    }
    if (action.type === 'addItemDialog' || action.type === 'appendItem' || action.type === 'removeItem') {
      const key = action.target;
      if (!key || !document?.appState?.lists || !(key in document.appState.lists)) badTargets.push(`${node.name || node.id} → 数据 ${key || '（空）'}`);
      if (action.type === 'addItemDialog' && action.validation?.nonEmpty === false) badActions.push(`${node.name || node.id}：新增类型缺少非空校验`);
    }
    if (action.type === 'saveData' && action.target && !pageIds.has(action.target)) badTargets.push(`${node.name || node.id} → ${action.target}`);
  });
  add('no-stub-toasts', '没有只弹「已点击」的占位交互', stubToasts.length === 0, stubToasts.slice(0, 5).join('；'));
  add('no-fake-business', '没有用成功/上线提示冒充业务', fakeBusiness.length === 0, fakeBusiness.slice(0, 5).join('；'));
  const placeholders = findPlaceholderInteractions(document);
  add('no-placeholder-interactions', '没有占位提示、原地跳转或失效跳转', placeholders.length === 0, placeholders.slice(0, 5).map(p => `${p.page ? p.page + '/' : ''}${p.label}：${p.reason}`).join('；'));
  add('nav-targets', '跳转与业务动作目标都存在', badTargets.length === 0 && badActions.length === 0, [...badTargets, ...badActions].slice(0, 6).join('；'));

  const rules = features?.rules || {};
  // 抽取概率 / 是否记住只属于带转盘或可增删选项列表的项目；普通项目不要求确认，也不显示这条检查。
  const needsRules = (Array.isArray(features?.plan?.rules) && features.plan.rules.length > 0) || hasOptionNodes(document);
  const rulesOk = !needsRules || (['equal', 'weighted'].includes(rules.probability) && typeof rules.remember === 'boolean');
  if (needsRules) add('rules-confirmed', '业务规则已确认（概率 / 是否记住）', rulesOk, rulesOk ? `概率：${rules.probability === 'weighted' ? '按权重' : '等概率'}；${rules.remember ? '记住选项' : '不记住'}` : '功能清单里还缺概率或持久化规则');

  const dataKeys = new Set(Object.keys(document?.appState?.lists || {}));
  const valuesKeys = new Set(Object.keys(document?.appState?.values || {}));
  const badBindings = [];
  walkPages(document, node => {
    const p = node.props || {};
    if (node.type === 'Input' && (!p.valueKey || !valuesKeys.has(p.valueKey))) badBindings.push(`${node.name || node.id} 输入框数据未初始化`);
    if ((node.type === 'List' || node.type === 'Wheel') && (!p.dataKey || !dataKeys.has(p.dataKey))) badBindings.push(`${node.name || node.id} 列表/转盘数据未初始化`);
  });
  add('data-state', '页面状态与数据绑定完整', badBindings.length === 0, badBindings.slice(0, 5).join('；'));

  const acceptance = features?.acceptance || {};
  const gateOn = Boolean(features?.applied) || featureGateApplies(document);
  const fresh = rec => Boolean(rec) && rec.passed === true && (revision === null || Number(rec.revision) === revision);
  const staleDetail = (rec, current) => revision !== null && Number(rec?.revision) !== revision
    ? `属于旧版本（rev ${rec?.revision ?? '未知'}，当前 rev ${revision}），文档已修改，请重新运行` : '';
  // 带验收步骤的项目需要「模拟器完整流程验收」；带开关/循环/步进的项目需要「交互回放」。
  // 纯交互项目（没有步骤型验收步骤）不再要求跑不存在的流程用例，由交互回放承担运行时验收。
  const stepsRequired = gateOn && ((Array.isArray(features?.plan?.acceptance?.steps) && features.plan.acceptance.steps.length > 0) || options(acceptance));
  const replayNeeded = gateOn && replayRequired(document);
  if (stepsRequired) {
    const rec = acceptance.preview;
    const detail = !rec ? '尚未运行模拟器完整流程验收'
      : rec.passed !== true ? (rec.summary || '验收未通过')
      : staleDetail(rec) || rec.summary || '';
    add('acceptance-preview', '模拟器完整流程验收通过', fresh(rec), detail);
  }
  if (replayNeeded) {
    const rec = features?.quality?.replay;
    const detail = !rec ? '尚未运行交互回放'
      : rec.passed !== true ? (rec.summary || '交互回放未通过')
      : staleDetail(rec) || rec.summary || '';
    add('acceptance-replay', '交互回放通过（开关 / 循环 / 步进真实点按生效）', fresh(rec), detail);
  }
  if (options(acceptance)) {
    add('acceptance-apk', '新导出 APK 完整流程验收通过', acceptance.apk?.passed === true, acceptance.apk?.summary || '尚未验收');
  }

  const structuralOk = checks.filter(c => !c.id.startsWith('acceptance-')).every(c => c.ok);
  const runtimeChecks = checks.filter(c => c.id.startsWith('acceptance-'));
  const runtimeOk = runtimeChecks.length ? runtimeChecks.every(c => c.ok) : false;
  // 分级展示：区分外观已还原、动作已绑定、业务已实现、验证通过，避免把界面能点当成功能已完成。
  let actionNodes = 0, boundNodes = 0;
  walkPages(document, node => {
    const actionable = node.action || node.type === 'Button' || ['Input', 'List', 'Wheel'].includes(node.type);
    if (!actionable) return;
    actionNodes++;
    if (node.action && !isFakeBusinessAction(node.action) && ALL_ACTIONS.includes(node.action.type)) boundNodes++;
  });
  const blockers = Array.isArray(features?.plan?.blocked) ? features.plan.blocked : [];
  return {
    passed: structuralOk && runtimeOk,
    structural: structuralOk,
    runtime: runtimeOk,
    checks,
    missing: { keyControls: missingKeys, stubToasts, fakeBusiness, badTargets: [...badTargets, ...badActions], badBindings },
    blockers,
    tiers: {
      appearanceRestored: pages.length > 0,
      actionBound: boundNodes, actionTotal: actionNodes,
      businessImplemented: structuralOk,
      verified: runtimeOk,
    },
  };
  function options(acc) { return acc && (acc.preview || acc.apk); }
}

// 只要页面里有原生功能控件或业务动作，导出 APK 前就需要完整流程验收。
export function featureGateApplies(doc) {
  if (doc?.features?.applied) return true;
  let found = false;
  const walk = n => {
    if (found || !n) return;
    if (['Input', 'List', 'Wheel'].includes(n.type)) { found = true; return; }
    if (n.action && ALL_ACTIONS.includes(n.action.type) && !['navigate', 'toast', 'count'].includes(n.action.type)) { found = true; return; }
    (n.children || []).forEach(walk);
  };
  (doc?.pages || []).forEach(pg => walk(pg.root));
  return found;
}

// 导出 APK 的质量门禁（阶段 4）：结构审计（含无占位交互）+ 必需的运行时验收（步骤验收 / 交互回放）全部通过才放行；
// 验收/回放记录必须属于当前 revision。调用方明确传入 skipAcceptance 才放行并标记 skipped。
export function exportGateDecision(document, { skipAcceptance = false, revision = null } = {}) {
  const applies = featureGateApplies(document);
  if (!applies) return { applies: false, blocked: false, skipped: false, audit: null, failed: [], error: '' };
  const audit = auditFeatureCompleteness(document, { revision });
  const required = audit.checks.filter(c => c.id === 'acceptance-preview' || c.id === 'acceptance-replay');
  const runtimeOk = required.every(c => c.ok);
  // APK 复验属于导出后的记录项，不参与导出前拦截。
  const failed = audit.checks.filter(c => !c.ok && c.id !== 'acceptance-apk');
  if (audit.structural && runtimeOk) return { applies: true, blocked: false, skipped: false, audit, failed: [], error: '' };
  if (skipAcceptance) return { applies: true, blocked: false, skipped: true, audit, failed, error: '' };
  const lines = failed.slice(0, 6).map(c => c.label + (c.detail ? '（' + c.detail + '）' : ''));
  return {
    applies: true, blocked: true, skipped: false, audit, failed,
    error: '交付质量检查还没通过，暂不能导出 APK：' + lines.join('；'),
  };
}

export function featurePlanSummary(plan) {
  const controls = Array.isArray(plan?.controls) ? plan.controls : [];
  const rules = Array.isArray(plan?.rules) ? plan.rules : [];
  return {
    controls: controls.map(c => ({
      pageId: c.pageId, nodeId: c.nodeId, label: c.label || c.name || c.nodeId,
      role: c.role, roleLabel: FEATURE_ROLES[c.role] || c.role, action: c.action || null,
      feedback: c.feedback || '', confidence: c.confidence ?? 0.8, decorative: c.role === 'decorative',
    })),
    rules: rules.map(r => ({
      id: r.id, title: r.title, question: r.question, why: r.why || '',
      defaultValue: r.defaultValue ?? r.options?.[0]?.value,
      options: Array.isArray(r.options) ? r.options : [],
    })),
    transforms: Array.isArray(plan?.transforms) ? plan.transforms.map(t => ({ kind: t.kind, pageId: t.pageId, label: t.kind === 'input' ? '原生输入框' : t.kind === 'list' ? '动态列表' : t.kind === 'wheel' ? '转盘组件' : '结果绑定' })) : [],
    acceptance: plan?.acceptance || { flowTitle: '', steps: [] },
  };
}

// 合并 AI 返回的功能清单与本地规则结果：AI 给出的有效内容优先，缺失或无效的部分用本地结果补齐，
// 保证任何情况下应用出来的页面都具备可运行的最小闭环（输入/列表/转盘/新增/删除/开始/保存）。
export function mergeFeaturePlan(inputAi, inputLocal, document) {
  const local = inputLocal || analyzeFeaturesLocal(document);
  const ai = inputAi && typeof inputAi === 'object' ? inputAi : {};
  const pages = new Map((document?.pages || []).map(pg => [pg.id, pg]));
  // 同名重复画板：跳转目标统一落到最先出现的规范页，避免 AI 指到重复页导致跳转看不到效果。
  const canonicalPageId = id => {
    const pg = pages.get(id);
    if (!pg) return id;
    const first = (document?.pages || []).find(item => String(item.name || '') === String(pg.name || ''));
    return first ? first.id : id;
  };
  const nodeExists = (pageId, nodeId) => {
    const page = pages.get(pageId);
    if (!page || typeof nodeId !== 'string') return false;
    let found = false;
    walkNodes(page.root, n => { if (n.id === nodeId) found = true; });
    return found;
  };
  const cleanStr = (v, max = 80) => String(v ?? '').trim().slice(0, max);

  const localState = normalizeAppState(local.state);
  const aiState = normalizeAppState(ai.state);
  const lists = { ...localState.lists };
  for (const [key, items] of Object.entries(aiState.lists)) {
   // 本地从设计稿静态行提取的选项更完整；只在本地没有该列表时才采用 AI 给的初始列表。
   if (!lists[key]?.length && items.length) lists[key] = items;
  }
  if (!Object.keys(lists).length) lists.options = [];
  const values = { ...localState.values };
  // AI 返回空字符串时不要覆盖本地规则从设计稿里提取到的初始值（如事件名称「今天吃什么」）。
  for (const [key, value] of Object.entries(aiState.values)) {
    if (value !== '' || !(key in values)) values[key] = value;
  }
  const state = { lists, values, result: aiState.result || localState.result || '' };

  const transforms = [];
  // 本地规则对 Figma 结构（要替换哪些静态行、压住输入框的静态文字等）更准确，先放本地转换；
  // AI 只补充本地没识别到的组件/页面，避免 AI 选错节点导致页面缺行或文字被替换。
  for (const tr of local.transforms || []) transforms.push(structuredClone(tr));
  const aiTransforms = Array.isArray(ai.transforms) ? ai.transforms : [];
  for (const raw of aiTransforms) {
    if (transforms.some(t => t.kind === raw?.kind && t.pageId === raw?.pageId)) continue;
    if (!raw || typeof raw !== 'object') continue;
    const kind = cleanStr(raw.kind, 20);
    if (!['input', 'list', 'wheel', 'bindText', 'hideNode', 'insertNode'].includes(kind)) continue;
    if (!pages.has(raw.pageId)) continue;
    const tr = structuredClone(raw);
    tr.kind = kind;
    if (kind === 'hideNode') {
      if (!nodeExists(tr.pageId, tr.nodeId)) continue;
      transforms.push(tr);
      continue;
    }
    if (kind === 'insertNode') {
      const node = tr.node;
      if (!node || typeof node !== 'object' || !ID_RE.test(String(node.id || '')) || nodeExists(tr.pageId, node.id)) continue;
      if (tr.beforeId !== undefined) {
        if (typeof tr.beforeId === 'string' && nodeExists(tr.pageId, tr.beforeId)) tr.beforeId = cleanStr(tr.beforeId, 80);
        else delete tr.beforeId;
      }
      transforms.push(tr);
      continue;
    }
    if (kind === 'list') {
      const rows = Array.isArray(tr.removeNodeIds) ? tr.removeNodeIds.filter(id => nodeExists(tr.pageId, id)) : [];
      if (!rows.length) continue;
      tr.removeNodeIds = rows;
      const props = tr.props && typeof tr.props === 'object' ? tr.props : {};
      const dataKey = KEY_RE.test(String(props.dataKey || '')) ? props.dataKey : 'options';
      if (!lists[dataKey]) lists[dataKey] = localState.lists[dataKey] || [];
      tr.props = { ...props, dataKey };
    } else if (kind === 'wheel') {
      if (!nodeExists(tr.pageId, tr.nodeId)) continue;
      const props = tr.props && typeof tr.props === 'object' ? tr.props : {};
      const dataKey = KEY_RE.test(String(props.dataKey || '')) ? props.dataKey : 'options';
      if (!lists[dataKey]) lists[dataKey] = localState.lists[dataKey] || [];
      tr.props = { ...props, dataKey };
    } else if (kind === 'input') {
      if (!nodeExists(tr.pageId, tr.nodeId)) continue;
      const props = tr.props && typeof tr.props === 'object' ? tr.props : {};
      const valueKey = KEY_RE.test(String(props.valueKey || '')) ? props.valueKey : 'value';
      if (!(valueKey in values)) values[valueKey] = String(props.initialValue ?? '');
      tr.props = { ...props, valueKey };
      tr.removeNodeIds = Array.isArray(tr.removeNodeIds) ? tr.removeNodeIds.filter(id => id !== tr.nodeId && nodeExists(tr.pageId, id)) : [];
    } else if (kind === 'bindText') {
      if (!nodeExists(tr.pageId, tr.nodeId)) continue;
      tr.textKey = KEY_RE.test(String(tr.textKey || '')) ? tr.textKey : 'result';
    }
    transforms.push(tr);
  }
  const wheelIds = new Set(transforms.filter(t => t.kind === 'wheel').map(t => t.nodeId));
  const fallbackWheel = [...wheelIds][0] || '';
  const listKeys = Object.keys(lists);

  const decorative = new Set();
  const aiControls = Array.isArray(ai.controls) ? ai.controls : [];
  for (const c of aiControls) {
    if (c && c.role === 'decorative' && typeof c.nodeId === 'string') decorative.add(c.nodeId);
  }

  const bindings = [];
  const seen = new Set();
  const blockedByNode = new Map();
  const pushBinding = (b, source) => {
    if (!b || !pages.has(b.pageId) || !nodeExists(b.pageId, b.nodeId)) return;
    if (seen.has(b.nodeId) || decorative.has(b.nodeId)) return;
    const action = b.action && typeof b.action === 'object' ? structuredClone(b.action) : null;
    if (!action || !ALL_ACTIONS.includes(action.type)) return;
    if (action.type === 'toast' && isFakeBusinessToast(action)) {
      // 任何来源（规则或 AI）的「成功/上线」占位提示都不能当成业务实现，转为明确的阻塞项。
      blockedByNode.set(b.nodeId, { pageId: b.pageId, nodeId: b.nodeId, label: cleanStr(b.label, 60) || cleanStr(b.action?.label, 60), role: cleanStr(b.role, 30) || 'toast', reason: '「'+cleanStr(action.message, 60)+'」只是提示文字，没有真实业务结果，已标记为阻塞。' });
      return;
    }
    if (action.type === 'navigate') {
      if (!pages.has(action.target)) return;
      action.target = canonicalPageId(String(action.target));
      if (!pages.has(action.target)) return;
    }
    if (action.type === 'spinWheel') {
      if (!wheelIds.has(action.target)) action.target = fallbackWheel;
      if (!action.target) return;
    }
    if (['addItemDialog', 'appendItem', 'removeItem'].includes(action.type)) {
      if (!listKeys.includes(action.target)) action.target = listKeys[0] || 'options';
      if (!lists[action.target]) lists[action.target] = [];
    }
    if (action.type === 'saveData' && action.target) {
      const mapped = canonicalPageId(String(action.target));
      if (pages.has(mapped)) action.target = mapped; else delete action.target;
    }
    if (action.type === 'addItemDialog') {
      action.validation = { ...(action.validation || {}), nonEmpty: true };
    }
    seen.add(b.nodeId);
    bindings.push({
      pageId: b.pageId, nodeId: b.nodeId, role: cleanStr(b.role, 20) || 'navigate',
      label: cleanStr(b.label, 40), action, feedback: cleanStr(b.feedback, 160),
      source,
    });
  };
  for (const b of Array.isArray(ai.bindings) ? ai.bindings : []) pushBinding(b, 'ai');
  for (const b of local.bindings || []) {
    if (seen.has(b.nodeId)) continue;
    // 同页同角色已有 AI 绑定时，保留 AI 的选择，不重复绑定本地备用节点；
    // 页面跳转（navigate）一个页面本来就有多个入口（底部导航/标签/卡片/返回），不按角色去重。
    // navigate 每页本来就有多个入口；toast 也允许同页多个（提示/按键/信息行），其余角色同页保留一个避免重复备用节点
    if (b.role !== 'navigate' && b.role !== 'toast' && bindings.some(existing => existing.pageId === b.pageId && existing.role === b.role)) continue;
    pushBinding(b, 'rules');
  }

  // 关键控件只认最终真的绑定了动作的节点、以及 Input/List/Wheel 数据组件；
  // AI 常把结果文字、装饰图层也写进 keyControls，这里不直接采信，避免交付检查误报「没有动作」。
  const actionable = new Set();
  for (const b of bindings) actionable.add(b.nodeId);
  for (const tr of transforms) if (tr.nodeId && tr.kind !== 'bindText') actionable.add(tr.nodeId);
  const nodeIdSet = new Set();
  walkPages(document, node => nodeIdSet.add(node.id));
  const keyControls = [];
  const listTransformIds = new Set(transforms.filter(t => t.kind === 'list').map(t => t.nodeId));
  const addKey = id => {
    // 列表节点由转换生成，分析时还不存在于文档里，但应用后就是真实关键控件。
    const exists = nodeIdSet.has(id) || listTransformIds.has(id);
    if (typeof id === 'string' && exists && actionable.has(id) && !decorative.has(id) && !keyControls.includes(id)) keyControls.push(id);
  };
  for (const b of bindings) addKey(b.nodeId);
  for (const tr of transforms) if (tr.kind !== 'bindText') addKey(tr.nodeId);
  for (const id of local.keyControls || []) addKey(id);

  const controls = [];
  const controlSeen = new Set();
  const addControl = (c) => {
    if (!c || !pages.has(c.pageId) || !nodeExists(c.pageId, c.nodeId) || controlSeen.has(c.nodeId)) return;
    controlSeen.add(c.nodeId);
    const binding = bindings.find(b => b.nodeId === c.nodeId);
    controls.push({
      pageId: c.pageId, nodeId: c.nodeId, type: c.type || '',
      name: cleanStr(c.name, 60), label: cleanStr(c.label || c.name || c.nodeId, 60),
      role: c.role || (binding ? binding.role : 'decorative'),
      action: c.action || binding?.action || null,
      feedback: cleanStr(c.feedback || binding?.feedback || '', 160),
      confidence: Number.isFinite(Number(c.confidence)) ? Math.max(0, Math.min(1, Number(c.confidence))) : 0.8,
    });
  };
  for (const c of aiControls) addControl(c);
  for (const b of bindings) addControl({ pageId: b.pageId, nodeId: b.nodeId, role: b.role, label: b.label, action: b.action, feedback: b.feedback });
  for (const tr of transforms) {
    if (tr.kind === 'input') addControl({ pageId: tr.pageId, nodeId: tr.nodeId, role: 'input', label: '原生输入框', feedback: '聚焦后弹出系统键盘，可输入与清空' });
    if (tr.kind === 'list') addControl({ pageId: tr.pageId, nodeId: tr.nodeId, role: 'list', label: '动态列表', feedback: '显示选项，可删除对应项' });
    if (tr.kind === 'wheel') addControl({ pageId: tr.pageId, nodeId: tr.nodeId, role: 'wheel', label: '转盘组件', feedback: '按选项绘制扇区并旋转' });
  }

  const knownRuleIds = new Set(['probability', 'remember']);
  // 抽取概率 / 记住选项只属于带转盘或可增删选项列表的项目；普通项目即使 AI 误返回也忽略。
  const needsOptionRules = (local.rules || []).length > 0 || transforms.some(t => t.kind === 'wheel' || t.kind === 'list') || hasOptionNodes(document);
  const aiRules = needsOptionRules ? (Array.isArray(ai.rules) ? ai.rules : []).filter(r => r && knownRuleIds.has(r.id)) : [];
  const mergedRules = aiRules.map(r => ({
    id: cleanStr(r.id, 30), title: cleanStr(r.title || r.id, 40), question: cleanStr(r.question, 120),
    why: cleanStr(r.why, 160), defaultValue: r.defaultValue ?? r.options?.[0]?.value,
    options: Array.isArray(r.options) ? r.options.slice(0, 4).map(o => ({
      value: o?.value ?? o, label: cleanStr(o?.label ?? o?.value ?? o, 30), desc: cleanStr(o?.desc, 120),
    })) : [],
  }));
  if (needsOptionRules) for (const localRule of local.rules || []) {
    if (!mergedRules.some(r => r.id === localRule.id)) mergedRules.push(localRule);
  }
  const rules = mergedRules;

  const localAcceptance = local.acceptance || { flowTitle: '', steps: [] };
  // 验收步骤由固定执行器驱动，节点 id 必须和最终绑定一致：用合并后的 bindings 刷新本地步骤里的控件 id。
  const acceptanceSteps = (localAcceptance.steps || []).map(step => {
    const copy = { ...step };
    const findRole = (role, pageId) => bindings.find(b => b.role === role && (!pageId || b.pageId === pageId));
    if (copy.type === 'add-dialog-blank' || copy.type === 'add-dialog') {
      const add = findRole('add', copy.pageId);
      if (add) copy.openNodeId = add.nodeId;
    }
    if (copy.type === 'spin') {
      const spin = findRole('spin', copy.pageId);
      if (spin) copy.nodeId = spin.nodeId;
    }
    if (copy.type === 'delete-item') {
      const editPageId = copy.pageId;
      const entry = bindings.find(b => b.role === 'navigate' && b.action?.type === 'navigate' && b.action?.target === editPageId);
      if (entry) copy.editEntryNodeId = entry.nodeId;
      const listTr = transforms.find(t => t.kind === 'list' && t.pageId === editPageId);
      if (listTr) copy.listNodeId = listTr.nodeId;
    }
    return copy;
  });
  const acceptance = {
    flowTitle: acceptanceSteps.length ? cleanStr(ai.acceptance?.flowTitle || localAcceptance.flowTitle, 60) : '',
    steps: acceptanceSteps,
  };

  const localVars = local.vars && typeof local.vars === 'object' && !Array.isArray(local.vars) ? local.vars : {};
  return {
    version: 1,
    source: 'ai',
    summary: cleanStr(ai.summary, 2000) || local.summary,
    confidence: Number.isFinite(Number(ai.confidence)) ? Math.max(0, Math.min(1, Number(ai.confidence))) : local.confidence,
    rules, state, transforms, bindings, keyControls, acceptance, controls,
    blocked: [...(Array.isArray(local.blocked) ? local.blocked : []), ...(Array.isArray(ai.blocked) ? ai.blocked : []), ...blockedByNode.values()]
      .filter((b, i, arr) => b && typeof b.nodeId === 'string' && pages.has(b.pageId) && nodeExists(b.pageId, b.nodeId)
        && arr.findIndex(o => o.pageId === b.pageId && o.nodeId === b.nodeId && o.role === b.role) === i)
      .slice(0, 200)
      .map(b => ({ pageId: b.pageId, nodeId: b.nodeId, label: cleanStr(b.label, 60), role: cleanStr(b.role, 30), reason: cleanStr(b.reason, 240) })),
    ...(Object.keys(localVars).length ? { vars: { ...localVars } } : {}),
    notes: Array.isArray(ai.notes) ? ai.notes.map(n => cleanStr(n, 200)).slice(0, 20) : [],
  };
}
