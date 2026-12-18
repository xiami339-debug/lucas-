// 通用交互规则识别与模板库（阶段 2）
// 目标：不依赖 AI、也不针对某个具体项目写死节点，从图层的命名、上下文文案、位置和结构里
// 识别常见的通用交互语义（开关、循环切换、数值步进、弹窗输入/确认、更多菜单、搜索筛选、返回栈），
// 并产出与原生运行时 FeatureRuntime.perform 兼容的动作（patch/toggle/cycle/adjust/prompt/openMenu/closeMenu/filter/back）。
//
// 所有产出的动作都尽量落到已有节点的文本/属性补丁上：运行时通过 overrides 即时改界面，不需要改模板代码。

export const INTERACTION_ACTIONS = ['patch', 'toggle', 'cycle', 'adjust', 'prompt', 'openMenu', 'closeMenu', 'filter', 'back'];

// 模板库清单：规则识别与后续 AI 绑定共用同一套动作模板；这里导出用于文档、调试与测试。
export const INTERACTION_TEMPLATES = [
  { id: 'powerToggle', name: '电源开关', actions: ['toggle'], description: '识别电源图标与卡内状态文案（已开启/已关闭），点击切换并更新状态文字。' },
  { id: 'tileToggle', name: '功能开关', actions: ['toggle'], description: '识别功能卡片/网格里的开关项（静音、扫风、摇头、睡眠、灯光等），同步切换对应取值文案。' },
  { id: 'tileCycle', name: '循环切换', actions: ['cycle'], description: '识别模式、风速、风向、定时、画质等取值项，点击在候选值之间循环并刷新展示。' },
  { id: 'stepper', name: '数值步进', actions: ['adjust'], description: '识别成对的加/减按钮与数值展示（温度、音量、频道、档位），按步长增减并受上下限约束。' },
  { id: 'pairedStepper', name: '配对步进', actions: ['adjust'], description: '识别同卡片内两个同样式图标按钮与「2/28」这类进度文案，作为上一个/下一个步进。' },
  { id: 'renamePrompt', name: '重命名弹窗', actions: ['prompt'], description: '识别昵称/资料/重命名入口，弹出输入框，确认后替换名称文案。' },
  { id: 'confirmPrompt', name: '确认弹窗', actions: ['prompt'], description: '识别退出登录、清除缓存等操作，弹出确认框并给出结果提示。' },
  { id: 'moreMenu', name: '更多菜单', actions: ['openMenu', 'closeMenu', 'prompt'], description: '识别卡片右上角「更多」按钮与隐藏菜单面板，展开菜单并把重命名/删除菜单项接到弹窗。' },
  { id: 'searchFilter', name: '搜索筛选', actions: ['input', 'filter'], description: '识别搜索框与搜索按钮，把搜索框换成原生输入框，按关键词筛选页面里的条目。' },
  { id: 'backStack', name: '返回栈', actions: ['back'], description: '返回按钮改为运行时返回栈动作，优先回到进入当前页的上一页，没有历史时回退到入口页。' },
  { id: 'remoteKeyBlocked', name: '遥控按键阻塞', actions: ['toast'], description: '遥控类页面里未绑定语义的图标按键缺少设备接口时标记阻塞，不伪造「已发送」。' },
  { id: 'visualState', name: '状态视觉联动', actions: ['toggle', 'cycle'], description: '开关/循环切换时同步更新磁贴底色、图标着色与取值文字颜色，选中态与关闭态使用页面主色与次级灰。' },
  { id: 'statusLine', name: '状态摘要联动', actions: ['toggle'], description: '电源类开关关闭时把状态摘要换成关机提示，开启时用当前模式/风速等变量拼出摘要模板。' },
  { id: 'infoRowBlocked', name: '设置行阻塞', actions: ['toast'], description: '个人中心/设置类页面里未接入页面的信息行标记阻塞，不伪造占位提示。' },
];

const MARK = '-ds-2eba-';
export const shortNodeId = id => {
  const s = String(id ?? '');
  const at = s.lastIndexOf(MARK);
  return at >= 0 ? s.slice(at + MARK.length) : s;
};

const num = value => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

const hashKey = (input, len = 4) => {
  let h = 2166136261;
  const s = String(input ?? '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36).padStart(len, '0').slice(0, len);
};

const cleanLabel = value => String(value ?? '')
  .replace(/^(function(?:\s+bg)?|icon|btn|button|group|label|value|name|status|state|card|pill|control|vertical|horizontal)\s+/i, '')
  .replace(/\s+(card|pill|group|control|button|icon|bg|label)$/i, '')
  .trim();

// 语义关键词表：顺序即优先级（左右/上下风向先于通用风向，备用电源先于电源）。
const KEYWORD_RULES = [
  { key: 'backup', label: '备用电源', kind: 'toggle', test: /备用电源|备用|backup/i },
  { key: 'leftright', label: '左右风向', kind: 'cycle', options: ['自动', '1档', '2档', '3档'], test: /左右风向|left.?right|horizontal.?wind/i },
  { key: 'updown', label: '上下风向', kind: 'cycle', options: ['自动', '1档', '2档', '3档'], test: /上下风向|up.?down|vertical.?wind/i },
  { key: 'power', label: '电源', kind: 'toggle', test: /电源|power/i },
  { key: 'mode', label: '模式', kind: 'cycle', options: ['制冷', '制热', '送风', '除湿', '自动'], test: /模式|(?<![a-z])mode(?!l)/i },
  { key: 'fan', label: '风速', kind: 'cycle', options: ['自动', '低', '中', '高'], test: /风速|风量|风力|(?<![a-z])fan(?![a-z])/i },
  { key: 'timer', label: '定时', kind: 'cycle', options: ['关闭', '1小时', '2小时', '4小时', '8小时'], test: /定时|timer/i },
  { key: 'mute', label: '静音', kind: 'toggle', test: /静音|mute/i },
  { key: 'swing', label: '扫风', kind: 'toggle', test: /扫风|sweep/i },
  { key: 'osc', label: '摇头', kind: 'toggle', test: /摇头|摇摆|oscillat/i },
  { key: 'turbo', label: '强劲', kind: 'toggle', test: /强劲|boost|turbo/i },
  { key: 'auxheat', label: '辅热', kind: 'toggle', test: /辅热|aux.?heat/i },
  { key: 'sleep', label: '睡眠', kind: 'toggle', test: /睡眠|sleep/i },
  { key: 'light', label: '灯光', kind: 'toggle', test: /灯光|light/i },
  { key: 'lock', label: '童锁', kind: 'toggle', test: /童锁|child.?lock/i },
  { key: 'picture', label: '画质', kind: 'cycle', options: ['标准', '鲜艳', '影院', '节能'], test: /画质|图像|picture/i },
];

// 数值步进的语义范围模板
const STEPPER_RULES = [
  { key: 'temp', label: '温度', test: /温度|temp/i, min: 16, max: 30, initial: 26, unit: '°C' },
  { key: 'volume', label: '音量', test: /音量|volume/i, min: 0, max: 30, initial: 15, unit: '' },
  { key: 'channel', label: '频道', test: /频道|channel/i, min: 0, max: 999, initial: 1, unit: '' },
  { key: 'model', label: '型号', test: /型号|model/i, min: 1, max: 28, initial: 1, unit: '' },
  { key: 'level', label: '档位', test: /档位|等级|level/i, min: 1, max: 10, initial: 1, unit: '' },
];

const OPTION_SETS = [
  ['制冷', '制热', '送风', '除湿', '自动'],
  ['自动', '低', '中', '高'],
  ['自动', '1档', '2档', '3档'],
  ['关闭', '1小时', '2小时', '4小时', '8小时'],
  ['标准', '鲜艳', '影院', '节能'],
  ['暖光', '自然光', '冷光'],
  ['低', '中', '高'],
];

const ON_RE = /^(开启|开|打开|已开启|已打开|已开机|on|true|是)$/i;
const OFF_RE = /^(关闭|关|已关闭|已关机|off|false|否)$/i;

function isBooleanWord(text) {
  const t = String(text ?? '').trim();
  return ON_RE.test(t) || OFF_RE.test(t) || /开启|关闭|开机|关机|打开/.test(t);
}

function detectOptionsByValue(text) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  return OPTION_SETS.find(set => set.includes(t)) || null;
}

