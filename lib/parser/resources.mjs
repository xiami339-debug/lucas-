// 资源解析：@color / @dimen / @string -> 具体值
// 只解析 res/values/*.xml 里的简单定义，够用且不会误判。

import fs from 'node:fs';
import path from 'node:path';
import { parseXmlDocument, firstElement } from './xml-parser.mjs';

const ANDROID_COLORS = {
  white: '#FFFFFF', black: '#000000', red: '#FF0000', green: '#00FF00',
  blue: '#0000FF', gray: '#888888', grey: '#888888', yellow: '#FFFF00',
  cyan: '#00FFFF', magenta: '#FF00FF', transparent: '#00000000',
};

export function loadResources(resDir) {
  const res = { colors: {}, dimens: {}, strings: {}, raw: {} };
  if (!resDir) return res;
  const valuesDir = path.join(resDir, 'values');
  let files = [];
  try {
    files = fs.readdirSync(valuesDir).filter((f) => f.endsWith('.xml'));
  } catch {
    return res;
  }
  for (const file of files) {
    const src = fs.readFileSync(path.join(valuesDir, file), 'utf8');
    const doc = parseXmlDocument(src);
    const el = firstElement(doc);
    if (!el) continue;
    for (const child of el.children) {
      if (child.type !== 'element') continue;
      const name = child.attrs['name'] && child.attrs['name'].value;
      if (!name) continue;
      const text = child.children.filter((c) => c.type === 'text').map((c) => c.text).join('').trim();
      if (!text) continue;
      if (child.tag === 'color') res.colors[name] = text;
      else if (child.tag === 'dimen') res.dimens[name] = text;
      else if (child.tag === 'string') res.strings[name] = text;
    }
  }
  return res;
}

export function resolveValue(value, res) {
  if (!value) return value;
  const raw = String(value).trim();
  if (!raw.startsWith('@') && !raw.startsWith('?')) return raw;

  const ref = /^@(?:\+)?(?:android:)?([a-z]+)\/(.+)$/.exec(raw);
  if (!ref) return null;
  const [, kind, name] = ref;
  if (raw.startsWith('@android:')) {
    if (kind === 'color') return ANDROID_COLORS[name] || null;
    return null;
  }
  if (kind === 'color') return res.colors[name] || null;
  if (kind === 'dimen') return res.dimens[name] || null;
  if (kind === 'string') return res.strings[name] || null;
  return null;
}
