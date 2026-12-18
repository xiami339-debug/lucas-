// Kotlin 源码的位置分析工具
// 只做词法层面的处理，不引入编译器依赖：注释和字符串内容会被「抹成空格」，
// 但每个字符的下标保持不变 —— 这样正则命中位置可以直接用来切片写回。

// 把注释、字符串内容替换成空格，长度与原文完全一致。
// 引号本身保留，所以 "" 仍能被识别成字符串字面量。
export function maskKotlin(src) {
  const out = src.split('');
  let i = 0;
  const blank = (idx) => {
    if (idx < out.length && out[idx] !== '\n') out[idx] = ' ';
  };
  while (i < src.length) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') { blank(i); i += 1; }
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      blank(i); blank(i + 1); i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { blank(i); i += 1; }
      if (i < src.length) { blank(i); blank(i + 1); i += 2; }
      continue;
    }
    if (c === '"') {
      // 三引号原始字符串
      if (src[i + 1] === '"' && src[i + 2] === '"') {
        i += 3;
        while (i < src.length) {
          if (src[i] === '"' && src[i + 1] === '"' && src[i + 2] === '"') { i += 3; break; }
          blank(i); i += 1;
        }
        continue;
      }
      i += 1; // 开引号保留
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\') { blank(i); blank(i + 1); i += 2; continue; }
        blank(i); i += 1;
      }
      i += 1; // 闭引号保留
      continue;
    }
    if (c === "'") {
      i += 1;
      while (i < src.length && src[i] !== "'") {
        if (src[i] === '\\') { blank(i); blank(i + 1); i += 2; continue; }
        blank(i); i += 1;
      }
      i += 1;
      continue;
    }
    i += 1;
  }
  return out.join('');
}

// 从 openIndex 处的 '(' / '{' / '[' 出发，返回配对字符的下标；找不到返回 -1
export function matchPair(text, openIndex) {
  const pairs = { '(': ')', '{': '}', '[': ']' };
  const open = text[openIndex];
  const close = pairs[open];
  if (!close) return -1;
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    if (text[i] === open) depth += 1;
    else if (text[i] === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// 在 [from, to) 区间里按顶层逗号切分，返回带绝对下标的片段
export function splitTopLevel(masked, from, to) {
  const parts = [];
  let depth = 0;
  let start = from;
  for (let i = from; i < to; i += 1) {
    const c = masked[i];
    if (c === '(' || c === '[' || c === '{') depth += 1;
    else if (c === ')' || c === ']' || c === '}') depth -= 1;
    else if (c === ',' && depth === 0) {
      parts.push({ start, end: i });
      start = i + 1;
    }
  }
  if (start < to) parts.push({ start, end: to });
  return parts;
}

// 在片段里找顶层赋值等号（排除 == != >= <= => =）
export function findAssign(masked, from, to) {
  let depth = 0;
  for (let i = from; i < to; i += 1) {
    const c = masked[i];
    if (c === '(' || c === '[' || c === '{') depth += 1;
    else if (c === ')' || c === ']' || c === '}') depth -= 1;
    else if (c === '=' && depth === 0) {
      const prev = masked[i - 1];
      const next = masked[i + 1];
      if (next === '=' || next === '>') continue;
      if (prev === '=' || prev === '!' || prev === '<' || prev === '>') continue;
      return i;
    }
  }
  return -1;
}

export function lineAt(src, index) {
  let line = 1;
  for (let i = 0; i < index && i < src.length; i += 1) {
    if (src[i] === '\n') line += 1;
  }
  return line;
}

export function trimRange(src, start, end) {
  let a = start;
  let b = end;
  while (a < b && /\s/.test(src[a])) a += 1;
  while (b > a && /\s/.test(src[b - 1])) b -= 1;
  return { start: a, end: b };
}

// 读取 Kotlin 普通字符串的转义，原始字符串不做处理。
export function unquote(text) {
  const t = String(text).trim();
  if (t.startsWith('"""') && t.endsWith('"""')) return t.slice(3, -3);
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    const escapes = { n: '\n', t: '\t', r: '\r', b: '\b' };
    return t.slice(1, -1).replace(/\\(?:u([0-9a-f]{4})|([ntrb"'\\$]))/gi,
      (_, hex, char) => hex ? String.fromCharCode(parseInt(hex, 16)) : (escapes[char] ?? char));
  }
  return t;
}