function booleanPair(current) {
  const t = String(current ?? '').trim();
  if (/开启|打开|开机/.test(t)) {
    const off = t.replace(/开启/g, '关闭').replace(/打开/g, '关闭').replace(/开机/g, '关机');
    if (off !== t) return { on: t, off, isOn: true };
  }
  if (/关闭|关机/.test(t)) {
    const on = t.replace(/关闭/g, '开启').replace(/关机/g, '开机');
    if (on !== t) return { on, off: t, isOn: false };
  }
  if (/^开$/.test(t)) return { on: '开', off: '关', isOn: true };
  if (/^关$/.test(t)) return { on: '开', off: '关', isOn: false };
  if (/^(on|true)$/i.test(t)) return { on: '开启', off: '关闭', isOn: true };
  if (/^(off|false)$/i.test(t)) return { on: '开启', off: '关闭', isOn: false };
  return { on: '开启', off: '关闭', isOn: false };
}

function matchKeyword(text) {
  const s = String(text ?? '');
  if (!s) return null;
  return KEYWORD_RULES.find(rule => rule.test.test(s)) || null;
}

// ---------- 页面索引（绝对坐标 + 子树遍历） ----------
function indexPage(page) {
  const entries = [];
  const byId = new Map();
  const walk = (node, parent, parentX, parentY, depth) => {
    if (!node || typeof node !== 'object') return;
    const p = node.props || {};
    const x = parentX + num(p.x);
    const y = parentY + num(p.y);
    const w = num(p.width);
    const h = num(p.height);
    const entry = {
      node, parent, depth,
      absX: x, absY: y, w, h,
      cx: x + (w > 0 ? w / 2 : 0), cy: y + (h > 0 ? h / 2 : 0),
      children: [],
    };
    entries.push(entry);
    byId.set(node.id, entry);
    if (parent) parent.children.push(entry);
    for (const child of node.children || []) walk(child, entry, x, y, depth + 1);
  };
  walk(page.root, null, 0, 0, 0);
  const texts = entries.filter(e => e.node.type === 'Text' && String(e.node.text ?? '').trim());
  return { page, entries, byId, texts };
}

const subtree = entry => {
  const out = [];
  const stack = [entry];
  while (stack.length) {
    const cur = stack.pop();
    out.push(cur);
    for (let i = cur.children.length - 1; i >= 0; i--) stack.push(cur.children[i]);
  }
  return out;
};

const textsIn = entry => subtree(entry).filter(e => e.node.type === 'Text' && String(e.node.text ?? '').trim());

const textJoin = entry => textsIn(entry).map(e => String(e.node.text).trim()).join(' ');

const namesIn = entry => subtree(entry).map(e => String(e.node.name ?? '')).filter(Boolean).join(' ');

const isDescendant = (ancestor, entry) => {
  let cur = entry;
  while (cur) {
    if (cur === ancestor) return true;
    cur = cur.parent;
  }
  return false;
};

const isIconTile = entry => {
  if (!['Column', 'Row', 'Card', 'Button'].includes(entry.node.type)) return false;
  if (entry.w < 18 || entry.h < 18 || entry.w > 110 || entry.h > 110) return false;
  return textsIn(entry).length === 0;
};

const isPlusName = s => /(^|[^a-z])(plus|increase|increment|加号|增加|调高|增大|调大|加)([^a-z]|$)/i.test(s) || /^\+$/.test(String(s).trim());
const isMinusName = s => /(^|[^a-z])(minus|subtract|decrease|decrement|减号|减少|调低|减小|调小|减)([^a-z]|$)/i.test(s) || /^-$/.test(String(s).trim());

const clickRow = entry => {
  let row = entry;
  let p = entry.parent;
  while (p && p.parent && p.node.type !== 'Text' && p.w > 0 && p.w <= 400 && p.h <= 90 && p.h >= 20) {
    row = p;
    p = p.parent;
  }
  return row;
};

// ---------- 规则实现 ----------
function createContext(document, options) {
  const addBinding = options?.addBinding;
  const isTakenNode = options?.isTaken || (() => false);
  const transforms = [];
  const controls = [];
  const keyControls = [];
  const blocked = [];
  const vars = {};
  const stateValues = {};
  const stats = { toggle: 0, cycle: 0, adjust: 0, prompt: 0, menu: 0, filter: 0, toast: 0 };
  const usedKeys = new Set();
  const created = [];
  const varMeta = {};
  let prefix = 'p';
  let scrimInsertedFor = new Set();
  let hiddenPanelIds = new Set();

  return {
    transforms, controls, keyControls, blocked, vars, stateValues, stats, created, varMeta,
    isTaken(node) {
      return isTakenNode(node);
    },
    bind(page, node, role, label, action, feedback, confidence = 0.82) {
      // toast 属于既有功能动作（FEATURE_ACTIONS），这里一并放行，供按键/信息行提示复用
      if (!node || !action || (!INTERACTION_ACTIONS.includes(action.type) && action.type !== 'toast')) return false;
      if (isTakenNode(node)) return false;
      addBinding(page, node, role, label, action, { feedback, confidence });
      if (stats[role] !== undefined) stats[role]++;
      created.push({ page, node, role, label, action });
      return true;
    },
    // 缺接口、缺规则或运行时能力不支持时登记阻塞，绝不绑定「操作成功」类提示来冒充业务已实现。
    block(page, node, role, label, reason) {
      if (!node || isTakenNode(node)) return false;
      if (blocked.some(item => item.pageId === page.id && item.nodeId === node.id && item.role === role)) return false;
      blocked.push({ pageId: page.id, nodeId: node.id, label: String(label || node.name || node.id).slice(0, 60), role: String(role || '').slice(0, 30), reason: String(reason || '').slice(0, 240) });
      return true;
    },
    usePrefix(page) {
      prefix = 'p' + hashKey(page.id, 4);
    },
    uniqueKey(base) {
      let key = `${prefix}_${base}`.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 38);
      let i = 2;
      while (usedKeys.has(key)) key = `${prefix}_${base}${i++}`.slice(0, 40);
      usedKeys.add(key);
      return key;
    },
    seedVar(key, value, meta) {
      if (key && value !== undefined && value !== null && String(value) !== '') vars[key] = String(value);
      if (key && meta) varMeta[key] = meta;
    },
    markScrim(pageId) { scrimInsertedFor.add(pageId); },
    hasScrim(pageId) { return scrimInsertedFor.has(pageId); },
    markHiddenPanel(nodeId) {
      if (hiddenPanelIds.has(nodeId)) return false;
      hiddenPanelIds.add(nodeId);
      return true;
    },
  };
}

