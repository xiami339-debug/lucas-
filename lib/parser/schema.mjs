// 统一节点模型
// Compose 适配器与 XML 适配器都产出这一套结构，上层（编辑器 / 预览 / 写回）只认它。
//
// 节点：
// {
//   id: 'title',                       // 稳定标识：优先用代码里的 @+id / 变量名，否则用路径
//   type: 'Text'|'Button'|'Card'|'Image'|'Row'|'Column'|'Spacer'|'Input'|'Unknown',
//   name: 'Text',                      // 代码里的原始组件名（TextView / Text ...）
//   text: '水平线施工',                 // 文案
//   props: { fontSize: 26, color: '#242424', ... },
//   spans: { fontSize: {start, end}, ... },   // 每个属性在源文件里的字符区间，写回靠它
//   source: { file, start, end, line },
//   children: []
// }

export const TYPE_LIST = ['Text', 'Button', 'Card', 'Image', 'Row', 'Column', 'Spacer', 'Input', 'Unknown'];

export function makeNode(input) {
  const node = {
    id: input.id || '',
    type: input.type || 'Unknown',
    name: input.name || '',
    text: input.text || '',
    props: input.props || {},
    spans: input.spans || {},
    source: input.source || { file: '', start: 0, end: 0, line: 1 },
    children: input.children || [],
  };
  return node;
}

export function walk(node, visit, depth = 0, parent = null) {
  visit(node, depth, parent);
  for (const child of node.children || []) walk(child, visit, depth + 1, node);
}

export function findNode(root, id) {
  let hit = null;
  walk(root, (node) => {
    if (!hit && node.id === id) hit = node;
  });
  return hit;
}

export function countNodes(root) {
  let n = 0;
  walk(root, () => { n += 1; });
  return n;
}

// 把节点树压平成图层列表（编辑器左侧用）
export function flatten(root) {
  const rows = [];
  walk(root, (node, depth, parent) => {
    rows.push({
      id: node.id,
      type: node.type,
      name: node.name,
      text: node.text,
      depth,
      parentId: parent ? parent.id : null,
      hasChildren: (node.children || []).length > 0,
      file: node.source.file,
      line: node.source.line,
    });
  });
  return rows;
}

// '#FFF' / '#AARRGGBB' / '0xFF242424' / 'Color(0xFF242424)' -> '#242424'
export function colorFromExpr(expr) {
  if (!expr) return null;
  const text = String(expr).trim();
  const named = {
    white: '#FFFFFF', black: '#000000', red: '#F44336', green: '#4CAF50',
    blue: '#2196F3', gray: '#9E9E9E', grey: '#9E9E9E', yellow: '#FFEB3B',
    transparent: '#00000000', cyan: '#00BCD4', magenta: '#E91E63',
  };
  const short = /^Color\.([A-Za-z]+)$/.exec(text);
  if (short) return named[short[1].toLowerCase()] || null;

  const hex = /0x([0-9a-fA-F]{6,8})/.exec(text) || /#([0-9a-fA-F]{6,8})\b/.exec(text);
  if (hex) {
    let value = hex[1].toUpperCase();
    if (value.length === 8) {
      // Compose 的 0xAARRGGBB；全不透明时去掉 alpha
      if (value.startsWith('FF')) return `#${value.slice(2)}`;
      return `#${value}`;
    }
    return `#${value}`;
  }
  const shortHex = /#([0-9a-fA-F]{3})\b/.exec(text);
  if (shortHex) {
    const [r, g, b] = shortHex[1].toUpperCase().split('');
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return null;
}

// '26.sp' / '26sp' / '26' -> 26
export function numberFromDimension(expr) {
  if (expr == null) return null;
  if (typeof expr === 'number') return expr;
  const m = /(-?\d+(?:\.\d+)?)/.exec(String(expr));
  return m ? Number(m[1]) : null;
}

// '16dp' / '16.dp' / '16sp' / 'wrap_content' / 'match_parent' -> 数值或原样字符串
export function sizeFromDimension(expr) {
  if (expr == null) return null;
  const raw = String(expr).trim();
  if (/^-?\d+(?:\.\d+)?\s*\.?\s*(?:dp|dip|sp|px|pt|in|mm|f)?$/.test(raw)) return Number(parseFloat(raw));
  return raw;
}

export function slug(value) {
  return String(value || '')
    .replace(/[^A-Za-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase() || 'node';
}
