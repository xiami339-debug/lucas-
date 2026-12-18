#!/usr/bin/env node
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const BASE_PATH = join(HERE, 'tokens.base.json');
const THEME_DIR = join(HERE, 'themes');

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

function hex2rgb(hex) {
  let s = String(hex).replace('#', '');
  if (s.length === 3) s = s.split('').map((c) => c + c).join('');
  if (!/^[0-9a-f]{6}$/i.test(s)) return null;
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}
function rgb2hex([r, g, b]) {
  return '#' + [r, g, b]
    .map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}
function mix(a, b, t) {
  const A = hex2rgb(a), B = hex2rgb(b);
  if (!A || !B) return a;
  return rgb2hex([A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t]);
}
function luminance(hex) {
  const c = hex2rgb(hex);
  if (!c) return 0.5;
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// 只填主色，其余 22 个颜色槽位自动派生
function derive(theme) {
  const out = { ...theme };
  const put = (k, v) => { if (out[k] === undefined) out[k] = v; };

  const accent = out['color.accent'];
  if (accent && hex2rgb(accent)) {
    put('color.on-accent', luminance(accent) > 0.6 ? '#111111' : '#FFFFFF');
    put('color.accent-pressed', mix(accent, '#000000', 0.15));
    put('color.accent-subtle', mix(accent, '#FFFFFF', 0.88));

    put('color.bg.base', mix(accent, '#FFFFFF', 0.97));
    put('color.bg.raised', '#FFFFFF');
    put('color.bg.sunken', mix(accent, '#FFFFFF', 0.93));
    put('color.bg.overlay', 'rgba(0,0,0,0.40)');

    const tp = mix(accent, '#111111', 0.92);
    put('color.text.primary', tp);
    put('color.text.secondary', mix(tp, '#FFFFFF', 0.45));
    put('color.text.tertiary', mix(tp, '#FFFFFF', 0.62));
    put('color.text.disabled', mix(tp, '#FFFFFF', 0.78));
    put('color.text.inverse', '#FFFFFF');

    put('color.border.default', mix(tp, '#FFFFFF', 0.88));
    put('color.border.strong', mix(tp, '#FFFFFF', 0.72));
  }

  const system = {
    'color.status.success': '#34C759',
    'color.status.warning': '#FF9500',
    'color.status.danger': '#FF3B30',
    'color.status.info': '#007AFF',
  };
  for (const [k, v] of Object.entries(system)) {
    put(k, v);
    put(k + '-subtle', mix(v, '#FFFFFF', 0.88));
  }

  put('font.family.sans', 'PingFang SC, -apple-system, sans-serif');
  return out;
}

export function listThemes() {
  return readdirSync(THEME_DIR)
    .filter((f) => f.endsWith('.json') && !f.startsWith('_'))
    .map((f) => f.replace(/\.json$/, ''));
}

export function loadTokens(themeName = 'default') {
  const base = readJson(BASE_PATH);
  const themePath = join(THEME_DIR, themeName + '.json');
  let theme;
  try {
    theme = readJson(themePath);
  } catch {
    throw new Error('找不到主题包：' + themePath + '。可用主题：' + listThemes().join(', '));
  }

  const resolved = derive(theme);
  const tokens = { ...base, ...resolved };
  tokens['font.family.sans'] = resolved['font.family.sans'];

  const required = base.$requiredThemeKeys || [];
  const missing = required.filter((k) => tokens[k] === undefined || tokens[k] === null);
  if (missing.length) {
    throw new Error('主题「' + themeName + '」缺少 ' + missing.length + ' 个颜色槽位：' + missing.join(', '));
  }

  delete tokens.$requiredThemeKeys;
  tokens.$theme = themeName;
  return tokens;
}

const COLOR_GROUPS = [
  ['主色', ['color.accent', 'color.on-accent', 'color.accent-pressed', 'color.accent-subtle']],
  ['文字', ['color.text.primary', 'color.text.secondary', 'color.text.tertiary', 'color.text.disabled', 'color.text.inverse']],
  ['背景', ['color.bg.base', 'color.bg.raised', 'color.bg.sunken', 'color.bg.overlay']],
  ['描边', ['color.border.default', 'color.border.strong']],
  ['功能色', ['color.status.success', 'color.status.warning', 'color.status.danger', 'color.status.info']],
];

export function canvasInfo(tokens, input) {
  const presets = tokens['layout.canvases'] || {};
  const dflt = tokens['layout.canvas.default'] || '1080x2340';
  const shape = (key, v) => ({
    key,
    width: v.width,
    height: v.height,
    scale: v.scale,
    ptWidth: Math.round((v.width / v.scale) * 100) / 100,
    ptHeight: Math.round((v.height / v.scale) * 100) / 100,
  });

  const raw = typeof input === 'string' ? input.trim() : '';
  if (raw && presets[raw]) return shape(raw, presets[raw]);

  let width = null;
  if (typeof input === 'number' && input > 0) width = input;
  else if (raw) {
    const m = /(\d+)\s*[x×*]\s*(\d+)/.exec(raw);
    if (m) width = Number(m[1]);
    else if (/^\d+$/.test(raw)) width = Number(raw);
  }
  if (!width) return shape(dflt, presets[dflt] || { width: 1080, height: 2340, scale: 3 });

  for (const [key, v] of Object.entries(presets)) {
    if (v.width === width) return shape(key, v);
  }
  const scale = width >= 1000 ? 3 : width >= 640 ? 2 : 1;
  return { key: width + 'px', width, height: null, scale, ptWidth: width / scale, ptHeight: null };
}

export function promptFragment(tokens, canvas) {
  const t = tokens;
  const c = canvasInfo(t, canvas);
  const s = c.scale;
  const px = (v) => Math.round(v * s * 100) / 100;
  const L = [];

  const sizeLine = c.height
    ? 'Canvas ' + c.width + 'x' + c.height + ' px = ' + c.ptWidth + 'x' + c.ptHeight + ' pt at ' + s + 'x. '
    : 'Canvas ' + c.width + ' px wide = ' + c.ptWidth + ' pt at ' + s + 'x. ';

  L.push('DESIGN TOKENS — closed set, mandatory. Every visual value you emit must come from this list.');
  L.push(sizeLine + 'All token values below are pt; multiply by ' + s + ' to write CSS px. Emit whole numbers only, every px value a multiple of ' + s + '.');
  L.push('QUICK CONVERSION at ' + s + 'x: nav ' + t['size.nav.height'] + 'pt = ' + px(t['size.nav.height']) + 'px | tabbar ' + t['size.tabbar.height'] + 'pt = ' + px(t['size.tabbar.height']) + 'px | button ' + t['size.button.height'] + 'pt = ' + px(t['size.button.height']) + 'px | body ' + t['textStyle.body'].size + 'pt = ' + px(t['textStyle.body'].size) + 'px | space.4 ' + t['space.4'] + 'pt = ' + px(t['space.4']) + 'px | card radius ' + t['radius.card'] + 'pt = ' + px(t['radius.card']) + 'px | min touch ' + t['size.touch.min'] + 'pt = ' + px(t['size.touch.min']) + 'px.');

  L.push('COLOR — use only these keys, never a raw hex outside them:');
  for (const [name, keys] of COLOR_GROUPS) {
    L.push('  ' + name + ': ' + keys.map((k) => k.replace('color.', '') + ' ' + t[k]).join(' | '));
  }
  L.push('  status subtle backgrounds: success ' + t['color.status.success-subtle'] + ' | warning ' + t['color.status.warning-subtle'] + ' | danger ' + t['color.status.danger-subtle'] + ' | info ' + t['color.status.info-subtle']);

  const styles = Object.keys(t).filter((k) => k.startsWith('textStyle.'));
  L.push('TYPE — pick a preset, never assemble your own size/weight:');
  for (const k of styles) {
    const s = t[k];
    L.push('  ' + k.replace('textStyle.', '') + ' ' + s.size + 'pt/' + s.weight + '/lh' + s.lineHeight + (s.tracking ? '/ls' + s.tracking : ''));
  }
  L.push('  font-family: ' + t['font.family.sans']);
  L.push('  weights allowed: 400, 500, 600 only.');

  L.push('SPACING — only these: ' + [1, 2, 3, 4, 5, 6, 7].map((i) => t['space.' + i]).join(', ') + '. Page margin ' + t['layout.page.margin'] + ', section gap ' + t['layout.section.gap'] + ', grid gutter ' + t['layout.grid.gutter'] + ' over ' + t['layout.grid.columns'] + ' columns.');
  L.push('RADIUS — ' + ['xs', 'sm', 'md', 'lg'].map((k) => k + ' ' + t['radius.' + k]).join(', ') + ', full ' + t['radius.full'] + '. Cards ' + t['radius.card'] + ', buttons ' + t['radius.button'] + ', inputs ' + t['radius.input'] + ', modals ' + t['radius.modal'] + '.');
  L.push('SHADOW — ' + ['1', '2', '3'].map((k) => 'L' + k + ' ' + t['shadow.' + k]).join(' | ') + '. Use L1 for inline cards, L2 for floating bars, L3 for modals. No other shadow.');
  L.push('COMPONENT SIZE — nav ' + t['size.nav.height'] + ', tabbar ' + t['size.tabbar.height'] + ', button ' + t['size.button.height'] + ', input ' + t['size.input.height'] + ', list row ' + t['size.listrow.height'] + ', min touch target ' + t['size.touch.min'] + '.');
  L.push('ICON — ' + t['size.icon.sm'] + '/' + t['size.icon.md'] + '/' + t['size.icon.lg'] + '/' + t['size.icon.xl'] + ', stroke ' + t['size.icon.stroke.sm'] + ' at 24pt and below, ' + t['size.icon.stroke.lg'] + ' above.');
  L.push('SAFE AREA — top ' + t['layout.safeArea.top.island'] + ' (dynamic island) or ' + t['layout.safeArea.top.notch'] + ' (notch), bottom ' + t['layout.safeArea.bottom'] + '.');
  L.push('STATE — disabled opacity ' + t['state.disabled.opacity'] + ', pressed overlay ' + t['state.pressed.overlay'] + ', hover overlay ' + t['state.hover.overlay'] + '.');
  L.push('MOTION — ' + t['motion.duration.fast'] + '/' + t['motion.duration.base'] + '/' + t['motion.duration.slow'] + 'ms, ease ' + t['motion.ease.standard'] + '.');
  L.push('RULES: no color outside the palette above; no border on cards unless shadow is absent; never use pure #000000 for text; one accent color per screen; every interactive element at least ' + t['size.touch.min'] + 'pt tall.');

  return L.join('\n');
}

export function colorFragment(tokens) {
  const t = tokens;
  const L = [];
  L.push('COLOR PALETTE — closed set, mandatory. Do not use any color outside these values.');
  for (const [name, keys] of COLOR_GROUPS) {
    L.push('  ' + name + ': ' + keys.map((k) => k.replace('color.', '') + ' ' + t[k]).join(' | '));
  }
  L.push('  status subtle backgrounds: success ' + t['color.status.success-subtle'] + ' | warning ' + t['color.status.warning-subtle'] + ' | danger ' + t['color.status.danger-subtle'] + ' | info ' + t['color.status.info-subtle']);
  L.push('  One accent per screen. Never pure #000000 for text. Cards are white surfaces on ' + t['color.bg.base'] + ' with ' + t['shadow.1'] + '.');
  return L.join('\n');
}

const isMain = process.argv[1] && process.argv[1].endsWith('tokens.mjs');
if (isMain) {
  const args = process.argv.slice(2);
  const get = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  if (args.includes('--canvases')) {
    const t = loadTokens(get('--theme') || 'default');
    const presets = t['layout.canvases'] || {};
    for (const [key, v] of Object.entries(presets)) {
      const s = v.scale;
      console.log(
        key.padEnd(11) + s + 'x  ' + (v.width / s) + 'x' + (v.height / s) + 'pt   nav ' +
        (44 * s) + 'px  body ' + (16 * s) + 'px  space4 ' + (16 * s) + 'px  card-r ' + (12 * s) + 'px'
      );
    }
  } else if (args.includes('--list')) {
    console.log(listThemes().join('\n'));
  } else {
    const theme = get('--theme') || 'default';
    const tokens = loadTokens(theme);
    const canvas = get('--canvas');
    const out = get('--out');
    if (args.includes('--prompt')) {
      const text = promptFragment(tokens, canvas);
      if (out) writeFileSync(out, text, 'utf8');
      else console.log(text);
    } else if (args.includes('--colors')) {
      const text = colorFragment(tokens);
      if (out) writeFileSync(out, text, 'utf8');
      else console.log(text);
    } else {
      const json = JSON.stringify(tokens, null, 2);
      if (out) writeFileSync(out, json, 'utf8');
      else console.log(json);
    }
  }
}