function findValueText(idx, kw, tile) {
  const candidates = [];
  for (const e of idx.texts) {
    if (e === tile || isDescendant(tile, e)) continue;
    const name = String(e.node.name ?? '').trim();
    const text = String(e.node.text ?? '').trim();
    if (!text) continue;
    if (text === kw.label || text === kw.key) continue;
    let matched = false;
    if (name && (name.includes(kw.label) || new RegExp(kw.key, 'i').test(name))) matched = true;
    if (kw.key === 'power' && /status|状态/i.test(name)) matched = true;
    if (!matched) continue;
    if (kw.kind === 'toggle' && !isBooleanWord(text)) continue;
    let score = 0;
    if (/^(value|status|state)/i.test(name) || /值|状态|当前/.test(name)) score += 6;
    if (/^(name|label|title)/i.test(name)) score -= 4;
    score -= Math.hypot(e.cx - tile.cx, e.cy - tile.cy) / 80;
    candidates.push({ e, score });
  }
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  return best && best.score >= -2 ? best.e : null;
}

function tileToggleAction(ctx, kw, valueEntry) {
  const current = valueEntry ? String(valueEntry.node.text ?? '').trim() : '';
  const pair = booleanPair(current);
  const key = ctx.uniqueKey(kw.key);
  const patchFor = text => (valueEntry ? { [shortNodeId(valueEntry.node.id)]: { text } } : {});
  const messageFor = (text, suffix) => {
    if (kw.key === 'power' && valueEntry) return text;
    if (kw.key === 'backup' && valueEntry) return text;
    return `${kw.label}${suffix}`;
  };
  return {
    type: 'toggle',
    key,
    initial: pair.isOn ? 'on' : 'off',
    states: {
      on: { patch: patchFor(pair.on), message: messageFor(pair.on, '已开启') },
      off: { patch: patchFor(pair.off), message: messageFor(pair.off, '已关闭') },
    },
  };
}

function tileCycleAction(ctx, kw, valueEntry, options) {
  const current = valueEntry ? String(valueEntry.node.text ?? '').trim() : '';
  let steps = (options || kw.options || []).slice();
  const detected = detectOptionsByValue(current);
  if (current && !steps.includes(current)) {
    if (detected) steps = detected.slice();
    else steps = [current, ...steps];
  }
  if (steps.length < 2) return null;
  const key = ctx.uniqueKey(kw.key);
  ctx.seedVar(key, current || steps[0], { label: kw.label, kind: 'cycle' });
  const patch = value => (valueEntry ? { [shortNodeId(valueEntry.node.id)]: { text: value } } : {});
  return {
    type: 'cycle',
    key,
    steps: steps.map(value => ({ value, patch: patch(value), message: `${kw.label}：${value}` })),
  };
}

function inferTiles(ctx, idx) {
  const matchedTiles = [];
  for (const tile of idx.entries) {
    if (!isIconTile(tile)) continue;
    if (ctx.isTaken(tile.node)) continue;
    // 图标按钮的内层装饰（Power orange / Power icon / Function bg 等）同样匹配关键词，只认最外层按钮容器。
    if (matchedTiles.some(outer => outer !== tile && isDescendant(outer, tile))) continue;
    const kw = matchKeyword(namesIn(tile) + ' ' + String(tile.node.name ?? ''));
    if (!kw) continue;
    const valueEntry = findValueText(idx, kw, tile);
    const current = valueEntry ? String(valueEntry.node.text ?? '').trim() : '';
    let kind = kw.kind;
    if (!kind) {
      if (isBooleanWord(current)) kind = 'toggle';
      else if (detectOptionsByValue(current)) kind = 'cycle';
      else continue;
    }
    if (kind === 'toggle') {
      if (valueEntry && current && !isBooleanWord(current)) continue;
      const action = tileToggleAction(ctx, kw, valueEntry);
      const label = kw.label;
      if (ctx.bind(idx.page, tile.node, 'toggle', label, action, valueEntry ? `点按切换${label}并更新「${current}」` : `点按切换${label}开关状态`, 0.84)) matchedTiles.push(tile);
    } else if (kind === 'cycle') {
      const options = kw.options || detectOptionsByValue(current);
      if (!options || options.length < 2) continue;
      if (valueEntry && current && !options.includes(current) && !detectOptionsByValue(current)) continue;
      const action = tileCycleAction(ctx, kw, valueEntry, options);
      if (!action) continue;
      if (ctx.bind(idx.page, tile.node, 'cycle', kw.label, action, `点按循环切换${kw.label}（${action.steps.map(s => s.value).join('/')}）`, 0.83)) matchedTiles.push(tile);
    }
  }
}

function numericValueText(parent) {
  const texts = textsIn(parent).filter(e => /^-?\d+(\.\d+)?$/.test(String(e.node.text ?? '').trim()));
  if (!texts.length) return null;
  texts.sort((a, b) => {
    const score = e => (/value|temp|num|current/i.test(String(e.node.name ?? '')) || /值|数字/.test(String(e.node.name ?? '')) ? 2 : 0);
    return score(b) - score(a);
  });
  return texts[0];
}

function findProgress(idx) {
  for (const e of idx.texts) {
    const text = String(e.node.text ?? '').trim();
    if (!/型号|档位|频道|进度|第|匹配/.test(text)) continue;
    const m = text.match(/(\d+)\s*\/\s*(\d+)/);
    if (m) {
      const a = Number(m[1]), b = Number(m[2]);
      if (Number.isFinite(a) && Number.isFinite(b) && b > 0 && a >= 0 && a <= b + 1) return { entry: e, current: a, total: b, text };
    }
  }
  return null;
}

function stepperAction(rule, delta, key, { targetEntry, initial, min, max, label }) {
  const suffix = rule.unit || '';
  const display = label || rule.label;
  return {
    type: 'adjust',
    key,
    delta,
    target: targetEntry ? shortNodeId(targetEntry.node.id) : '',
    initial,
    prefix: '',
    suffix: '',
    min,
    max,
    message: `${display} {value}${suffix}`,
    minMessage: `已是最低${display} ${min}${suffix}`,
    maxMessage: `已是最高${display} ${max}${suffix}`,
  };
}

