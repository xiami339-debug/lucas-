// Compose（Kotlin）适配器
// 输入：一个标准 Kotlin + Jetpack Compose 工程目录
// 输出：页面列表 + 每页的节点树（带源码字符区间，可直接写回）

import path from 'node:path';
import { maskKotlin, matchPair, splitTopLevel, findAssign, lineAt, trimRange, unquote } from './kotlin-lex.mjs';
import { makeNode, colorFromExpr, numberFromDimension, sizeFromDimension, slug } from './schema.mjs';
import { findFiles, readText } from './fs-utils.mjs';

export const id = 'compose';
export const label = 'Kotlin + Compose';

// 组件名 -> 编辑器节点类型
const COMPONENTS = new Map([
  ['Column', 'Column'], ['Row', 'Row'], ['Box', 'Column'], ['Surface', 'Column'],
  ['Scaffold', 'Column'], ['LazyColumn', 'Column'], ['LazyRow', 'Row'], ['FlowRow', 'Row'],
  ['Card', 'Card'], ['ElevatedCard', 'Card'], ['OutlinedCard', 'Card'],
  ['Text', 'Text'], ['BasicText', 'Text'],
  ['Button', 'Button'], ['OutlinedButton', 'Button'], ['TextButton', 'Button'],
  ['FilledTonalButton', 'Button'], ['IconButton', 'Button'],
  ['Image', 'Image'], ['Icon', 'Image'], ['AsyncImage', 'Image'],
  ['Spacer', 'Spacer'], ['Divider', 'Spacer'], ['HorizontalDivider', 'Spacer'], ['VerticalDivider', 'Spacer'],
  ['OutlinedTextField', 'Input'], ['TextField', 'Input'], ['BasicTextField', 'Input'],
]);

export function detect(dir) {
  const files = findFiles(dir, ['.kt']);
  let composableFiles = 0;
  for (const file of files) {
    const src = readText(file.abs);
    if (src.includes('@Composable')) composableFiles += 1;
  }
  return {
    score: composableFiles,
    reason: composableFiles ? `${composableFiles} 个含 @Composable 的 Kotlin 文件` : '没有找到 Compose 页面',
  };
}

function findComposables(src, masked) {
  const found = [];
  const re = /@Composable\b/g;
  let m = re.exec(masked);
  while (m) {
    const window = masked.slice(m.index, m.index + 600);
    const fn = /fun\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(window);
    if (fn) {
      const name = fn[1];
      const parenStart = m.index + fn.index + fn[0].length - 1;
      const parenEnd = matchPair(masked, parenStart);
      if (parenEnd > 0) {
        let j = parenEnd + 1;
        while (j < masked.length && /\s/.test(masked[j])) j += 1;
        if (masked[j] === '{') {
          const bodyEnd = matchPair(masked, j);
          if (bodyEnd > 0) {
            found.push({
              name,
              start: m.index,
              isPrivate: /\bprivate\b/.test(masked.slice(Math.max(0, m.index - 40), m.index + 40)),
              paramsStart: parenStart,
              paramsEnd: parenEnd,
              bodyStart: j + 1,
              bodyEnd,
            });
          }
        }
      }
    }
    m = re.exec(masked);
  }
  return found;
}

export function listPages(dir) {
  const pages = [];
  const all = [];
  for (const file of findFiles(dir, ['.kt'])) {
    const src = readText(file.abs);
    if (!src.includes('@Composable')) continue;
    const masked = maskKotlin(src);
    for (const fn of findComposables(src, masked)) {
      // 入口判定：名字像页面，或者参数表为空（无外部依赖，可直接渲染）
      const params = masked.slice(fn.paramsStart + 1, fn.paramsEnd);
      const noParams = params.replace(/[\s,]/g, '').length === 0;
      const isEntry = /(Screen|Page|Fragment|View|Activity)$/i.test(fn.name) || noParams;
      const item = {
        id: `${file.rel}#${fn.name}`,
        name: fn.name,
        file: file.abs,
        rel: file.rel,
        functionName: fn.name,
        entry: isEntry,
        adapter: id,
      };
      all.push(item);
      // private 的一般是页面内部的拆件，不当成页面列出来，否则左侧列表会很吵
      if (!fn.isPrivate) pages.push(item);
    }
  }
  const list = pages.length ? pages : all;
  list.sort((a, b) => Number(b.entry) - Number(a.entry) || a.rel.localeCompare(b.rel));
  return list;
}

