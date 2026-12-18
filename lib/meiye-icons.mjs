// 美叶图标库（icons.meiye.art）接入：按概念检索矢量图标，并把页面里的占位符换成真实 PNG 图标。
// 只使用公开检索与素材接口；搜索结果和素材按内容哈希缓存在本地，避免重复请求对方服务。
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const MEIYE_ORIGIN = 'https://icons.meiye.art';
export const MEIYE_STYLES = ['线性', '面性', '双色', '多色', '其他'];
const DEFAULT_STYLE = '线性';
const DEFAULT_COLOR = '#333333';
const DEFAULT_SIZE = 24;
const MAX_ICONS = 8;
const SEARCH_TTL = 3 * 24 * 3600 * 1000;
const REQUEST_TIMEOUT = 20000;
const HEADERS = {
  'Accept-Language': 'zh-CN,zh;q=0.9',
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
};
// 占位符：<img src="meiye-icon:搜索" ...>，概念可带风格后缀 meiye-icon:搜索|面性
const PLACEHOLDER_TAG = /<img\b[^>]*\bsrc\s*=\s*(["'])meiye-icon:([^"']+)\1[^>]*>/gi;

function sha1(value) {
  return createHash('sha1').update(value).digest('hex');
}
function escapeAttr(value) {
  return String(value ?? '').replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
export function normalizeColor(value) {
  const text = String(value || '').trim();
  let match = text.match(/^#([0-9a-f]{3})$/i);
  if (match) return '#' + [...match[1]].map(char => char + char).join('').toLowerCase();
  match = text.match(/^#([0-9a-f]{6})$/i);
  return match ? '#' + match[1].toLowerCase() : '';
}
function styleColor(styleText) {
  const match = String(styleText || '').match(/(?:^|;)\s*color\s*:\s*(#[0-9a-f]{3,6})\b/i);
  return match ? normalizeColor(match[1]) : '';
}
function normalizeSize(value) {
  const number = parseFloat(String(value ?? ''));
  if (!Number.isFinite(number) || number <= 0) return DEFAULT_SIZE;
  return Math.round(Math.min(96, Math.max(12, number)));
}
function isPng(buffer) {
  return Boolean(buffer) && buffer.length > 24 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
}
function normalizeIcon(raw) {
  return {
    id: String(raw?.id || ''),
    title: String(raw?.title || ''),
    style: String(raw?.style || ''),
    category: String(raw?.category || ''),
    subcategory: String(raw?.subcategory || ''),
    tags: Array.isArray(raw?.tags) ? raw.tags.slice(0, 12).map(String) : [],
    license: String(raw?.license || ''),
    licenseUrl: String(raw?.licenseUrl || ''),
    author: String(raw?.author || ''),
    authorUrl: String(raw?.authorUrl || ''),
    collection: String(raw?.collection || ''),
    sourceUrl: String(raw?.sourceUrl || ''),
    previewInfo: raw?.previewInfo && typeof raw.previewInfo === 'object' ? raw.previewInfo : null,
  };
}
// 解析占位符里的“概念|风格”
export function parsePlaceholder(raw) {
  let text = String(raw || '').trim();
  try { text = decodeURIComponent(text); } catch {}
  const [keyword = '', style = ''] = text.split('|').map(part => part.trim());
  return { keyword, style: MEIYE_STYLES.includes(style) ? style : '' };
}
function tagAttrs(tag) {
  const body = tag.replace(/^<img\b/i, '').replace(/\/?\s*>$/, '');
  const attrs = [];
  const pattern = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = pattern.exec(body))) {
    attrs.push({ name: match[1].toLowerCase(), value: match[2] ?? match[3] ?? match[4] ?? '', raw: match[0] });
  }
  return attrs;
}
function attrValue(attrs, name) {
  return attrs.find(attr => attr.name === name)?.value ?? '';
}
function fallbackSvg(keyword, size, color) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${escapeAttr(color)}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" data-meiye-missing="${escapeAttr(keyword || 'icon')}"><rect x="4.5" y="4.5" width="15" height="15" rx="3.5"></rect></svg>`;
}

export function createMeiyeIcons({ fetcher = fetch, cacheDir = null, origin = process.env.MEIYE_BASE || MEIYE_ORIGIN } = {}) {
  const memory = new Map();

  async function readDisk(kind, key) {
    if (!cacheDir) return null;
    try { return await readFile(join(cacheDir, kind, key)); } catch { return null; }
  }
  async function writeDisk(kind, key, data) {
    if (!cacheDir) return;
    try {
      const dir = join(cacheDir, kind);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, key), data);
    } catch {}
  }
  async function readJson(key) {
    if (memory.has(key)) return memory.get(key).value;
    const raw = await readDisk('search', key + '.json');
    if (!raw) return null;
    try {
      const saved = JSON.parse(raw.toString('utf8'));
      if (Date.now() - saved.at > SEARCH_TTL) return null;
      memory.set(key, { value: saved.value });
      return saved.value;
    } catch { return null; }
  }
  async function writeJson(key, value) {
    memory.set(key, { value });
    await writeDisk('search', key + '.json', JSON.stringify({ at: Date.now(), value }));
  }

  async function request(url, { signal, buffer = false } = {}) {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT);
    let response;
    try {
      response = await fetcher(url, {
        headers: { ...HEADERS, Accept: buffer ? 'image/png,image/*;q=0.8' : 'application/json', Referer: origin + '/' },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      if (error?.name === 'TimeoutError') throw new Error('美叶图标库响应超时，请稍后重试。');
      throw new Error('无法连接美叶图标库，请检查网络后重试。');
    }
    if (!response.ok) {
      throw new Error(response.status === 429 ? '美叶图标库请求过于频繁，请稍后重试。' : '美叶图标库返回错误（' + response.status + '）。');
    }
    return buffer ? Buffer.from(await response.arrayBuffer()) : response.json();
  }

  async function search({ q = '', style = '', limit = 12, offset = 0, signal } = {}) {
    const keyword = String(q || '').trim().slice(0, 60);
    const safeLimit = Math.min(Math.max(Math.round(Number(limit)) || 12, 1), 100);
    const safeOffset = Math.max(Math.round(Number(offset)) || 0, 0);
    const styleValue = MEIYE_STYLES.includes(style) ? style : '';
    if (!keyword) return { query: '', style: styleValue, total: 0, icons: [], limit: safeLimit, offset: 0, hasMore: false };
    const key = sha1([keyword, styleValue, safeLimit, safeOffset].join('|'));
    const cached = await readJson(key);
    if (cached) return { ...cached, cached: true };
    const params = new URLSearchParams({ scope: 'public', grouped: '1', q: keyword, limit: String(safeLimit) });
    if (safeOffset) params.set('offset', String(safeOffset));
    if (styleValue) params.set('style', styleValue);
    const data = await request(origin + '/api/icons?' + params.toString(), { signal });
    const icons = (Array.isArray(data?.icons) ? data.icons : []).map(normalizeIcon).filter(icon => icon.id);
    const total = Number(data?.total) || icons.length;
    const hasMore = typeof data?.hasMore === 'boolean' ? data.hasMore && icons.length > 0 : safeOffset + icons.length < total;
    const value = { query: keyword, style: styleValue, total, icons, limit: safeLimit, offset: safeOffset, hasMore };
    await writeJson(key, value);
    return { ...value, cached: false };
  }

  async function asset({ id, color = '', signal } = {}) {
    const iconId = String(id || '').trim();
    if (!iconId || iconId.length > 200) throw new Error('图标编号无效。');
    const hex = normalizeColor(color);
    const key = sha1(iconId + '|' + hex);
    let buffer = memory.get('asset:' + key)?.buffer || await readDisk('assets', key + '.png');
    let cached = Boolean(buffer);
    if (!buffer) {
      const query = hex ? '?color=' + encodeURIComponent(hex) : '';
      buffer = await request(origin + '/api/icons/' + encodeURIComponent(iconId) + '/asset' + query, { signal, buffer: true });
      if (!isPng(buffer)) throw new Error('图标库返回的不是 PNG 素材。');
      memory.set('asset:' + key, { buffer });
      await writeDisk('assets', key + '.png', buffer);
    }
    return { id: iconId, color: hex, buffer, cached, dataUri: 'data:image/png;base64,' + buffer.toString('base64') };
  }

  async function lookup({ keyword, style, color }, signal) {
    const primary = normalizeColor(color) || DEFAULT_COLOR;
    let found = await search({ q: keyword, style: style || DEFAULT_STYLE, limit: 8, signal });
    let candidates = found.icons.filter(icon => icon.previewInfo?.canColor !== false);
    if (!candidates.length && style) {
      found = await search({ q: keyword, style: '', limit: 8, signal });
      candidates = found.icons.filter(icon => icon.previewInfo?.canColor !== false);
    }
    const icon = candidates[0] || found.icons[0];
    if (!icon) throw new Error('没有匹配的图标');
    const colorable = icon.previewInfo?.canColor !== false;
    const image = await asset({ id: icon.id, color: colorable ? primary : '', signal });
    return { icon, image, color: colorable ? primary : '' };
  }

  // 把 HTML 里的 meiye-icon:概念 占位符换成真实图标；匹配不到时退回简洁占位形状，避免破图。
  async function fill(html, { signal, maxIcons = MAX_ICONS, concurrency = 2, onProgress } = {}) {
    const source = String(html || '');
    const entries = [...source.matchAll(PLACEHOLDER_TAG)].map(match => {
      const attrs = tagAttrs(match[0]);
      const { keyword, style } = parsePlaceholder(match[2]);
      const color = normalizeColor(attrValue(attrs, 'data-color') || styleColor(attrValue(attrs, 'style'))) || DEFAULT_COLOR;
      const size = normalizeSize(attrValue(attrs, 'data-size') || attrValue(attrs, 'width') || attrValue(attrs, 'height'));
      return { keyword, style, color, size };
    }).filter(entry => entry.keyword);
    if (!entries.length) return { html: source, used: [], missing: [] };

    const unique = new Map();
    for (const entry of entries) {
      const key = entry.keyword + '|' + entry.style + '|' + entry.color;
      if (!unique.has(key)) unique.set(key, entry);
    }
    const resolved = new Map();
    const failed = new Map();
    const queue = [...unique.entries()].slice(0, maxIcons);
    for (const [key] of [...unique.entries()].slice(maxIcons)) failed.set(key, '超过单页自动匹配上限');

    let cursor = 0;
    async function worker() {
      while (cursor < queue.length) {
        signal?.throwIfAborted?.();
        const [key, entry] = queue[cursor++];
        try {
          onProgress?.(`正在从美叶图标库匹配「${entry.keyword}」…`);
          resolved.set(key, await lookup(entry, signal));
        } catch (error) {
          if (error?.name === 'AbortError') throw error;
          failed.set(key, error.message);
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(Math.max(concurrency, 1), queue.length) }, worker));

    const used = [];
    const missing = [];
    const output = source.replace(PLACEHOLDER_TAG, (tag, quote, rawKeyword) => {
      const attrs = tagAttrs(tag);
      const { keyword, style } = parsePlaceholder(rawKeyword);
      const color = normalizeColor(attrValue(attrs, 'data-color') || styleColor(attrValue(attrs, 'style'))) || DEFAULT_COLOR;
      const size = normalizeSize(attrValue(attrs, 'data-size') || attrValue(attrs, 'width') || attrValue(attrs, 'height'));
      const key = keyword + '|' + style + '|' + color;
      const found = resolved.get(key);
      if (!found) {
        if (keyword) missing.push({ keyword, style, reason: failed.get(key) || '没有匹配的图标' });
        return fallbackSvg(keyword, size, color);
      }
      const { icon, image } = found;
      if (!used.some(item => item.iconId === icon.id)) {
        used.push({
          keyword, style, color, size,
          iconId: icon.id, title: icon.title, collection: icon.collection,
          author: icon.author, license: icon.license, licenseUrl: icon.licenseUrl, sourceUrl: icon.sourceUrl,
        });
      }
      const skip = new Set(['src', 'data-color', 'data-size', 'data-meiye-icon', 'data-meiye-id', 'data-meiye-license', 'data-meiye-author', 'data-meiye-license-url']);
      const kept = attrs.filter(attr => !skip.has(attr.name)).map(attr => attr.raw);
      const hasWidth = attrs.some(attr => attr.name === 'width' && /^\d/.test(attr.value));
      const hasHeight = attrs.some(attr => attr.name === 'height' && /^\d/.test(attr.value));
      const built = [`src="${image.dataUri}"`];
      if (!hasWidth) built.push(`width="${size}"`);
      if (!hasHeight) built.push(`height="${size}"`);
      built.push(`data-meiye-icon="${escapeAttr(keyword)}"`, `data-meiye-id="${escapeAttr(icon.id)}"`);
      if (icon.license) built.push(`data-meiye-license="${escapeAttr(icon.license)}"`);
      if (icon.author) built.push(`data-meiye-author="${escapeAttr(icon.author)}"`);
      if (icon.licenseUrl) built.push(`data-meiye-license-url="${escapeAttr(icon.licenseUrl)}"`);
      return '<img' + (kept.length ? ' ' + kept.join(' ') : '') + ' ' + built.join(' ') + '>';
    });
    const seen = new Set();
    const missingUnique = missing.filter(item => {
      const key = item.keyword + '|' + item.style;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return { html: output, used, missing: missingUnique };
  }

  return { search, asset, fill };
}