function inferSteppers(ctx, idx) {
  const handledParents = new Set();
  for (const parent of idx.entries) {
    const tiles = parent.children.filter(e => isIconTile(e) && !ctx.isTaken(e.node));
    if (tiles.length < 2) continue;
    const plusTiles = tiles.filter(e => isPlusName(namesIn(e)));
    const minusTiles = tiles.filter(e => isMinusName(namesIn(e)));
    if (plusTiles.length === 1 && minusTiles.length === 1) {
      handledParents.add(parent);
      const valueEntry = numericValueText(parent);
      let contextText = `${parent.node.name ?? ''} ${textJoin(parent)}`;
      let rule = STEPPER_RULES.find(r => r.test.test(contextText));
      let progress = null;
      if (!rule) {
        progress = findProgress(idx);
        if (!progress) continue;
        rule = STEPPER_RULES.find(r => r.test.test(progress.text)) || STEPPER_RULES.find(r => r.key === 'model');
      }
      let min = rule.min, max = rule.max;
      if (!valueEntry && !progress) progress = findProgress(idx);
      if (!valueEntry && progress) {
        min = rule.min;
        max = Math.max(progress.total, rule.min + 1);
      }
      let initial = rule.initial;
      if (valueEntry) {
        const parsed = Number(String(valueEntry.node.text).trim());
        if (Number.isFinite(parsed)) initial = parsed;
      } else if (progress) {
        initial = Math.max(min, Math.min(max, progress.current));
      }
      const key = ctx.uniqueKey(rule.key);
      const make = delta => stepperAction(rule, delta, key, { targetEntry: valueEntry, initial, min, max });
      const feedback = valueEntry ? `点按${rule.label}按 1 步进并更新数值` : `点按${rule.label}按 1 步进并提示当前值`;
      ctx.bind(idx.page, minusTiles[0].node, 'adjust', `${rule.label} 减小`, make(-1), feedback, 0.85);
      ctx.bind(idx.page, plusTiles[0].node, 'adjust', `${rule.label} 增大`, make(1), feedback, 0.85);
      continue;
    }
    // 配对步进：同一容器里两个同样式图标按钮 + 页面有「型号 2/28」这类进度文案
    if (tiles.length === 2 && !plusTiles.length && !minusTiles.length) {
      const [a, b] = tiles;
      const sameSize = Math.abs(a.w - b.w) <= 6 && Math.abs(a.h - b.h) <= 6;
      const spreadX = Math.abs(a.absX - b.absX) >= 20;
      if (!sameSize || !spreadX) continue;
      const progress = findProgress(idx);
      if (!progress) continue;
      const rule = STEPPER_RULES.find(r => r.test.test(progress.text + ' ' + String(parent.node.name ?? '') + ' ' + textJoin(parent)));
      if (!rule) continue;
      handledParents.add(parent);
      const left = a.absX <= b.absX ? a : b;
      const right = left === a ? b : a;
      const min = rule.min;
      const max = Math.max(progress.total, rule.min + 1);
      const initial = Math.max(min, Math.min(max, progress.current));
      const key = ctx.uniqueKey(rule.key);
      const make = delta => stepperAction(rule, delta, key, { targetEntry: null, initial, min, max });
      ctx.bind(idx.page, left.node, 'adjust', `${rule.label} 上一个`, make(-1), `点按${rule.label}按 1 步进并提示当前值`, 0.78);
      ctx.bind(idx.page, right.node, 'adjust', `${rule.label} 下一个`, make(1), `点按${rule.label}按 1 步进并提示当前值`, 0.78);
    }
  }
  return handledParents;
}

// ---- 更多菜单 ----
function findMenuPanels(ctx, idx) {
  const out = [];
  for (const e of idx.entries) {
    if (e.parent === null) continue;
    if (!['Column', 'Row', 'Card'].includes(e.node.type)) continue;
    if (e.w < 90 || e.w > 220 || e.h < 50 || e.h > 240) continue;
    if (String(e.node.props?.layout ?? '') !== 'absolute' && e.depth <= 1) continue;
    const texts = textsIn(e);
    if (texts.length < 2 || texts.length > 5) continue;
    const allShort = texts.every(t => {
      const s = String(t.node.text ?? '').trim();
      return s.length >= 2 && s.length <= 8;
    });
    if (!allShort) continue;
    const actionLike = texts.filter(t => /重命名|改名|删除|移除|编辑|复制|分享|取消|置顶|收藏/.test(String(t.node.text ?? ''))).length;
    if (actionLike < 2) continue;
    if (subtree(e).some(x => x.node.action)) continue;
    out.push(e);
  }
  return out;
}

function menuRowEntry(textEntry, panelEntry) {
  let row = textEntry;
  while (row.parent && row.parent !== panelEntry) row = row.parent;
  return row;
}

function inferMenus(ctx, idx) {
  const page = idx.page;
  const panels = findMenuPanels(ctx, idx);
  const panelSet = new Set(panels);
  if (!panels.length) return panelSet;
  const triggers = idx.entries.filter(e => {
    const name = String(e.node.name ?? '').trim();
    if (!/(^|[^a-z])more.?menu([^a-z]|$)|更多操作|^更多$/i.test(name)) return false;
    if (ctx.isTaken(e.node)) return false;
    return !panels.some(p => p === e || isDescendant(p, e));
  });
  if (!triggers.length) return panelSet;
  const panel = panels[0];
  const rows = [];
  for (const t of textsIn(panel)) {
    const text = String(t.node.text ?? '').trim();
    if (!text || text.length > 8) continue;
    const row = menuRowEntry(t, panel);
    if (!rows.some(r => r.row === row)) rows.push({ row, text });
  }
  // 面板初始隐藏 + 插入点击空白关闭的遮罩（遮罩自带 closeMenu 动作）
  if (ctx.markHiddenPanel(panel.node.id)) {
    ctx.transforms.push({ kind: 'hideNode', pageId: page.id, nodeId: panel.node.id });
  }
  let scrimId = `${page.id}-menu-scrim`;
  if (!ctx.hasScrim(page.id)) {
    const pageW = num(page.root.props?.width) > 0 ? Math.round(num(page.root.props?.width)) : 393;
    const pageH = num(page.root.props?.height) > 0 ? Math.round(num(page.root.props?.height)) : 984;
    ctx.markScrim(page.id);
    ctx.transforms.push({
      kind: 'insertNode', pageId: page.id, beforeId: panel.node.id,
      node: {
        id: scrimId, type: 'Column', name: 'Menu scrim', text: '',
        props: { x: 0, y: 0, width: pageW, height: pageH, background: '#66000000', layout: 'absolute', visible: false },
        children: [],
        action: { type: 'closeMenu' },
      },
    });
  }
  for (const trigger of triggers) {
    let card = trigger.parent;
    while (card && !(card.w >= 200 && card.h >= 60)) card = card.parent;
    if (!card || card.parent === null) card = trigger.parent;
    if (!card) continue;
    const cardTexts = textsIn(card);
    const nameEntry = cardTexts.find(e => /device.?name|^name|设备名|名称|标题/i.test(String(e.node.name ?? '').trim()) && String(e.node.text ?? '').trim())
      || cardTexts.find(e => { const len = String(e.node.text ?? '').trim().length; return len >= 1 && len <= 20; });
    if (!nameEntry) continue;
    const label = String(nameEntry.node.text ?? '').trim().slice(0, 20);
    // 靠近屏幕底部（可视高度约 屏宽×2.08，设计稿高度常为 984 大于可视区域）的触发点改为向上展开，避免菜单被底部裁掉
    const pageW = num(page.root.props?.width) > 0 ? num(page.root.props?.width) : 393;
    const pageH = num(page.root.props?.height) > 0 ? num(page.root.props?.height) : 984;
    const visibleH = Math.min(pageH, Math.round(pageW * 2.08));
    const menuH = Math.round(panel.h);
    const offsetY = num(card.absY) + 70 + menuH > visibleH ? -(menuH + 8) : 70;
    const action = {
      type: 'openMenu',
      menu: shortNodeId(panel.node.id),
      anchor: shortNodeId(card.node.id),
      width: Math.round(panel.w),
      height: menuH,
      offsetY,
      marginX: 26,
      scrim: scrimId,
      labelFrom: shortNodeId(nameEntry.node.id),
      vars: {
        menu_card: shortNodeId(card.node.id),
        menu_name: shortNodeId(nameEntry.node.id),
        menu_label: label,
      },
    };
    ctx.bind(page, trigger.node, 'menu', '更多操作', action, '点击后在卡片旁展开操作菜单', 0.8);
  }
  for (const item of rows) {
    const text = item.text;
    if (/重命名|改名|编辑名称|修改名称|编辑/.test(text)) {
      const action = {
        type: 'prompt', mode: 'input', title: '重命名', confirmText: '保存', cancelText: '取消',
        message: '请输入新的名称', initialVar: 'menu_label', placeholder: '请输入名称', maxLength: 12,
        patch: { '{menu_name}': { text: '{text}' } },
        setVars: { menu_label: '{text}' },
        toast: '已重命名为「{text}」',
      };
      ctx.bind(page, item.row.node, 'prompt', text, action, '打开输入弹窗，保存后更新名称', 0.8);
    } else if (/删除|移除/.test(text)) {
      const action = {
        type: 'prompt', mode: 'confirm', title: text, confirmText: '删除', cancelText: '取消',
        message: '确定要删除「{menu_label}」吗？',
        patch: { '{menu_card}': { props: { visible: false } } },
        toast: '已移除「{menu_label}」',
      };
      ctx.bind(page, item.row.node, 'prompt', text, action, '打开确认弹窗，确认后移除对应卡片', 0.8);
    }
  }
  return panelSet;
}

