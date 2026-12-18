// 阶段 4：通用交互回放规划（纯函数，不依赖 adb / 预览 / 运行时）。
// 输入文档，输出「从启动页出发能到达哪些页面、每页要依次点哪些导航入口、页内哪些开关/循环/步进控件需要回放」。
// 服务端 runInteractionReplay 按此计划在模拟器里真实点按，用 FeatureRuntime 的 STATE_SAVE 事件校验状态变量真的发生变化。

export const REPLAY_ACTIONS = ['toggle', 'cycle', 'adjust'];

function nodeLabel(node) {
  return String(node?.text || node?.name || node?.id || '').trim().slice(0, 40) || String(node?.id || '');
}

function pageWidthOf(page) {
  const width = Number(page?.figmaSource?.logicalWidth);
  return Number.isFinite(width) && width > 0 ? width : 393;
}

// 页面内的控件坐标都是相对父容器的，这里按与运行时一致的方式逐级累加得到页面绝对坐标。
function walkVisible(root, visit) {
  const step = (node, ox, oy) => {
    if (!node || typeof node !== 'object') return;
    if (node.props?.visible === false) return; // 隐藏面板（如底部弹出菜单）里的控件不参与回放
    const x = ox + (Number(node.props?.x) || 0);
    const y = oy + (Number(node.props?.y) || 0);
    const width = Number(node.props?.width) || 0;
    const height = Number(node.props?.height) || 0;
    visit(node, x, y, width, height);
    for (const child of node.children || []) step(child, x, y);
  };
  step(root, 0, 0);
}

// 收集整份文档里可作为回放用例的控件（开关 / 循环 / 步进），以及页面间的跳转边。
export function collectReplayPlan(document, { startPageId } = {}) {
  const pages = Array.isArray(document?.pages) ? document.pages : [];
  const pageById = new Map(pages.map(pg => [pg.id, pg]));
  if (!pages.length) return { startPageId: '', pages: [], total: 0, actions: [], skipped: [] };
  const fallbackStart = pageById.has(document?.entryPage) ? document.entryPage : pages[0].id;
  const startId = pageById.has(startPageId) ? startPageId : fallbackStart;

  const edgesByPage = new Map();
  const controlsByPage = new Map();
  for (const page of pages) {
    const edges = [];
    const controls = [];
    walkVisible(page.root, (node, x, y, width, height) => {
      const action = node.action;
      if (!action || typeof action !== 'object') return;
      const label = nodeLabel(node);
      if (action.type === 'navigate' && action.target && action.target !== page.id && pageById.has(action.target)) {
        edges.push({ pageId: page.id, nodeId: node.id, label, x, y, width, height, target: action.target });
      }
      if (REPLAY_ACTIONS.includes(action.type)) {
        controls.push({
          pageId: page.id, nodeId: node.id, type: action.type, key: String(action.key || ''),
          label, x, y, width, height,
          initial: action.initial, delta: action.delta, min: action.min, max: action.max,
        });
      }
    });
    edgesByPage.set(page.id, edges);
    controlsByPage.set(page.id, controls);
  }

  // 广度优先找从启动页出发的导航路径：每个页面只保留最先找到的一条路径，点击顺序即 path 顺序。
  const visited = new Set([startId]);
  const queue = [{ pageId: startId, path: [] }];
  const reachable = [];
  const resultPages = [];
  while (queue.length) {
    const current = queue.shift();
    reachable.push(current.pageId);
    const page = pageById.get(current.pageId);
    const controls = controlsByPage.get(current.pageId) || [];
    if (controls.length) {
      resultPages.push({
        pageId: page.id,
        pageName: String(page.name || page.id),
        designWidth: pageWidthOf(page),
        path: current.path,
        controls,
      });
    }
    for (const edge of edgesByPage.get(current.pageId) || []) {
      if (visited.has(edge.target)) continue;
      visited.add(edge.target);
      const parentPage = pageById.get(current.pageId);
      queue.push({
        pageId: edge.target,
        path: [...current.path, {
          pageId: current.pageId, nodeId: edge.nodeId, label: edge.label,
          x: edge.x, y: edge.y, width: edge.width, height: edge.height,
          target: edge.target, designWidth: pageWidthOf(parentPage),
        }],
      });
    }
  }

  const actions = [];
  for (const pg of resultPages) for (const c of pg.controls) if (!actions.includes(c.type)) actions.push(c.type);
  const total = resultPages.reduce((sum, pg) => sum + pg.controls.length, 0);
  const unreachable = pages.filter(pg => !reachable.includes(pg.id)).map(pg => String(pg.name || pg.id));
  return { startPageId: startId, pages: resultPages, total, actions, unreachable };
}

// 文档里是否存在需要回放校验的交互动作（有开关/循环/步进才需要运行时回放门禁）。
export function replayRequired(document) {
  let required = false;
  for (const page of document?.pages || []) {
    walkVisible(page?.root, node => {
      if (required) return;
      if (node.action && typeof node.action === 'object' && REPLAY_ACTIONS.includes(node.action.type)) required = true;
    });
    if (required) break;
  }
  return required;
}

// 回放前根据当前状态变量判断某个步进控件是否已到边界：到边界时运行时只会弹提示不改状态，跳过而不算失败。
export function adjustBoundaryState(control, vars) {
  if (!control || control.type !== 'adjust') return { skip: false };
  const key = control.key;
  if (!key) return { skip: true, reason: '步进控件缺少状态变量' };
  const delta = Number(control.delta);
  if (!Number.isFinite(delta) || delta === 0) return { skip: true, reason: '步进控件缺少有效步长' };
  const raw = vars && vars[key] != null ? Number(vars[key]) : Number(control.initial);
  const current = Number.isFinite(raw) ? raw : 0;
  const next = current + delta;
  if (control.min !== undefined && control.min !== null && next < Number(control.min)) {
    return { skip: true, reason: `已到最小值（当前 ${current}）` };
  }
  if (control.max !== undefined && control.max !== null && next > Number(control.max)) {
    return { skip: true, reason: `已到最大值（当前 ${current}）` };
  }
  return { skip: false };
}

export function describeReplayPlan(plan) {
  if (!plan || !plan.total) return '没有需要回放的交互控件（开关 / 循环 / 步进）';
  return `可回放 ${plan.total} 个交互控件：` + plan.pages.map(pg => `${pg.pageName} ${pg.controls.length} 个`).join('、');
}
