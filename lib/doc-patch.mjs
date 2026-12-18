// 增量保存：只传发生变化的字段/节点/动作，不重传整份文档。
// 所有操作在服务端校验 revision 后应用到当前文档，再统一 validateDocument，保留素材引用与其它页面。

const ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const PROP_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/;
const META_KEYS = new Set(['name', 'brief', 'entryPage', 'homePage', 'tokens']);
const ACTION_TYPES = new Set(['navigate', 'toast', 'count', 'addItemDialog', 'appendItem', 'removeItem', 'clearInput', 'saveData', 'spinWheel', 'patch', 'toggle', 'cycle', 'adjust', 'prompt', 'openMenu', 'closeMenu', 'filter', 'back']);

export function findNode(document, pageId, nodeId) {
  if (!ID_RE.test(String(pageId || '')) || !ID_RE.test(String(nodeId || ''))) return null;
  const page = (document.pages || []).find(pg => pg.id === pageId);
  if (!page) return null;
  let found = null;
  const walk = node => {
    if (!node || found) return;
    if (node.id === nodeId) { found = node; return; }
    (node.children || []).forEach(walk);
  };
  walk(page.root);
  return found;
}

export function applyDocumentOps(inputDocument, ops) {
  if (!Array.isArray(ops) || !ops.length) throw new Error('没有要保存的修改。');
  if (ops.length > 300) throw new Error('单次保存的修改过多，请稍后重试。');
  const document = structuredClone(inputDocument);
  const applied = [];
  for (const op of ops) {
    if (!op || typeof op !== 'object') throw new Error('增量修改格式无效。');
    if (op.op === 'setActivePage') {
      if (!document.pages.some(pg => pg.id === op.pageId)) throw new Error('页面不存在。');
      document.activePage = op.pageId;
      applied.push(op);
    } else if (op.op === 'setMeta') {
      const key = String(op.key || '');
      if (!META_KEYS.has(key)) throw new Error('不允许修改字段 ' + key + '。');
      if (op.value === undefined || op.value === null || op.value === '') {
        if (key === 'name' || key === 'brief' || key === 'tokens') throw new Error(key + ' 不能为空。');
        delete document[key];
      } else if (typeof op.value !== 'object') {
        document[key] = String(op.value).slice(0, 12000);
      } else if (key === 'tokens') {
        document.tokens = op.value;
      } else throw new Error('字段 ' + key + ' 的值无效。');
      applied.push(op);
    } else if (op.op === 'setNodeProp' || op.op === 'deleteNodeProp') {
      const node = findNode(document, op.pageId, op.nodeId);
      if (!node) throw new Error('节点不存在。');
      const key = String(op.key || '');
      if (!PROP_KEY_RE.test(key)) throw new Error('属性名无效。');
      if (key === 'src') throw new Error('图片素材请使用图片替换入口保存。');
      if (op.op === 'deleteNodeProp') {
        if (node.props) delete node.props[key];
      } else {
        if (op.value === null || typeof op.value === 'object') throw new Error('属性值无效。');
        node.props = node.props || {};
        node.props[key] = op.value;
      }
      applied.push({ op: op.op, pageId: op.pageId, nodeId: op.nodeId, key });
    } else if (op.op === 'setNodeText' || op.op === 'setNodeName') {
      const node = findNode(document, op.pageId, op.nodeId);
      if (!node) throw new Error('节点不存在。');
      const value = String(op.value ?? '').slice(0, 5000);
      if (op.op === 'setNodeText') node.text = value; else node.name = value.slice(0, 80);
      applied.push(op);
    } else if (op.op === 'setNodeAction') {
      const node = findNode(document, op.pageId, op.nodeId);
      if (!node) throw new Error('节点不存在。');
      if (op.action === null || op.action === undefined) {
        delete node.action;
      } else {
        if (typeof op.action !== 'object' || !ACTION_TYPES.has(op.action.type)) throw new Error('交互动作类型无效。');
        node.action = structuredClone(op.action);
      }
      applied.push(op);
    } else {
      throw new Error('不支持的增量修改 ' + String(op.op || '（空）'));
    }
  }
  return { document, applied };
}