// ---- 弹窗（重命名 / 确认） ----
function renamePromptAction(current, targetEntry, title = '修改昵称') {
  const patch = targetEntry ? { [shortNodeId(targetEntry.node.id)]: { text: '{text}' } } : {};
  return {
    type: 'prompt', mode: 'input', title, confirmText: '保存', cancelText: '取消',
    message: '请输入新的名称', initial: current || '', placeholder: '请输入名称', maxLength: 12,
    patch, toast: '已重命名为「{text}」',
  };
}

function inferPrompts(ctx, idx, excludedPanels) {
  const page = idx.page;
  const skip = entry => [...excludedPanels].some(p => isDescendant(p, entry));
  const profileTarget = idx.texts.find(e => /user ?name|昵称|用户名|nickname/i.test(String(e.node.name ?? ''))) || null;
  const confirmRe = /^(退出登录|退出账号|注销|注销账号|删除账号|退出当前账号|退出)$/;

  for (const entry of idx.texts) {
    if (ctx.isTaken(entry.node)) continue;
    if (skip(entry)) continue;
    const text = String(entry.node.text ?? '').trim();
    if (!text) continue;
    const row = clickRow(entry);
    if (confirmRe.test(text)) {
      if (ctx.isTaken(row.node)) continue;
      const isExit = /退出|注销/.test(text);
      const action = {
        type: 'prompt', mode: 'confirm', title: text, confirmText: isExit ? '退出' : '确定', cancelText: '取消',
        message: `确定要${text}吗？`, toast: isExit ? '已退出登录' : `已${text}`,
      };
      ctx.bind(page, row.node, 'prompt', text, action, '点击弹出确认框，确认后执行', 0.8);
      continue;
    }
    if (/^(清除缓存|清理缓存|清除数据|清理垃圾)$/.test(text)) {
      if (ctx.isTaken(row.node)) continue;
      const sizeEntry = textsIn(row.parent || row).find(e => e !== entry && /^[\d.]+\s*[KMGT]?B?$/i.test(String(e.node.text ?? '').trim()));
      const action = {
        type: 'prompt', mode: 'confirm', title: text, confirmText: '清除', cancelText: '取消',
        message: `确定要${text}吗？`,
        ...(sizeEntry ? { patch: { [shortNodeId(sizeEntry.node.id)]: { text: '0MB' } } } : {}),
        toast: '缓存已清理',
      };
      ctx.bind(page, row.node, 'prompt', text, action, '点击弹出确认框，确认后清空', 0.78);
      continue;
    }
    if (profileTarget && /^(个人资料|修改昵称|修改名称|编辑资料|重命名|改名|编辑名称)$/.test(text)) {
      if (ctx.isTaken(row.node)) continue;
      const action = renamePromptAction(String(profileTarget.node.text ?? '').trim(), profileTarget, text === '个人资料' ? '修改昵称' : text);
      const target = text === '个人资料' ? row : entry;
      ctx.bind(page, target.node, 'prompt', text === '个人资料' ? '修改昵称' : text, action, '点击弹出输入框，保存后更新昵称', 0.8);
    }
  }
  if (profileTarget && !ctx.isTaken(profileTarget.node) && !skip(profileTarget)) {
    const row = clickRow(profileTarget);
    const target = ctx.isTaken(row.node) ? profileTarget : row;
    if (!ctx.isTaken(target.node)) {
      const action = renamePromptAction(String(profileTarget.node.text ?? '').trim(), profileTarget, '修改昵称');
      ctx.bind(page, target.node, 'prompt', '修改昵称', action, '点击弹出输入框，保存后更新昵称', 0.8);
    }
  }
}

