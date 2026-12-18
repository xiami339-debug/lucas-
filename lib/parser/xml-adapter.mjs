// XML（Android View 布局）适配器
// 输入：一个使用 res/layout/*.xml 的 Android 工程
// 输出：页面列表 + 每页节点树（属性带源码区间，Android Studio 里那套写法原样可写回）

import path from 'node:path';
import { parseXmlDocument, firstElement } from './xml-parser.mjs';
import { loadResources, resolveValue } from './resources.mjs';
import { makeNode, colorFromExpr, numberFromDimension, slug } from './schema.mjs';
import { findFiles, findResDir, findLayoutDir, readText, exists } from './fs-utils.mjs';
import fs from 'node:fs';

export const id = 'xml';
export const label = 'Android View + XML';

const TAG_TYPES = {
  TextView: 'Text', AppCompatTextView: 'Text', MaterialTextView: 'Text',
  EditText: 'Input', AppCompatEditText: 'Input', TextInputEditText: 'Input', TextInputLayout: 'Input',
  Button: 'Button', AppCompatButton: 'Button', MaterialButton: 'Button', ImageButton: 'Button',
  ImageView: 'Image', AppCompatImageView: 'Image', ShapeableImageView: 'Image', CircleImageView: 'Image',
  LinearLayout: 'Column', ConstraintLayout: 'Column', FrameLayout: 'Column', RelativeLayout: 'Column',
  ScrollView: 'Column', NestedScrollView: 'Column', CoordinatorLayout: 'Column', SwipeRefreshLayout: 'Column',
  CardView: 'Card', MaterialCardView: 'Card',
  Space: 'Spacer', View: 'Spacer', Divider: 'Spacer', ViewStub: 'Unknown',
};

function simpleTag(tag) {
  const parts = String(tag).split('.');
  return parts[parts.length - 1];
}

export function detect(dir) {
  const layoutDir = findLayoutDir(findResDir(dir));
  if (!layoutDir) return { score: 0, reason: '没有 res/layout 目录' };
  const count = fs.readdirSync(layoutDir).filter((f) => f.endsWith('.xml')).length;
  return { score: count, reason: count ? `${count} 个 layout XML` : '没有布局文件' };
}

function activityLayouts(dir) {
  const map = new Map();
  for (const file of findFiles(dir, ['.kt', '.java'])) {
    const src = readText(file.abs);
    const activity = /class\s+([A-Za-z0-9_]+)\s*(?:\([^)]*\))?\s*:\s*[A-Za-z0-9_.]*Activity/.exec(src)
      || /class\s+([A-Za-z0-9_]+)\s+extends\s+[A-Za-z0-9_.]*Activity/.exec(src);
    const layout = /setContentView\(\s*R\.layout\.([A-Za-z0-9_]+)\s*\)/.exec(src);
    if (activity && layout) map.set(layout[1], activity[1]);
  }
  return map;
}

export function listPages(dir) {
  const layoutDir = findLayoutDir(findResDir(dir));
  if (!layoutDir) return [];
  const owners = activityLayouts(dir);
  return fs.readdirSync(layoutDir)
    .filter((f) => f.endsWith('.xml'))
    .sort()
    .map((f) => {
      const base = f.replace(/\.xml$/, '');
      return {
        id: `layout/${f}`,
        name: owners.has(base) ? `${base}（${owners.get(base)}）` : base,
        file: path.join(layoutDir, f),
        rel: path.join('res', 'layout', f),
        layoutName: base,
        entry: owners.has(base),
        adapter: id,
      };
    });
}

