// 极简 XML 解析器：保留每个属性的值在原文中的字符区间，用于写回。
// 不追求完整 XML 规范，只覆盖 Android 布局文件用得到的部分。

export function parseXmlDocument(src) {
  const root = { type: 'document', tag: '#document', attrs: {}, children: [], start: 0, end: src.length };
  const stack = [root];
  let i = 0;

  const pushText = (text, start, end) => {
    if (!text.trim()) return;
    stack[stack.length - 1].children.push({ type: 'text', text: text.trim(), start, end });
  };

  while (i < src.length) {
    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4);
      i = end < 0 ? src.length : end + 3;
      continue;
    }
    if (src.startsWith('<?', i)) {
      const end = src.indexOf('?>', i + 2);
      i = end < 0 ? src.length : end + 2;
      continue;
    }
    if (src.startsWith('<![CDATA[', i)) {
      const end = src.indexOf(']]>', i + 9);
      pushText(src.slice(i + 9, end < 0 ? src.length : end), i, end < 0 ? src.length : end);
      i = end < 0 ? src.length : end + 3;
      continue;
    }
    if (src[i] === '<') {
      if (src[i + 1] === '/') {
        const end = src.indexOf('>', i);
        const name = src.slice(i + 2, end).trim();
        for (let k = stack.length - 1; k > 0; k -= 1) {
          if (stack[k].tag === name) {
            stack[k].end = end + 1;
            stack.length = k;
            break;
          }
        }
        i = end < 0 ? src.length : end + 1;
        continue;
      }
      const tagEnd = findTagEnd(src, i);
      const elem = parseStartTag(src, i, tagEnd);
      stack[stack.length - 1].children.push(elem);
      if (!elem.selfClosing) stack.push(elem);
      i = tagEnd + 1;
      continue;
    }
    const next = src.indexOf('<', i);
    const end = next < 0 ? src.length : next;
    pushText(src.slice(i, end), i, end);
    i = end;
  }
  return root;
}

function findTagEnd(src, from) {
  let quote = null;
  for (let i = from; i < src.length; i += 1) {
    const c = src[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '>') {
      return i;
    }
  }
  return src.length - 1;
}

function parseStartTag(src, from, to) {
  const raw = src.slice(from, to + 1);
  const nameMatch = /^<\s*([A-Za-z0-9_:.\-]+)/.exec(raw);
  const tag = nameMatch ? nameMatch[1] : '';
  const attrs = {};
  const attrRe = /([A-Za-z0-9_:.\-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let m = attrRe.exec(raw);
  while (m) {
    const value = m[3] != null ? m[3] : m[4];
    const valueStart = from + m.index + m[0].length - value.length - 1;
    attrs[m[1]] = { value, start: valueStart, end: valueStart + value.length };
    m = attrRe.exec(raw);
  }
  const selfClosing = /\/\s*>$/.test(raw);
  return { type: 'element', tag, attrs, children: [], start: from, end: to + 1, selfClosing };
}

export function firstElement(doc) {
  return doc.children.find((c) => c.type === 'element') || null;
}