// ---- 搜索筛选 ----
function inferFilter(ctx, idx) {
  const page = idx.page;
  const field = idx.entries.find(e => {
    const name = String(e.node.name ?? '');
    return /搜索框|搜索输入|search.?field|search.?box|search.?input|search.?bar/i.test(name)
      && e.w >= 80 && e.w <= 420 && e.h >= 24 && e.h <= 90
      && !ctx.isTaken(e.node) && e.node.type !== 'Text';
  });
  if (!field) return;
  const button = idx.entries.find(e => {
    const name = String(e.node.name ?? '');
    return /search.?button|搜索按钮|search.?btn/i.test(name) && e.w >= 26 && e.h >= 20 && !ctx.isTaken(e.node);
  }) || (() => {
    const hit = idx.texts.find(e => /^(搜索|查找|筛选)$/.test(String(e.node.text ?? '').trim()) && !ctx.isTaken(e.node));
    return hit ? clickRow(hit) : null;
  })();
  if (!button || ctx.isTaken(button.node)) return;

  // 占位文案通常覆盖在搜索框区域内（同组兄弟文本或框内子文本），识别后移除静态文本、改为 Input 的 placeholder。
  const placeholderCands = idx.texts.filter(e => {
    if (e === field || isDescendant(field, e)) return false;
    if (button && (e === button || isDescendant(button, e))) return false;
    if (e.absX < field.absX - 4 || e.absX > field.absX + field.w) return false;
    if (e.absY < field.absY - 6 || e.absY > field.absY + field.h) return false;
    const t = String(e.node.text ?? '').trim();
    return t.length > 0 && t.length <= 12;
  }).sort((a, b) => Math.hypot(a.cx - field.cx, a.cy - field.cy) - Math.hypot(b.cx - field.cx, b.cy - field.cy));
  const placeholderEntry = placeholderCands[0] || null;
  const placeholder = placeholderEntry ? String(placeholderEntry.node.text).trim() : '搜索';
  const removeIds = placeholderCands.map(e => e.node.id);
  // 若搜索图标叠在输入框左侧，给原生输入框留出左侧内边距，避免文字压住图标。
  const groupEntry = field.parent;
  const iconEntry = groupEntry ? groupEntry.children.find(e => e !== field && e.node.type !== 'Text'
    && /icon|图标/i.test(String(e.node.name ?? ''))
    && e.absX >= field.absX - 4 && e.absX + e.w <= field.absX + field.w * 0.5
    && e.absY >= field.absY - 4 && e.absY + e.h <= field.absY + field.h + 4) : null;
  const paddingX = iconEntry ? Math.min(48, Math.round(iconEntry.w + 12)) : 12;
  const valueKey = `${'p' + hashKey(page.id, 4)}_q`.slice(0, 40);
  ctx.stateValues[valueKey] = '';
  ctx.transforms.push({
    kind: 'input', pageId: page.id, nodeId: field.node.id, removeNodeIds: removeIds,
    props: {
      valueKey, initialValue: '', placeholder, maxLength: 30, clearable: true,
      background: field.node.props?.background || '#F7F7F9', borderWidth: 1, borderColor: '#E5E6EB',
      radius: Math.min(24, num(field.node.props?.radius) || Math.round(field.h / 2)),
      color: '#111318', fontSize: Math.max(12, Math.min(20, Math.round(field.h * 0.42))),
      fontWeight: 400, paddingX, paddingY: 0, align: 'start', valign: 'center',
    },
  });
  ctx.controls.push({ pageId: page.id, nodeId: field.node.id, type: 'Input', name: field.node.name, label: '搜索输入框', role: 'input', feedback: '输入关键词', confidence: 0.86 });
  ctx.keyControls.push(field.node.id);

  // 搜索框下方的条目容器（品牌卡片 / 品牌列表行 / 设备卡片）
  const candidates = idx.entries.filter(e => {
    if (!['Column', 'Row', 'Card'].includes(e.node.type)) return false;
    if (e === field || isDescendant(field, e) || isDescendant(e, field)) return false;
    if (e.absY < field.absY + field.h + 4) return false;
    if (e.w < 60 || e.w > 392 || e.h < 24 || e.h > 140) return false;
    if (ctx.isTaken(e.node)) return false;
    const texts = textsIn(e);
    if (!texts.length) return false;
    const joined = texts.map(t => String(t.node.text ?? '').trim()).join(' ').trim();
    if (joined.length > 24) return false;
    return true;
  });
  const outermost = candidates.filter(e => !candidates.some(other => other !== e && isDescendant(other, e)));
  const items = {};
  for (const e of outermost) {
    const text = textsIn(e).map(t => String(t.node.text ?? '').trim()).join(' ');
    const keywords = `${text} ${String(e.node.name ?? '')}`.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!text) continue;
    items[shortNodeId(e.node.id)] = keywords;
  }
  if (!Object.keys(items).length) return;
  const action = { type: 'filter', inputKey: valueKey, items, empty: '' };
  ctx.bind(page, button.node, 'filter', '搜索', action, `按关键词筛选下方 ${Object.keys(items).length} 个条目`, 0.84);
}

// ---- 遥控类页面的按键提示 ----
function inferRemoteToasts(ctx, idx) {
  const page = idx.page;
  if (!/遥控|remote|控制/i.test(String(page.name ?? ''))) return;
  const pageBound = new Set();
  for (const c of ctx.created) if (c.page.id === page.id) pageBound.add(c.node.id);
  const isRelatedBound = entry => {
    // 自身、祖先、后代里有已绑定节点（含外部已有动作）都跳过，避免给磁贴内层装饰重复绑提示
    for (let cur = entry; cur; cur = cur.parent) {
      if (ctx.isTaken(cur.node) || pageBound.has(cur.node.id)) return true;
    }
    return subtree(entry).some(s => s !== entry && (ctx.isTaken(s.node) || pageBound.has(s.node.id)));
  };
  const picked = [];
  for (const tile of idx.entries) {
    if (!isIconTile(tile) || isRelatedBound(tile)) continue;
    if (tile.w < 40 || tile.h < 40) continue;
    // 方向键（D-pad 上/下/左/右）通常没有独立标签，不能用中间的「确定」文案当成按键名
    let inDpad = false;
    for (let cur = tile; cur; cur = cur.parent) if (/d.?pad|方向|arrow/i.test(String(cur.node.name ?? ''))) { inDpad = true; break; }
    if (inDpad) continue;
    let best = null;
    for (const e of idx.texts) {
      if (isDescendant(tile, e)) continue;
      const text = String(e.node.text ?? '').trim();
      if (!/^[\u4e00-\u9fa5A-Za-z0-9]{2,4}$/.test(text)) continue;
      if (!/^[\u4e00-\u9fa5]{2,4}$/.test(text) && !/^(OK|ok|确定|返回|菜单|主页|电源|静音)$/.test(text)) continue;
      const dx = Math.abs(e.cx - tile.cx);
      const dy = Math.min(Math.abs(e.absY - (tile.absY + tile.h)), Math.abs(tile.absY - (e.absY + e.h)));
      if (dx > 46 || dy > 60) continue;
      const dist = dx + dy;
      if (!best || dist < best.dist) best = { e, text, dist };
    }
    if (!best) continue;
    if (best.text === '电源' || best.text === '静音') continue;
    // 取值类文案（制冷/自动/开启/关闭…）属于开关/循环磁贴的取值，不是按键标签
    if (matchKeyword(best.text) || isBooleanWord(best.text) || detectOptionsByValue(best.text)) continue;
    if (picked.some(p => Math.abs(p.cx - tile.cx) < 18 && Math.abs(p.cy - tile.cy) < 18)) continue;
    picked.push(tile);
    // 设备按键需要真实的红外/设备控制接口；没有接入时标记阻塞，不能用「已发送」提示冒充成功。
    ctx.block(page, tile.node, 'remoteKey', best.text, `按键「${best.text}」需要设备/红外控制接口，当前运行时未接入，已标记阻塞。`);
  }
}


// ---------- 状态视觉联动 / 状态摘要 / 设置行提示（阶段 3 增强） ----------
const hexToRgb = hex => {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex ?? '').trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
};
const rgbToHex = ([r, g, b]) => '#' + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
const mixHex = (a, b, t) => {
  const ca = hexToRgb(a), cb = hexToRgb(b);
  if (!ca || !cb) return b;
  return rgbToHex([0, 1, 2].map(i => ca[i] * t + cb[i] * (1 - t)));
};
const colorInfo = hex => {
  const rgb = hexToRgb(hex);
  if (!rgb) return null;
  const r = rgb[0] / 255, g = rgb[1] / 255, b = rgb[2] / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const s = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
  return { s, l, rgb };
};

