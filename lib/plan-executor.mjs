import { createHash } from 'node:crypto';
// PRD 开发计划执行器：把开发计划变成逐条执行、可暂停/停止/重试/检查点恢复的任务状态机。
// 每项任务只允许修改该需求关联页面上的关联控件，保留其它设计、样式、素材与交互。
import { ALL_ACTIONS, isFakeBusinessAction } from './feature-plan.mjs';

const ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const KEY_RE = /^[a-zA-Z0-9_]{1,40}$/;

export const PLAN_STATE_STATUSES = ['idle', 'running', 'paused', 'stopped', 'completed', 'failed'];
const DONE_STATUSES = new Set(['done', 'blocked', 'skipped']);

const PROP_WHITELIST = new Set([
  'x','y','width','height','paddingX','paddingY','gap','radius','fontSize','fontWeight','lineHeight','letterSpacing',
  'color','background','borderWidth','borderColor','visible','opacity','align','fit','valign','singleLine','noWrap',
  'fillColor','fillOpacity','strokeWidth','strokeOpacity','valueKey','dataKey','textKey','resultKey','placeholder',
  'initialValue','clearable','deletable','minItems','spinDuration','colors','itemBg','itemTextColor','deleteColor',
  'itemHeight','itemGap','itemRadius','itemPaddingX','itemFontSize','itemFontWeight','deleteSize','maxLength','ellipse',
]);
const PROPS_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/;

export function normalizePlanTasks(inputTasks, prdItems = [], pages = []) {
  if (!Array.isArray(inputTasks) || !inputTasks.length) throw new Error('开发计划为空，请先生成开发计划。');
  if (inputTasks.length > 120) throw new Error('开发计划不能超过 120 条。');
  const items = new Map((prdItems || []).map(item => [item.id, item]));
  const seen = new Set();
  const tasks = inputTasks.map((raw, index) => {
    const prdId = String(raw?.prdId || '').trim().slice(0, 80);
    if (!prdId || seen.has(prdId)) throw new Error('开发计划包含重复或缺失的需求编号。');
    seen.add(prdId);
    const item = items.get(prdId);
    if (prdItems.length && !item) throw new Error(`开发计划第 ${index + 1} 条关联了不存在的需求 ${prdId}。`);
    const title = String(raw?.title || item?.title || '').trim().slice(0, 120);
    const implementation = String(raw?.implementation || '').trim().slice(0, 1200);
    const verification = String(raw?.verification || '').trim().slice(0, 1200);
    const blocker = String(raw?.blocker || '').trim().slice(0, 600);
    if (!title || !implementation || !verification) throw new Error(`开发计划第 ${index + 1} 条缺少标题、实现步骤或验收方法。`);
    return {
      id: `task:${prdId}`,
      prdId,
      title,
      implementation,
      verification,
      blocker,
      pageId: item?.pageId || null,
      nodeIds: Array.isArray(item?.nodeIds) ? item.nodeIds.slice(0, 30) : [],
      dependencies: Array.isArray(item?.dependencies) ? item.dependencies.slice(0, 20) : [],
      status: blocker ? 'blocked' : 'pending',
      attempts: 0,
      message: blocker ? '阻塞：' + blocker : '',
      result: null,
      checkpoint: null,
    };
  });
  if (prdItems.length) {
    const missing = (prdItems || []).filter(item => !seen.has(item.id));
    if (missing.length) throw new Error('开发计划没有覆盖全部 PRD 条目，缺少：' + missing.slice(0, 5).map(item => item.title || item.id).join('、'));
  }
  for(const task of tasks){
    task.dependsOn=[];
    for(const label of task.dependencies){
      const matches=tasks.filter(candidate=>candidate.id===label||candidate.prdId===label||candidate.title===label);
      if(matches.length===1){
        if(!task.dependsOn.includes(matches[0].id))task.dependsOn.push(matches[0].id);
      }else if(matches.length>1||pages.filter(page=>page.id===label||page.name===label).length!==1){
        task.blocker ||= '无法唯一匹配前置依赖「'+label+'」。请在 PRD 里确认后重新生成计划。';
        task.status='blocked';task.message='阻塞：'+task.blocker;
      }
    }
  }
  return tasks;
}