function collectCalls(src, masked, from, to) {
  const calls = [];
  const re = /([A-Z][A-Za-z0-9_]*)\s*\(/g;
  re.lastIndex = from;
  let m = re.exec(masked);
  while (m && m.index < to) {
    const name = m[1];
    if (COMPONENTS.has(name) && masked[m.index - 1] !== '.') {
      const open = m.index + m[0].length - 1;
      const close = matchPair(masked, open);
      if (close > 0 && close <= to) {
        let j = close + 1;
        while (j < masked.length && /\s/.test(masked[j])) j += 1;
        let fullEnd = close + 1;
        let lambda = null;
        if (masked[j] === '{') {
          const lambdaEnd = matchPair(masked, j);
          if (lambdaEnd > 0) {
            lambda = { start: j, end: lambdaEnd };
            fullEnd = lambdaEnd + 1;
          }
        }
        // 找变量名：val xxx = Text(...)
        const head = masked.slice(Math.max(from, m.index - 160), m.index);
        const assign = /val\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*$/.exec(head);
        calls.push({
          name,
          type: COMPONENTS.get(name),
          start: m.index,
          open,
          close,
          argsStart: open + 1,
          argsEnd: close,
          end: close + 1,
          fullEnd,
          lambda,
          varName: assign ? assign[1] : null,
          children: [],
        });
      }
    }
    m = re.exec(masked);
  }
  return calls;
}

function buildTree(calls) {
  const sorted = calls.slice().sort((a, b) => a.start - b.start || b.fullEnd - a.fullEnd);
  const roots = [];
  const stack = [];
  for (const call of sorted) {
    while (stack.length && call.start >= stack[stack.length - 1].fullEnd) stack.pop();
    if (stack.length) stack[stack.length - 1].children.push(call);
    else roots.push(call);
    stack.push(call);
  }
  return roots;
}

function parseArgs(src, masked, call) {
  const positional = [];
  const named = new Map();
  const parts = splitTopLevel(masked, call.argsStart, call.argsEnd);
  for (const part of parts) {
    const range = trimRange(src, part.start, part.end);
    if (range.end <= range.start) continue;
    const eq = findAssign(masked, range.start, range.end);
    if (eq > 0) {
      const key = masked.slice(range.start, eq).trim();
      const valueRange = trimRange(src, eq + 1, range.end);
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
        named.set(key, {
          expr: src.slice(valueRange.start, valueRange.end),
          start: valueRange.start,
          end: valueRange.end,
        });
      }
    } else {
      positional.push({
        expr: src.slice(range.start, range.end),
        start: range.start,
        end: range.end,
      });
    }
  }
  return { positional, named };
}