// 从整份文档的文字配色里归纳「强调色 / 次级灰 / 浅强调底」，适配不同主题色。
function documentVisualTokens(document) {
  const accentCount = new Map();
  const grayCount = new Map();
  const visit = n => {
    if (!n) return;
    if (n.type === 'Text') {
      const c = colorInfo(n.props?.color);
      const raw = String(n.props?.color ?? '').trim().toLowerCase();
      if (c && /^#[0-9a-f]{6}$/.test(raw)) {
        if (c.s > 0.45 && c.l > 0.35 && c.l < 0.72) accentCount.set(raw, (accentCount.get(raw) || 0) + 1);
        if (c.s < 0.22 && c.l > 0.5 && c.l < 0.82) grayCount.set(raw, (grayCount.get(raw) || 0) + 1);
      }
    }
    for (const c of n.children || []) visit(c);
  };
  for (const pg of document?.pages || []) visit(pg.root);
  const top = map => [...map.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const accent = top(accentCount) || '#ff7a2b';
  const inactiveText = top(grayCount) || '#9ea1aa';
  return {
    accent,
    accentBg: mixHex(accent, '#ffffff', 0.12),
    inactiveText,
    inactiveBg: '#f8f8fa',
    inactiveStrongBg: mixHex(inactiveText, '#ffffff', 0.25),
  };
}

function bgNodeOf(tile) {
  const queue = [tile];
  while (queue.length) {
    const cur = queue.shift();
    const bg = cur.node.props?.background;
    if (cur !== tile || cur.node.type === 'Column' || cur.node.type === 'Row') {
      if (typeof bg === 'string' && /^#[0-9a-f]{3,8}$/i.test(bg) && !/^#00000000$|^#0000$/i.test(bg)) return cur;
    }
    for (const c of cur.children) queue.push(c);
  }
  return null;
}

const iconEntriesOf = tile => subtree(tile).filter(e => e.node.type === 'Image' && typeof e.node.props?.src === 'string' && e.node.props.src.startsWith('data:image'));

const escapeRe = text => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 把状态摘要（如「当前模式： 制冷  | 风速： 自动」）里的当前取值换成 {变量} 模板
function buildStatusTemplate(text, keyList, ctx) {
  let out = String(text ?? '');
  for (const key of keyList) {
    const meta = ctx.varMeta[key];
    const current = ctx.vars[key];
    if (!meta?.label || !current) continue;
    const re = new RegExp(escapeRe(meta.label) + '(\\s*[：:]\\s*)' + escapeRe(current));
    if (re.test(out)) {
      out = out.replace(re, `${meta.label}$1{${key}}`);
      continue;
    }
    // 摘要里只写了值没写标签（如「当前： 制冷」）：仅在该值在当前页唯一时替换
    const sameValueKeys = keyList.filter(k => ctx.vars[k] === current);
    if (sameValueKeys.length === 1 && out.includes(current)) out = out.replace(current, `{${key}}`);
  }
  return out;
}

function enhanceInteractions(ctx, pageStates) {
  const tokens = documentVisualTokens(ctx.document);
  const touched = new Set();
  for (const { page, idx } of pageStates) {
    const shortMap = new Map();
    for (const e of idx.entries) shortMap.set(shortNodeId(e.node.id), e);
    const pageCreated = ctx.created.filter(c => c.page.id === page.id);
    const pageCycleKeys = pageCreated.filter(c => c.action?.type === 'cycle').map(c => c.action.key).filter(Boolean);
    for (const item of pageCreated) {
      const action = item.action;
      if (!action || (action.type !== 'toggle' && action.type !== 'cycle')) continue;
      if (touched.has(action)) continue;
      touched.add(action);
      const tile = idx.byId.get(item.node.id);
      if (!tile) continue;
      const bgEntry = bgNodeOf(tile);
      const bgKey = bgEntry ? shortNodeId(bgEntry.node.id) : '';
      const originalBg = bgEntry ? String(bgEntry.node.props?.background ?? '').trim() : '';
      const inactiveBg = /^#[0-9a-f]{6}$/i.test(originalBg) && originalBg.toLowerCase() !== tokens.accent.toLowerCase() ? originalBg : tokens.inactiveBg;
      const icons = iconEntriesOf(tile).slice(0, 4).filter(e => e.node.id !== bgEntry?.node.id);
      const iconPatch = color => {
        const out = {};
        for (const e of icons) out[shortNodeId(e.node.id)] = { props: { fillColor: color, fillOpacity: 100 } };
        return out;
      };
      const mergeInto = (patch, extra) => {
        for (const [k, v] of Object.entries(extra)) {
          const cur = patch[k] || {};
          patch[k] = { ...cur, ...v, props: { ...(cur.props || {}), ...(v.props || {}) } };
        }
        return patch;
      };
      const valueKeyFrom = patch => Object.keys(patch || {}).find(k => shortMap.get(k)?.node.type === 'Text') || '';
      const isPower = /(?:^|_)power(?:_|$)/i.test(String(action.key || '')) || /电源|开关/.test(String(item.label || ''));

      if (action.type === 'toggle') {
        const onPatch = action.states?.on?.patch || {};
        const vKey = valueKeyFrom(onPatch) || valueKeyFrom(action.states?.off?.patch);
        if (!vKey) continue;
        if (isPower) {
          const statusEntry = shortMap.get(vKey);
          const statusOnColor = String(statusEntry?.node.props?.color ?? '').trim() || '#111318';
          const onBg = colorInfo(originalBg)?.s > 0.3 ? originalBg : tokens.accent;
          const onText = onPatch[vKey]?.text ?? '';
          const offText = action.states?.off?.patch?.[vKey]?.text ?? '已关闭';
          const on = mergeInto(onPatch, {
            [vKey]: { text: onText, props: { color: statusOnColor } },
            ...(bgKey ? { [bgKey]: { props: { background: onBg } } } : {}),
            ...iconPatch('#ffffff'),
          });
          const offPatch = action.states?.off?.patch || {};
          const off = mergeInto(offPatch, {
            [vKey]: { text: offText, props: { color: tokens.inactiveText } },
            ...(bgKey ? { [bgKey]: { props: { background: tokens.inactiveStrongBg } } } : {}),
            ...iconPatch(tokens.inactiveText),
          });
          action.states.on.patch = on;
          action.states.off.patch = off;
          // 状态摘要行：开启时用「标签：当前值」拼成模板，关闭时显示关机提示
          const cycleLabelRe = pageCycleKeys.map(k => ctx.varMeta[k]?.label).filter(Boolean).map(escapeRe);
          const subEntry = idx.texts
            .filter(e => e !== statusEntry && !isDescendant(tile, e) && String(e.node.text ?? '').trim())
            .map(e => {
              const t = String(e.node.text).trim();
              const looksSummary = cycleLabelRe.some(lb => new RegExp(lb + '\\s*[：:]').test(t));
              const dist = Math.hypot(e.cx - (statusEntry?.cx ?? tile.cx), e.cy - (statusEntry?.cy ?? tile.cy));
              return { e, looksSummary, dist };
            })
            .filter(x => x.looksSummary && x.dist < 260)
            .sort((a, b) => a.dist - b.dist)[0]?.e;
          if (subEntry) {
            const subKey = shortNodeId(subEntry.node.id);
            const template = buildStatusTemplate(subEntry.node.text, pageCycleKeys, ctx);
            const offSummary = '已关机，轻触电源键重新开启';
            on[subKey] = { ...(on[subKey] || {}), text: template, props: { ...(on[subKey]?.props || {}) } };
            off[subKey] = { ...(off[subKey] || {}), text: offSummary, props: { ...(off[subKey]?.props || {}) } };
          }
        } else {
          const onPatch2 = mergeInto(onPatch, {
            [vKey]: { ...(onPatch[vKey] || {}), props: { ...(onPatch[vKey]?.props || {}), color: tokens.accent } },
            ...(bgKey ? { [bgKey]: { props: { background: tokens.accentBg } } } : {}),
            ...iconPatch(tokens.accent),
          });
          const offPatch = action.states?.off?.patch || {};
          const offPatch2 = mergeInto(offPatch, {
            [vKey]: { ...(offPatch[vKey] || {}), props: { ...(offPatch[vKey]?.props || {}), color: tokens.inactiveText } },
            ...(bgKey ? { [bgKey]: { props: { background: inactiveBg } } } : {}),
            ...iconPatch(tokens.inactiveText),
          });
          action.states.on.patch = onPatch2;
          action.states.off.patch = offPatch2;
        }
      } else {
        const steps = Array.isArray(action.steps) ? action.steps : [];
        if (!steps.length) continue;
        const vKey = valueKeyFrom(steps[0].patch);
        if (!vKey) continue;
        // 关闭态取值（关闭/关/off）用次级灰，其余用强调色
        for (const step of steps) {
          const value = String(step.value ?? '').trim();
          const offLike = OFF_RE.test(value) || /^关闭$/.test(value);
          const color = offLike ? tokens.inactiveText : tokens.accent;
          const base = step.patch || {};
          step.patch = mergeInto(base, {
            [vKey]: { ...(base[vKey] || {}), text: value || base[vKey]?.text, props: { ...(base[vKey]?.props || {}), color } },
            ...(bgKey ? { [bgKey]: { props: { background: offLike ? inactiveBg : tokens.accentBg } } } : {}),
            ...iconPatch(color),
          });
        }
      }
    }
  }
}

// ---- 个人中心 / 设置类页面的信息行提示 ----
function inferRowToasts(ctx, idx) {
  const page = idx.page;
  // 只处理个人中心/设置/账户类页面，避免把品牌选择、列表、遥控等页面里的普通条目当成「设置行」
  if (!/我的|个人中心|设置|账户|资料|profile|mine|setting|preference/i.test(String(page.name ?? ''))) return;
  const chevronCount = idx.entries.filter(e => /chevron|arrow|箭头|进入/i.test(String(e.node.name ?? ''))).length;
  if (chevronCount < 1) return;
  const boundNodes = new Set();
  for (const c of ctx.created) if (c.page.id === page.id) boundNodes.add(c.node.id);
  const takenInSubtree = e => subtree(e).some(s => ctx.isTaken(s.node) || boundNodes.has(s.node.id));
  const candidates = idx.entries.filter(e => {
    if (!['Column', 'Row', 'Card', 'Button'].includes(e.node.type)) return false;
    if (e.w < 160 || e.h < 20 || e.h > 120) return false;
    if (e.absY < 90) return false;
    const texts = textsIn(e);
    if (texts.length < 1 || texts.length > 2) return false;
    const joined = texts.map(t => String(t.node.text ?? '').trim()).join('');
    if (joined.length > 32) return false;
    if (takenInSubtree(e)) return false;
    // 行内要有左侧标题（2-10 字），且不能只是单个孤立说明文字（至少 1 行标题 + 可选副标题）
    return texts.some(t => { const len = String(t.node.text ?? '').trim().length; return len >= 2 && len <= 10; });
  });
  const rows = candidates.filter(e => !candidates.some(o => o !== e && isDescendant(o, e)));
  const covered = new Set();
  for (const row of rows) {
    const texts = textsIn(row).map(t => ({ e: t, text: String(t.node.text ?? '').trim() })).filter(t => t.text);
    if (!texts.length) continue;
    texts.forEach(t => covered.add(t.e));
    const title = texts.find(t => t.text.length >= 2 && t.text.length <= 10)?.text || texts[0].text;
    // 设置/个人中心信息行要真正跳转对应业务页或读写数据；缺页面或接口时标记阻塞，不弹「即将上线」占位提示。
    ctx.block(page, row.node, 'navigation', title, `「${title}」需要真实业务页面或数据接口，当前尚未实现，已标记阻塞。`);
  }
  // 扁平化导入的页面里，行标题可能只是一个裸 Text（右侧有 Chevron 箭头），没有包在行容器里：直接绑定标题节点
  const chevrons = idx.entries.filter(e => /chevron|arrow|箭头|进入/i.test(String(e.node.name ?? '')));
  for (const t of idx.texts) {
    if (covered.has(t)) continue;
    const text = String(t.node.text ?? '').trim();
    if (text.length < 2 || text.length > 10) continue;
    if (t.absY < 90 || t.w < 80) continue;
    let relatedBound = false;
    for (let cur = t; cur; cur = cur.parent) if (ctx.isTaken(cur.node) || boundNodes.has(cur.node.id)) { relatedBound = true; break; }
    if (relatedBound) continue;
    const hasChevron = chevrons.some(c => Math.abs(c.cy - t.cy) <= 16 && c.absX > t.absX + t.w - 20);
    if (!hasChevron) continue;
    ctx.block(page, t.node, 'navigation', text, `「${text}」需要真实业务页面或数据接口，当前尚未实现，已标记阻塞。`);
  }
}

/**
 * 通用交互识别入口：返回 { transforms, controls, keyControls, vars, stateValues, stats }，
 * 识别到的交互通过 addBinding(page, node, role, label, action, extra) 回写到功能清单。
 */
export function inferInteractionPlan(document, options = {}) {
  const ctx = createContext(document, options);
  ctx.document = document;
  const pages = document?.pages || [];
  const pageStates = [];
  for (const page of pages) {
    const idx = indexPage(page);
    pageStates.push({ page, idx });
    ctx.usePrefix(page);
    // 1) 数值步进（加/减成对）
    inferSteppers(ctx, idx);
    // 2) 功能开关 / 循环切换（图标卡片）
    inferTiles(ctx, idx);
    // 3) 更多菜单 + 菜单项弹窗
    const panels = inferMenus(ctx, idx);
    // 4) 重命名 / 确认弹窗
    inferPrompts(ctx, idx, panels);
    // 5) 搜索筛选
    inferFilter(ctx, idx);
    // 6) 遥控按键提示
    inferRemoteToasts(ctx, idx);
    // 7) 个人中心/设置页信息行提示
    inferRowToasts(ctx, idx);
  }
  // 8) 视觉状态联动 + 状态摘要联动（在变量与动作都确定后统一补齐）
  enhanceInteractions(ctx, pageStates);
  return {
    transforms: ctx.transforms,
    controls: ctx.controls,
    keyControls: ctx.keyControls,
    blocked: ctx.blocked,
    vars: ctx.vars,
    stateValues: ctx.stateValues,
    stats: ctx.stats,
  };
}

export function describeInteractionStats(stats, vars = {}) {
  const parts = [];
  const labels = { toggle: '开关', cycle: '循环切换', adjust: '数值步进', prompt: '弹窗', filter: '搜索筛选', toast: '按键提示' };
  for (const [key, label] of Object.entries(labels)) if (stats?.[key]) parts.push(`${label} ${stats[key]}`);
  if (stats?.menu) parts.push(`更多菜单 ${stats.menu}`);
  if (parts.length) return `通用交互：${parts.join('、')}`;
  return '';
}