export function planInputKey(document){
  return createHash('sha256').update(JSON.stringify([
    document.prd||'', document.prdItems||[], document.pages.map(page=>[page.id,page.designVersion||null]),
  ])).digest('hex');
}

export function explainWaitingTasks(run, tasks = run.tasks){
  const byId=new Map(tasks.map(task=>[task.id,task]));
  for(const task of run.tasks){
    const missing=(task.dependsOn||[]).map(id=>byId.get(id)).filter(dependency=>dependency?.status!=='done');
    task.waitReason=missing.length?'等待前置任务：'+missing.map(dependency=>dependency?.title||'未知任务').join('、'):'';
  }
}

export function createPlanRun(projectId, tasks, now = Date.now()) {
  return {
    projectId,
    status: 'idle',
    cursor: 0,
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    finishedAt: null,
    activeTaskId: null,
    pauseRequested: false,
    lastCheckpointAt: null,
    tasks,
    log: [],
  };
}

// 对当前项目执行单项任务的补丁。纯函数：在克隆上操作，失败时不改原文档。
export function applyTaskPatch(inputDocument, task, rawPatch, { validate } = {}) {
  if (!task || typeof task !== 'object') throw new Error('任务无效。');
  const patch = Array.isArray(rawPatch) ? { ops: rawPatch } : rawPatch;
  const ops = Array.isArray(patch?.ops) ? patch.ops : [];
  if (!ops.length) {
    const reason = String(patch?.blocker || patch?.summary || '').trim();
    throw Object.assign(new Error(reason ? '未生成可执行修改：' + reason : '没有产生任何页面修改，已标记为阻塞而不是成功。'), { blocked: true });
  }
  if (ops.length > 60) throw new Error('单条任务修改步骤过多，请拆分需求。');
  const document = structuredClone(inputDocument);
  const snapshots = [];
  const applied = [];
  const snapshot = () => snapshots.push(JSON.stringify(document.pages.map(pg => pg.id === task.pageId ? pg : null).concat([document.appState || null])));

  const pageOf = pageId => {
    if (!pageId || typeof pageId !== 'string') throw new Error('修改操作缺少 pageId。');
    if (task.pageId && pageId !== task.pageId) throw new Error('只能修改本条需求关联的页面（' + task.pageId + '），不能改动其它页面。');
    const page = document.pages.find(pg => pg.id === pageId);
    if (!page) throw new Error('修改操作指向不存在的页面 ' + pageId + '。');
    return page;
  };
  const nodeOf = (page, nodeId) => {
    if (!ID_RE.test(String(nodeId || ''))) throw new Error('修改操作缺少有效的节点编号。');
    if (Array.isArray(task.nodeIds) && task.nodeIds.length && !task.nodeIds.includes(nodeId)) {
      throw new Error('只能修改本条需求关联的控件（' + task.nodeIds.join('、') + '），不能改动 ' + nodeId + '。');
    }
    let found = null;
    const walk = node => {
      if (!node || found) return;
      if (node.id === nodeId) { found = node; return; }
      (node.children || []).forEach(walk);
    };
    walk(page.root);
    if (!found) throw new Error('修改操作指向不存在的控件 ' + nodeId + '。');
    return found;
  };

  for (const op of ops) {
    if (!op || typeof op !== 'object') throw new Error('修改操作格式无效。');
    snapshot();
    const page = op.pageId ? pageOf(op.pageId) : null;
    if (op.op === 'setAction') {
      const node = nodeOf(page, op.nodeId);
      const action = op.action;
      if (!action || typeof action !== 'object' || typeof action.type !== 'string') throw new Error('交互动作格式无效。');
      if (!ALL_ACTIONS.includes(action.type)) throw new Error('当前运行时还不支持动作 ' + action.type + '，不能写入。');
      if (isFakeBusinessAction(action)) {
        throw Object.assign(new Error('禁止用提示消息冒充业务结果：「' + String(action.message || '').slice(0, 40) + '」。'), { blocked: true });
      }
      if (action.type === 'navigate' && !document.pages.some(pg => pg.id === action.target)) throw new Error('跳转目标页面不存在。');
      node.action = structuredClone(action);
      applied.push({ op: 'setAction', pageId: page.id, nodeId: node.id, action: action.type });
    } else if (op.op === 'removeAction') {
      const node = nodeOf(page, op.nodeId);
      if (node.action) { delete node.action; applied.push({ op: 'removeAction', pageId: page.id, nodeId: node.id }); }
    } else if (op.op === 'setText') {
      const node = nodeOf(page, op.nodeId);
      node.text = String(op.text ?? '').slice(0, 5000);
      applied.push({ op: 'setText', pageId: page.id, nodeId: node.id });
    } else if (op.op === 'setProps') {
      const node = nodeOf(page, op.nodeId);
      const props = op.props && typeof op.props === 'object' && !Array.isArray(op.props) ? op.props : null;
      if (!props || !Object.keys(props).length) throw new Error('setProps 缺少要修改的属性。');
      node.props = node.props || {};
      for (const [key, value] of Object.entries(props)) {
        if (!PROPS_KEY_RE.test(key) || !PROP_WHITELIST.has(key)) throw new Error('不允许通过开发计划修改属性 ' + key + '（尤其不能替换素材或页面结构）。');
        if (value === null || typeof value === 'object') throw new Error('属性 ' + key + ' 的值无效。');
        node.props[key] = value;
      }
      applied.push({ op: 'setProps', pageId: page.id, nodeId: node.id, keys: Object.keys(props) });
    } else if (op.op === 'setDataValue') {
      const key = String(op.key || '');
      if (!KEY_RE.test(key)) throw new Error('数据字段名无效。');
      document.appState = document.appState || { lists: {}, values: {}, result: '' };
      document.appState.values = document.appState.values || {};
      document.appState.values[key] = String(op.value ?? '').slice(0, 200);
      applied.push({ op: 'setDataValue', key });
    } else if (op.op === 'setDataList') {
      const key = String(op.key || '');
      if (!KEY_RE.test(key)) throw new Error('列表数据字段名无效。');
      const items = Array.isArray(op.items) ? op.items.slice(0, 100).map(item => ({
        text: String(item?.text ?? item ?? '').trim().slice(0, 100),
        weight: Math.max(1, Math.min(99, Math.round(Number(item?.weight ?? 1)) || 1)),
      })).filter(item => item.text) : null;
      if (!items) throw new Error('列表数据必须是数组。');
      document.appState = document.appState || { lists: {}, values: {}, result: '' };
      document.appState.lists = document.appState.lists || {};
      document.appState.lists[key] = items;
      applied.push({ op: 'setDataList', key });
    } else {
      throw new Error('不支持的修改操作 ' + String(op.op || '（空）'));
    }
  }
  const after = JSON.stringify(document.pages.map(pg => pg.id === task.pageId ? pg : null).concat([document.appState || null]));
  const before = snapshots[0];
  if (before === after || !applied.length) {
    throw Object.assign(new Error('修改与原内容相同，没有实际变化，已标记为阻塞而不是成功。'), { blocked: true });
  }
  const next = validate ? validate(document) : document;
  return { document: next, changed: true, applied, summary: String(patch?.summary || '').slice(0, 400) };
}

export function nextRunnableIndex(run) {
  if (!run || !Array.isArray(run.tasks)) return -1;
  const start=Math.min(run.tasks.length,Math.max(0, Number(run.cursor) || 0));
  const statuses=new Map(run.tasks.map(task=>[task.id,task.status]));
  for(let offset=0;offset<run.tasks.length;offset++){
    const i=(start+offset)%run.tasks.length;
    const task=run.tasks[i];
    if(!DONE_STATUSES.has(task.status)&&(task.dependsOn||[]).every(id=>statuses.get(id)==='done'))return i;
  }
  return -1;
}

export function planSummary(run) {
  const counts = { total: 0, pending: 0, running: 0, done: 0, blocked: 0, failed: 0, skipped: 0 };
  for (const task of run?.tasks || []) { counts.total++; if (counts[task.status] !== undefined) counts[task.status]++; }
  const statusLabel = { idle: '未开始', running: '正在执行', paused: '已暂停', stopped: '已停止', completed: '已完成', failed: '已暂停在失败项' }[run?.status] || '未开始';
  return { ...counts, status: run?.status || 'idle', statusLabel, cursor: run?.cursor || 0, activeTaskId: run?.activeTaskId || null };
}