const ATTR = {
  text: 'android:text',
  size: 'android:textSize',
  color: 'android:textColor',
  style: 'android:textStyle',
  width: 'android:layout_width',
  height: 'android:layout_height',
  pad: 'android:padding',
  padH: 'android:paddingHorizontal',
  padStart: 'android:paddingStart',
  padLeft: 'android:paddingLeft',
  padEnd: 'android:paddingEnd',
  padRight: 'android:paddingRight',
  padV: 'android:paddingVertical',
  padTop: 'android:paddingTop',
  padBottom: 'android:paddingBottom',
  bg: 'android:background',
  cardBg: 'app:cardBackgroundColor',
  radius: 'app:cardCornerRadius',
  visibility: 'android:visibility',
  id: 'android:id',
  orientation: 'android:orientation',
  contentDescription: 'android:contentDescription',
  toolsText: 'tools:text',
  hint: 'android:hint',
  src: 'android:src',
};

function attr(elem, key) {
  const a = elem.attrs[key];
  return a ? a : null;
}

function sizeOf(expr) {
  if (!expr) return null;
  const v = String(expr).trim();
  if (v === 'match_parent' || v === 'fill_parent') return 'match';
  if (v === 'wrap_content') return 'wrap';
  const n = numberFromDimension(v);
  return n;
}

const xmlEntities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const xmlCharacters = Object.fromEntries(Object.entries(xmlEntities).map(([char, entity]) => [entity, char]));
const androidEscapes = { '\n': 'n', '\r': 'u000d', '\t': 't' };

