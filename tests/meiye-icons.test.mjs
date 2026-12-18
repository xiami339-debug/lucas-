import test from 'node:test';
import assert from 'node:assert/strict';
import { createMeiyeIcons, parsePlaceholder, normalizeColor } from '../lib/meiye-icons.mjs';

const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(24, 1)]);
const icon = { id: 'icon-search', title: '放大镜搜索', style: '线性', category: '界面操作', author: 'Eric', license: 'CC0-1.0', collection: '界面图标', tags: ['搜索'], previewInfo: { canColor: true } };

function mockApi(calls) {
  return async url => {
    const text = String(url);
    calls.push(text);
    if (text.includes('/api/icons?')) {
      const query = new URL(text).searchParams;
      return Response.json({ icons: query.get('q') === '搜索' ? [icon] : [], total: query.get('q') === '搜索' ? 1 : 0 });
    }
    if (text.includes('/asset')) return new Response(png, { status: 200, headers: { 'Content-Type': 'image/png' } });
    throw new Error('unexpected ' + text);
  };
}

test('搜索使用公开分组检索并带风格，结果会缓存', async () => {
  const calls = [];
  const api = createMeiyeIcons({ fetcher: mockApi(calls) });
  const first = await api.search({ q: '搜索', style: '线性', limit: 6 });
  assert.equal(first.icons[0].title, '放大镜搜索');
  assert.equal(first.cached, false);
  const query = new URL(calls[0]).searchParams;
  assert.equal(query.get('scope'), 'public');
  assert.equal(query.get('grouped'), '1');
  assert.equal(query.get('q'), '搜索');
  assert.equal(query.get('style'), '线性');
  const second = await api.search({ q: '搜索', style: '线性', limit: 6 });
  assert.equal(second.cached, true);
  assert.equal(calls.length, 1);
});

test('占位符替换为真实 PNG 图标，并保留属性与许可信息', async () => {
  const calls = [];
  const api = createMeiyeIcons({ fetcher: mockApi(calls) });
  const html = '<p><img class="nav-icon" src="meiye-icon:搜索" alt="搜索" width="24" height="24" data-color="#6244D4"></p>';
  const result = await api.fill(html);
  assert.equal(result.used.length, 1);
  assert.equal(result.missing.length, 0);
  assert.equal(result.used[0].iconId, 'icon-search');
  assert.match(result.html, /src="data:image\/png;base64,/);
  assert.match(result.html, /class="nav-icon"/);
  assert.match(result.html, /alt="搜索"/);
  assert.match(result.html, /width="24" height="24"/);
  assert.match(result.html, /data-meiye-icon="搜索"/);
  assert.match(result.html, /data-meiye-license="CC0-1.0"/);
  assert.match(result.html, /data-meiye-author="Eric"/);
  assert.doesNotMatch(result.html, /data-color/);
  assert.ok(calls.some(url => url.includes('/asset?color=%236244d4')), calls.join('\n'));
  const again = await api.fill(html);
  assert.equal(again.used.length, 1);
  assert.equal(calls.filter(url => url.includes('/api/icons?')).length, 1);
});

test('概念未命中时退回占位形状而不是破图', async () => {
  const api = createMeiyeIcons({ fetcher: mockApi([]) });
  const result = await api.fill('<img src="meiye-icon:不存在的概念" alt="无" width="20" height="20" data-color="#999">');
  assert.equal(result.used.length, 0);
  assert.deepEqual(result.missing.map(item => item.keyword), ['不存在的概念']);
  assert.match(result.html, /<svg width="20" height="20"/);
  assert.match(result.html, /data-meiye-missing="不存在的概念"/);
  assert.match(result.html, /stroke="#999999"/);
  assert.doesNotMatch(result.html, /meiye-icon:/);
});

test('占位符支持风格后缀与编码，颜色和尺寸可归一化', async () => {
  assert.deepEqual(parsePlaceholder('%E6%90%9C%E7%B4%A2%7C%E9%9D%A2%E6%80%A7'), { keyword: '搜索', style: '面性' });
  assert.deepEqual(parsePlaceholder('搜索|未知'), { keyword: '搜索', style: '' });
  assert.equal(normalizeColor('#AbC'), '#aabbcc');
  assert.equal(normalizeColor('red'), '');
  const calls = [];
  const api = createMeiyeIcons({ fetcher: mockApi(calls) });
  const result = await api.fill('<img src="meiye-icon:搜索%7C%E7%BA%BF%E6%80%A7" data-color="#ABC" data-size="28" alt="">');
  assert.equal(result.used[0].size, 28);
  assert.match(result.html, /width="28" height="28"/);
  assert.ok(calls[0].includes('style=' + encodeURIComponent('线性')));
  assert.ok(calls.some(url => url.includes('/asset?color=%23aabbcc')));
});

test('搜索支持 offset 分页并返回 hasMore，便于滚动加载更多', async () => {
  const calls = [];
  const fetcher = async url => {
    const text = String(url); calls.push(text);
    const query = new URL(text).searchParams;
    const offset = Number(query.get('offset') || 0), limit = Number(query.get('limit'));
    const total = 30;
    const icons = Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, i) => ({ id: 'icon-' + (offset + i), title: '图标' + (offset + i) }));
    return Response.json({ icons, total, hasMore: offset + icons.length < total });
  };
  const api = createMeiyeIcons({ fetcher });
  const first = await api.search({ q: '我', limit: 24 });
  assert.equal(first.icons.length, 24); assert.equal(first.total, 30); assert.equal(first.hasMore, true);
  assert.equal(new URL(calls[0]).searchParams.get('offset'), null);
  const second = await api.search({ q: '我', limit: 24, offset: 24 });
  assert.equal(second.icons.length, 6); assert.equal(second.hasMore, false);
  assert.equal(new URL(calls[1]).searchParams.get('offset'), '24');
  assert.equal(second.icons[0].id, 'icon-24');
  assert.equal(calls.length, 2);
});