function firstStringArg(args) {
  for (const item of args.positional) {
    if (/^\s*(?:"""|"|')/.test(item.expr)) return item;
  }
  const textArg = args.named.get('text');
  if (textArg && /^\s*(?:"""|"|')/.test(textArg.expr)) return textArg;
  return null;
}

function parseModifierChain(src, masked, from, to, out) {
  let depth = 0;
  for (let i = from; i < to; i += 1) {
    const c = masked[i];
    if (c === '(' || c === '[' || c === '{') { depth += 1; continue; }
    if (c === ')' || c === ']' || c === '}') { depth -= 1; continue; }
    if (depth !== 0 || c !== '.') continue;
    const head = /^\.([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(masked.slice(i, to));
    if (!head) continue;
    const name = head[1];
    const open = i + head[0].length - 1;
    const close = matchPair(masked, open);
    if (close < 0 || close > to) continue;
    applyModifier(name, src, masked, open + 1, close, out);
    i = close;
  }
}

function setProp(out, key, value, span) {
  if (value == null) return;
  out.props[key] = value;
  if (span) out.spans[key] = { start: span.start, end: span.end, shared: span.shared };
  else delete out.spans[key];
}

function applyModifier(name, src, masked, argsStart, argsEnd, out) {
  const parts = splitTopLevel(masked, argsStart, argsEnd);
  const read = (part) => {
    const eq = findAssign(masked, part.start, part.end);
    if (eq > 0) {
      const range = trimRange(src, eq + 1, part.end);
      return { key: masked.slice(part.start, eq).trim(), expr: src.slice(range.start, range.end), start: range.start, end: range.end };
    }
    const range = trimRange(src, part.start, part.end);
    return { key: null, expr: src.slice(range.start, range.end), start: range.start, end: range.end };
  };
  const values = parts.map(read).filter((v) => v.expr);

  if (name === 'padding') {
    if (values.length === 1 && (values[0].key === null || values[0].key === 'all')) {
      const [arg] = values;
      const n = numberFromDimension(arg.expr);
      const axisSpan = { start: argsStart, end: argsEnd, shared: arg.expr };
      setProp(out, 'padding', n, arg);
      setProp(out, 'paddingX', n, axisSpan);
      setProp(out, 'paddingY', n, axisSpan);
    } else if (values.length === 2 && values.every((v) => v.key === null)) {
      setProp(out, 'paddingX', numberFromDimension(values[0].expr), values[0]);
      setProp(out, 'paddingY', numberFromDimension(values[1].expr), values[1]);
    } else {
      for (const v of values) {
        const n = numberFromDimension(v.expr);
        if (v.key === 'horizontal') setProp(out, 'paddingX', n, v);
        else if (v.key === 'vertical') setProp(out, 'paddingY', n, v);
        else if (v.key === 'start' || v.key === 'end') setProp(out, 'paddingX', n, null);
        else if (v.key === 'top' || v.key === 'bottom') setProp(out, 'paddingY', n, null);
      }
    }
    return;
  }
  if (name === 'background') {
    const color = colorFromExpr(values[0] && values[0].expr);
    if (color) setProp(out, 'background', color, null);
    return;
  }
  if (name === 'clip') {
    const expr = values[0] && values[0].expr;
    if (expr && expr.includes('RoundedCornerShape')) {
      const radius = numberFromDimension(expr);
      if (radius != null) setProp(out, 'radius', radius, values[0]);
    }
    return;
  }
  if (name === 'size') {
    if (values.length === 1) {
      const n = sizeFromDimension(values[0].expr);
      const axisSpan = { start: argsStart, end: argsEnd, shared: values[0].expr };
      setProp(out, 'width', n, axisSpan);
      setProp(out, 'height', n, axisSpan);
    } else if (values.length >= 2) {
      setProp(out, 'width', sizeFromDimension(values[0].expr), values[0]);
      setProp(out, 'height', sizeFromDimension(values[1].expr), values[1]);
    }
    return;
  }
  if (name === 'width' || name === 'height') {
    setProp(out, name, sizeFromDimension(values[0] && values[0].expr), values[0]);
    return;
  }
  if (name === 'fillMaxWidth') { setProp(out, 'width', 'match', null); return; }
  if (name === 'fillMaxSize') { setProp(out, 'width', 'match'); setProp(out, 'height', 'match'); return; }
}

const FONT_WEIGHTS = { Bold: 700, SemiBold: 600, Medium: 500, Normal: 400, Light: 300, Thin: 100, ExtraBold: 800, Black: 900 };
const TEXT_ALIGN = { Left: 'start', Start: 'start', Center: 'center', Right: 'end', End: 'end' };

function readProps(call, src, masked) {
  const out = { props: {}, spans: {} };
  const args = parseArgs(src, masked, call);

  const fontSize = args.named.get('fontSize');
  if (fontSize) setProp(out, 'fontSize', numberFromDimension(fontSize.expr), fontSize);

  const fontWeight = args.named.get('fontWeight');
  if (fontWeight) {
    const named = /FontWeight\.([A-Za-z]+)/.exec(fontWeight.expr);
    const numeric = /(\d{3})/.exec(fontWeight.expr);
    const value = named ? FONT_WEIGHTS[named[1]] : numeric ? Number(numeric[1]) : null;
    if (value) setProp(out, 'fontWeight', value, fontWeight);
  }

  const color = args.named.get('color');
  if (color) {
    const hex = colorFromExpr(color.expr);
    if (hex) setProp(out, 'color', hex, color);
  }

  const maxLines = args.named.get('maxLines');
  if (maxLines) setProp(out, 'maxLines', numberFromDimension(maxLines.expr), maxLines);

  const textAlign = args.named.get('textAlign');
  if (textAlign) {
    const m = /TextAlign\.([A-Za-z]+)/.exec(textAlign.expr);
    if (m && TEXT_ALIGN[m[1]]) setProp(out, 'align', TEXT_ALIGN[m[1]], textAlign);
  }

  const lineHeight = args.named.get('lineHeight');
  if (lineHeight) setProp(out, 'lineHeight', numberFromDimension(lineHeight.expr), lineHeight);

  const contentDescription = args.named.get('contentDescription');
  if (contentDescription) setProp(out, 'describe', unquote(contentDescription.expr), contentDescription);

  const painter = args.named.get('painter');
  if (painter) {
    const m = /R\.drawable\.([A-Za-z0-9_]+)/.exec(painter.expr);
    if (m) setProp(out, 'image', m[1], painter);
  }

  // 圆角常写在 shape = RoundedCornerShape(6.dp)，不写在 modifier 里
  const shape = args.named.get('shape');
  if (shape && out.props.radius == null) {
    const m = /RoundedCornerShape\(\s*([0-9.]+)\.dp\s*\)/.exec(shape.expr);
    if (m) setProp(out, 'radius', Number(m[1]), shape);
  }

  // Material3 的底色写在 colors = CardDefaults.cardColors(containerColor = Color(0xFF..))
  const colors = args.named.get('colors');
  if (colors) {
    const m = /containerColor\s*=\s*(Color\(0x[0-9A-Fa-f]{8}\)|#[0-9A-Fa-f]{6,8})/.exec(colors.expr);
    if (m) {
      const hex = colorFromExpr(m[1]);
      if (hex) setProp(out, 'background', hex, colors);
    }
  }

  // 子项间距：Arrangement.spacedBy(8.dp)
  if (out.props.gap == null) {
    for (const key of ['verticalArrangement', 'horizontalArrangement']) {
      const arg = args.named.get(key);
      if (!arg) continue;
      const m = /spacedBy\(\s*([0-9.]+)\.dp/.exec(arg.expr);
      if (m) {
        setProp(out, 'gap', Number(m[1]), arg);
        break;
      }
    }
  }

  const modifier = args.named.get('modifier');
  if (modifier) parseModifierChain(src, masked, modifier.start, modifier.end, out);

  const text = firstStringArg(args);
  if (text) {
    out.text = unquote(text.expr);
    out.textSpan = { start: text.start, end: text.end };
  }

  return out;
}

function toNode(call, src, masked, file, parentId, index) {
  const { props, spans, text, textSpan } = readProps(call, src, masked);
  const id = call.varName || `${parentId ? `${parentId}/` : ''}${slug(call.type)}-${index}`;
  const node = makeNode({
    id,
    type: call.type,
    name: call.name,
    text: text || '',
    props,
    spans,
    source: { file, start: call.start, end: call.end, line: lineAt(src, call.start) },
    children: [],
  });
  if (textSpan) node.spans.text = textSpan;
  return node;
}

export function parsePage(dir, page) {
  const src = readText(page.file);
  const masked = maskKotlin(src);
  const fns = findComposables(src, masked);
  const fn = fns.find((f) => f.name === page.functionName) || fns[0];
  if (!fn) throw new Error(`页面 ${page.name} 里没有找到 @Composable 函数`);
  const calls = collectCalls(src, masked, fn.bodyStart, fn.bodyEnd);
  const roots = buildTree(calls);

  const convert = (call, parentId, index) => {
    const node = toNode(call, src, masked, page.file, parentId, index);
    node.children = (call.children || [])
      .sort((a, b) => a.start - b.start)
      .map((child, i) => convert(child, node.id, i));
    // 按钮的文案一般写在唯一那个子 Text 里：把它并进按钮，别在图层里重复出现
    if (node.type === 'Button' && node.children.length === 1 && node.children[0].type === 'Text') {
      const label = node.children[0];
      node.text = label.text;
      // 字号 / 颜色 / 字重通常写在子 Text 上，合并进来，否则属性面板会空着
      node.props = { ...label.props, ...node.props };
      node.spans = { ...label.spans, ...node.spans };
      node.children = [];
    }
    return node;
  };

  const top = roots.map((call, i) => convert(call, null, i));
  if (top.length === 1) return top[0];
  return makeNode({
    id: 'root',
    type: 'Column',
    name: page.functionName,
    source: { file: page.file, start: fn.bodyStart, end: fn.bodyEnd, line: lineAt(src, fn.bodyStart) },
    children: top,
  });
}

// 属性 -> 代码片段。value 是面板上的值。
export function writeProp(prop, value, span) {
  if (span?.shared !== undefined) {
    const dimension = value + '.dp';
    const original = span.shared;
    switch (prop) {
      case 'paddingX': return 'horizontal = ' + dimension + ', vertical = ' + original;
      case 'paddingY': return 'horizontal = ' + original + ', vertical = ' + dimension;
      case 'width': return 'width = ' + dimension + ', height = ' + original;
      case 'height': return 'width = ' + original + ', height = ' + dimension;
    }
  }
  switch (prop) {
    case 'fontSize': return `${value}.sp`;
    case 'lineHeight': return `${value}.sp`;
    case 'radius': return `RoundedCornerShape(${value}.dp)`;
    case 'padding':
    case 'paddingX':
    case 'paddingY':
    case 'width':
    case 'height': return `${value}.dp`;
    case 'color': return `Color(0xFF${String(value).replace('#', '').toUpperCase()})`;
    case 'background': return `Color(0xFF${String(value).replace('#', '').toUpperCase()})`;
    case 'fontWeight':
      return `FontWeight.${Object.keys(FONT_WEIGHTS).find((k) => FONT_WEIGHTS[k] === Number(value)) || 'Normal'}`;
    case 'text': {
      const escapes = { '\\': '\\\\', '"': '\\"', '$': '\\$', '\n': '\\n', '\r': '\\r', '\t': '\\t' };
      const literal = String(value).replace(/[\\"$\x00-\x1f]/g,
        (char) => escapes[char] ?? '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
      return '"' + literal + '"';
    }
    default: return null;
  }
}

export const capabilities = {
  read: ['text', 'fontSize', 'fontWeight', 'color', 'maxLines', 'lineHeight', 'align', 'padding', 'paddingX', 'paddingY', 'width', 'height', 'radius', 'background', 'image', 'describe'],
  write: ['text', 'fontSize', 'fontWeight', 'color', 'padding', 'paddingX', 'paddingY', 'width', 'height', 'radius'],
};