function encodeText(value) {
  const text = String(value);
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/u.test(text)) {
    throw new Error('文案包含 Android XML 不支持的字符。');
  }
  const literal = text.replace(/^[?@]|[\\"'\n\r\t]/g, (char) => '\\' + (androidEscapes[char] ?? char));
  // Android 会折叠普通空白；Android 字符串引号可以保留原样。
  return ('"' + literal + '"').replace(/[&<>"']/g, (char) => xmlEntities[char]);
}

function decodeText(value) {
  const text = value.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (entity) => {
    if (xmlCharacters[entity]) return xmlCharacters[entity];
    const hex = entity.startsWith('&#x');
    const code = parseInt(entity.slice(hex ? 3 : 2, -1), hex ? 16 : 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
  const literal = text.startsWith('"') && text.endsWith('"') ? text.slice(1, -1) : text;
  return literal.replace(/\\(?:u([0-9a-fA-F]{4})|([nt\\'"?@]))/g, (_, hex, char) =>
    hex ? String.fromCharCode(parseInt(hex, 16)) : (char === 'n' ? '\n' : char === 't' ? '\t' : char));
}

function buildNode(elem, ctx, parentId, index) {
  const tag = simpleTag(elem.tag);
  let type = TAG_TYPES[tag] || 'Unknown';
  if (tag === 'LinearLayout') {
    const o = attr(elem, ATTR.orientation);
    type = o && o.value === 'horizontal' ? 'Row' : 'Column';
  }
  const props = {};
  const spans = {};
  const put = (key, value, a) => {
    if (value == null) return;
    props[key] = value;
    if (a) spans[key] = { start: a.start, end: a.end };
  };

  const idAttr = attr(elem, ATTR.id);
  const rawId = idAttr ? idAttr.value.replace(/^@\+?id\//, '') : null;
  const nodeId = rawId || `${parentId ? `${parentId}/` : ''}${slug(tag)}-${index}`;

  const androidText = attr(elem, ATTR.text);
  const textAttr = androidText || attr(elem, ATTR.toolsText);
  if (textAttr) {
    const resolved = resolveValue(textAttr.value, ctx.res);
    const textValue = decodeText(resolved != null ? resolved : textAttr.value);
    props.text = textValue;
    if (androidText) spans.text = { start: textAttr.start, end: textAttr.end };
  }

  const sizeAttr = attr(elem, ATTR.size);
  if (sizeAttr) {
    const resolved = resolveValue(sizeAttr.value, ctx.res) || sizeAttr.value;
    put('fontSize', numberFromDimension(resolved), sizeAttr);
  }

  const colorAttr = attr(elem, ATTR.color);
  if (colorAttr) {
    const resolved = resolveValue(colorAttr.value, ctx.res);
    const hex = colorFromExpr(resolved || '');
    if (hex) put('color', hex, colorAttr);
  }

  const styleAttr = attr(elem, ATTR.style);
  if (styleAttr && /bold/i.test(styleAttr.value)) put('fontWeight', 700, styleAttr);

  const w = attr(elem, ATTR.width);
  if (w) put('width', sizeOf(w.value), w);
  const h = attr(elem, ATTR.height);
  if (h) put('height', sizeOf(h.value), h);

  const paddingAll = attr(elem, ATTR.pad);
  if (paddingAll) {
    const n = numberFromDimension(resolveValue(paddingAll.value, ctx.res) || paddingAll.value);
    put('padding', n, paddingAll);
    put('paddingX', n);
    put('paddingY', n);
  }
  const ph = attr(elem, ATTR.padH) || attr(elem, ATTR.padStart) || attr(elem, ATTR.padLeft);
  if (ph) put('paddingX', numberFromDimension(resolveValue(ph.value, ctx.res) || ph.value), ph === attr(elem, ATTR.padH) ? ph : null);
  const pv = attr(elem, ATTR.padV) || attr(elem, ATTR.padTop);
  if (pv) put('paddingY', numberFromDimension(resolveValue(pv.value, ctx.res) || pv.value), pv === attr(elem, ATTR.padV) ? pv : null);

  const bg = attr(elem, ATTR.bg) || attr(elem, ATTR.cardBg);
  if (bg) {
    const resolved = resolveValue(bg.value, ctx.res);
    const hex = colorFromExpr(resolved || '');
    if (hex) put('background', hex, bg);
  }

  const radius = attr(elem, ATTR.radius);
  if (radius) put('radius', numberFromDimension(resolveValue(radius.value, ctx.res) || radius.value), radius);

  const visibility = attr(elem, ATTR.visibility);
  if (visibility && visibility.value === 'gone') props.visible = false;

  const contentDesc = attr(elem, ATTR.contentDescription);
  if (contentDesc) put('describe', contentDesc.value, contentDesc);

  const hint = attr(elem, ATTR.hint);
  if (hint) put('hint', resolveValue(hint.value, ctx.res) || hint.value, hint);

  const node = makeNode({
    id: nodeId,
    type,
    name: elem.tag,
    text: props.text || '',
    props,
    spans,
    source: { file: ctx.file, start: elem.start, end: elem.end, line: lineOf(ctx.src, elem.start) },
    children: [],
  });

  const elementChildren = (elem.children || []).filter((c) => c.type === 'element');
  node.children = elementChildren.map((child, i) => buildNode(child, ctx, nodeId, i));
  return node;
}

function lineOf(src, index) {
  let line = 1;
  for (let i = 0; i < index && i < src.length; i += 1) if (src[i] === '\n') line += 1;
  return line;
}

export function parsePage(dir, page) {
  const src = readText(page.file);
  const doc = parseXmlDocument(src);
  const root = firstElement(doc);
  if (!root) throw new Error(`布局文件解析失败：${page.rel}`);
  const ctx = { file: page.file, src, res: loadResources(findResDir(dir)) };
  return buildNode(root, ctx, null, 0);
}

export function writeProp(prop, value) {
  switch (prop) {
    case 'fontSize': return `${value}sp`;
    case 'radius':
    case 'padding':
    case 'paddingX':
    case 'paddingY':
    case 'width':
    case 'height': return `${value}dp`;
    case 'color':
    case 'background': return String(value).startsWith('#') ? String(value).toUpperCase() : `#${String(value).toUpperCase()}`;
    case 'fontWeight': return Number(value) >= 600 ? 'bold' : 'normal';
    case 'text': return encodeText(value);
    case 'visible': return value ? 'visible' : 'gone';
    default: return null;
  }
}

export const capabilities = {
  read: ['text', 'fontSize', 'color', 'fontWeight', 'width', 'height', 'padding', 'paddingX', 'paddingY', 'background', 'radius', 'visible', 'describe', 'hint'],
  write: ['text', 'fontSize', 'color', 'fontWeight', 'width', 'height', 'padding', 'paddingX', 'paddingY', 'radius', 'visible'],
};
