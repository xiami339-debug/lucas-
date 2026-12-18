import { createHash } from 'node:crypto';

// Figma「设计规范」包（design-spec/1）→ 工作台原生页面数据。
// 规范里的坐标、字号、描边都是画板 px（如 1080 宽），工作台按 393dp 逻辑宽度等比换算。
// 坐标语义（按真实规范数据核对）：
// - FRAME / INSTANCE / COMPONENT 建立自己的局部坐标系：其直接子节点 x/y 相对该容器左上角；
// - GROUP / BOOLEAN_OPERATION 不建立坐标系：它们与子孙节点的 x/y 处在同一个（最近 Frame 的）坐标系里；
// - rotation 是 Figma 度（正值逆时针），绕节点本地原点旋转，子节点坐标是旋转前的本地坐标；
// - 工作台原生节点 x/y 相对父容器左上角，rotation 相对父级（Compose 的 rotationZ 会把子级一起旋转）。
// 输出时统一换算成「中心点 → 相对父容器左上角的偏移 + 相对旋转」。
export const DESIGN_SPEC_LOGICAL_WIDTH = 393;
const IMAGE_DATA = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const FONT_WEIGHTS = new Set([100, 200, 300, 400, 500, 600, 700, 800, 900]);
const STYLE_WEIGHTS = {
  thin: 100, extralight: 200, ultralight: 200, light: 300, regular: 400, normal: 400, book: 400,
  medium: 500, semibold: 600, demibold: 600, bold: 700, extrabold: 800, ultrabold: 800, black: 900, heavy: 900,
};

export function summarizeDesignSpec(spec) {
  const meta = spec?.meta || {};
  const seen = new Set();
  const screens = [];
  for (const screen of Array.isArray(spec?.screens) ? spec.screens : []) {
    const id = String(screen?.id || '');
    const width = Math.round(Number(screen?.width) || 0);
    const height = Math.round(Number(screen?.height) || 0);
    if (!id || seen.has(id) || width <= 0 || height <= 0) continue;
    seen.add(id);
    screens.push({ id, name: String(screen?.name || '画板').slice(0, 60), width, height, page: String(screen?.page || '') });
  }
  return {
    name: String(meta.file?.name || meta.name || '设计规范').slice(0, 60),
    exportedAt: String(meta.exportedAt || ''),
    schema: String(meta.schema || ''),
    screens,
    fontCount: Array.isArray(spec?.tokens?.fonts) ? spec.tokens.fonts.length : 0,
    colorCount: Array.isArray(spec?.tokens?.colors) ? spec.tokens.colors.length : 0,
    stringCount: Array.isArray(spec?.tokens?.strings) ? spec.tokens.strings.length : 0,
  };
}

// 粗略估算一个画板的节点数：用于同名画板（多个变体）时挑选最完整的一份。
export function effectiveNodeCount(node) {
  if (!node || typeof node !== 'object') return 0;
  if (node.iconFile || (Array.isArray(node.fills) && node.fills.some(fill => fill && fill.type === 'IMAGE' && fill.imageFile))) return 1;
  const kids = (Array.isArray(node.children) ? node.children : []).filter(child => child && child.visible !== false);
  if (!kids.length) return 1;
  return 1 + kids.reduce((sum, child) => sum + effectiveNodeCount(child), 0);
}

export function designSpecNative(spec, screen, assets = {}, options = {}) {
  if (!spec || typeof spec !== 'object') throw new Error('缺少设计规范数据。');
  if (!screen || typeof screen !== 'object') throw new Error('缺少要还原的设计规范画板。');
  const logicalWidth = Number(options.logicalWidth) || DESIGN_SPEC_LOGICAL_WIDTH;
  const ratio = logicalWidth / Math.max(1, Number(screen.width) || 1080);
  const int = value => Math.round(Number(value) || 0);
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const idPrefix = String(options.idPrefix || 'ds-');
  const usedIds = new Set();
  const warnings = [];
  const warnSeen = new Set();
  const warn = text => {
    if (!text || warnSeen.has(text) || warnings.length >= 36) return;
    warnSeen.add(text);
    warnings.push(text);
  };
  const assetRefs = [];
  let nodeCount = 0;
  let approxVectors = 0;
  let skippedNodes = 0;
  let gradientStrokes = 0;
  let innerShadows = 0;
  let mixedTexts = 0;
  const missingAssets = [];

  function makeId(raw) {
    const base = String(raw ?? 'node').replace(/[^a-zA-Z0-9_-]/g, '_') || 'node';
    let id = idPrefix + base;
    if (id.length > 80) {
      const hash = createHash('sha1').update(String(raw)).digest('hex').slice(0, 6);
      id = (idPrefix + base).slice(0, 73) + '_' + hash;
    }
    let candidate = id;
    let suffix = 1;
    while (usedIds.has(candidate)) candidate = id.slice(0, 76) + '_' + (++suffix);
    usedIds.add(candidate);
    return candidate;
  }

  function withAlpha(color, alpha) {
    const hex = String(color || '#000000').replace('#', '').replace(/[^0-9a-fA-F]/g, '');
    const rgb = hex.length === 8 ? hex.slice(2) : hex.slice(0, 6).padEnd(6, '0');
    const a = clamp(Math.round((Number.isFinite(alpha) ? alpha : 1) * 255), 0, 255);
    return ('#' + a.toString(16).padStart(2, '0') + rgb).toLowerCase();
  }

  function colorOf(fill) {
    if (!fill || fill.visible === false) return undefined;
    const argb = String(fill.argb || '').replace('#', '');
    if (/^[0-9a-fA-F]{8}$/.test(argb)) {
      const alpha = argb.slice(0, 2).toLowerCase();
      return alpha === 'ff' ? '#' + argb.slice(2).toLowerCase() : '#' + argb.toLowerCase();
    }
    const raw = String(fill.hex || '').replace('#', '');
    if (/^[0-9a-fA-F]{6}$/.test(raw)) {
      const alpha = Number(fill.alpha);
      if (fill.alpha !== undefined && Number.isFinite(alpha) && alpha < 1) return withAlpha('#' + raw, alpha);
      return '#' + raw.toLowerCase();
    }
    return undefined;
  }

  // 找第一个可见且不透明的纯色填充（文字颜色可能挂在节点 fills 上，也可能在旧版数据/测试里挂在 text.fills 上）。
  function solidColorOf(fills) {
    for (const fill of Array.isArray(fills) ? fills : []) {
      if (!fill || fill.visible === false) continue;
      if (fill.type && String(fill.type).toUpperCase() !== 'SOLID') continue;
      const color = colorOf(fill);
      if (color && color !== '#00000000') return color;
    }
    return undefined;
  }

  // 规范里渐变矩阵把「节点归一化坐标」映射到渐变空间（渐变沿 g.x 从 0 到 1）。
  // 因此线性渐变的物体空间方向就是矩阵第一行的 (a,b)，角度 0° 向右、90° 向下。
  function gradientOf(fill) {
    if (!fill || fill.visible === false || !String(fill.type || '').startsWith('GRADIENT')) return undefined;
    const stops = (Array.isArray(fill.stops) ? fill.stops : [])
      .map(stop => ({
        position: int(clamp(Number(stop?.position) || 0, 0, 1) * 100),
        color: colorOf(stop),
      }))
      .filter(stop => stop.color && stop.color !== '#00000000')
      .sort((a, b) => a.position - b.position)
      .slice(0, 8);
    if (stops.length < 2) return undefined;
    const kind = String(fill.kind || 'LINEAR').toUpperCase();
    if (kind === 'RADIAL' || kind === 'DIAMOND') return { type: 'radial', stops };
    if (kind === 'ANGULAR' || kind === 'CONIC') return { type: 'angular', stops };
    let angle = 90;
    const m = Array.isArray(fill.transform) ? fill.transform : null;
    if (m && Array.isArray(m[0])) {
      const a = Number(m[0][0]), b = Number(m[0][1]);
      if (Math.abs(a) + Math.abs(b) > 1e-6) angle = Math.round(Math.atan2(b, a) * 180 / Math.PI);
    }
    return { type: 'linear', angle, stops };
  }

  function androidFamily(family) {
    const name = String(family || '').trim();
    if (!name) return undefined;
    const tokens = Array.isArray(spec.tokens?.fonts) ? spec.tokens.fonts : [];
    const found = tokens.find(item => String(item?.family || '').toLowerCase() === name.toLowerCase());
    const hint = `${name} ${found?.androidFamily || ''}`.toLowerCase();
    if (/mono|code|等宽/.test(hint)) return 'monospace';
    if (/serif|song|宋|明朝/.test(hint) && !/sans-serif/.test(hint)) return 'serif';
    if (/cursive|hand|楷|行书/.test(hint)) return 'cursive';
    return 'sans-serif';
  }

  // figma 的 text.fontWeight 经常写死 400，真实字重体现在 fontStyle（Semibold / Medium / Bold…）。
  function weightOf(textObj) {
    const style = String(textObj?.fontStyle || '').toLowerCase().replace(/[\s_-]/g, '');
    if (STYLE_WEIGHTS[style]) return STYLE_WEIGHTS[style];
    const weight = Math.round(Number(textObj?.fontWeight));
    return FONT_WEIGHTS.has(weight) ? weight : 400;
  }

  function assetOf(file) {
    const value = assets?.[file];
    if (typeof value === 'string') return { src: IMAGE_DATA.test(value) ? value : undefined };
    if (value && typeof value === 'object') {
      return {
        src: IMAGE_DATA.test(value.src) ? value.src : undefined,
        width: Number(value.width) > 0 ? Number(value.width) : undefined,
        height: Number(value.height) > 0 ? Number(value.height) : undefined,
      };
    }
    return {};
  }

  // 屏幕坐标（y 向下）里把向量按 Figma 角度旋转：正值逆时针。
  const rotateVec = (degrees, x, y) => {
    const rad = -degrees * Math.PI / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    return { x: x * c - y * s, y: x * s + y * c };
  };
  // 节点未旋转盒子中心在其父坐标系里的位置（绕本地原点旋转）。
  const centerOf = n => {
    const half = rotateVec(Number(n.rotation) || 0, (Number(n.width) || 0) / 2, (Number(n.height) || 0) / 2);
    return { x: (Number(n.x) || 0) + half.x, y: (Number(n.y) || 0) + half.y };
  };
  const boxTopLeftDp = (n, widthDp, heightDp) => {
    const center = centerOf(n);
    return { left: Math.round(center.x * ratio - widthDp / 2), top: Math.round(center.y * ratio - heightDp / 2) };
  };
  // Figma 旋转正值逆时针；Compose rotationZ 正值顺时针，所以取相反数。
  const composeAngle = figmaDegrees => {
    const value = ((-figmaDegrees % 360) + 540) % 360 - 180;
    return Math.round(value === -180 ? 180 : value);
  };

  function collectEffects(node, props, surface) {
    const shadows = [];
    let blur = 0;
    for (const effect of Array.isArray(node.effects) ? node.effects : []) {
      if (!effect || effect.visible === false) continue;
      if (effect.type === 'DROP_SHADOW') {
        if (!surface) continue;
        if (shadows.length >= 4) continue;
        const alpha = effect.alpha === undefined ? 1 : Number(effect.alpha);
        if (!(alpha > 0)) continue;
        const item = {
          x: clamp(int(Number(effect.x) * ratio), -400, 400),
          y: clamp(int(Number(effect.y) * ratio), -400, 400),
          blur: clamp(int(Number(effect.radius) * ratio), 0, 120),
          spread: clamp(int(Number(effect.spread || 0) * ratio), -100, 100),
          color: withAlpha(effect.color || '#000000', alpha),
        };
        if (item.x || item.y || item.blur || item.spread) shadows.push(item);
      } else if (effect.type === 'LAYER_BLUR') {
        const radius = clamp(int(Number(effect.radius) * ratio), 0, 60);
        if (radius > 0) blur = Math.max(blur, radius);
      } else if (effect.type === 'INNER_SHADOW') {
        innerShadows++;
      }
    }
    if (shadows.length) props.shadows = shadows;
    if (blur) props.blur = blur;
  }

  function applyShape(node, props, { image = false } = {}) {
    const fills = (Array.isArray(node.fills) ? node.fills : []).filter(fill => fill && fill.visible !== false);
    if (!image) {
      let top;
      for (const fill of [...fills].reverse()) {
        if (String(fill.type || '').startsWith('GRADIENT')) { const gradient = gradientOf(fill); if (gradient) { top = { gradient }; break; } }
        else if (fill.type === 'SOLID') {
          const color = colorOf(fill);
          if (color && color !== '#00000000') { top = { background: color }; break; }
        }
      }
      if (top?.gradient) props.gradient = top.gradient;
      else if (top?.background) props.background = top.background;
    }
    if (node.type === 'ELLIPSE') props.ellipse = true;
    else if (typeof node.radius === 'number') {
      const radius = clamp(int(Number(node.radius) * ratio), 0, 200);
      if (radius > 0) props.radius = radius;
    } else if (Array.isArray(node.radius)) {
      const corners = node.radius.map(Number).filter(Number.isFinite);
      if (corners.length) {
        const radius = clamp(int(Math.max(...corners) * ratio), 0, 200);
        if (radius > 0) props.radius = radius;
        if (corners.some(value => Math.abs(value - corners[0]) > 0.01)) warn('四角圆角不一致的图层已按最大圆角还原。');
      }
    }
    const strokes = (Array.isArray(node.strokes) ? node.strokes : []).filter(stroke => stroke && stroke.visible !== false && (stroke.type !== 'SOLID' || colorOf(stroke) !== '#00000000'));
    const stroke = strokes[0];
    const rawWeight = Number(node.strokeWeight === undefined ? 1 : node.strokeWeight);
    if (stroke && rawWeight > 0) {
      let strokeColor;
      if (String(stroke.type || '').startsWith('GRADIENT')) {
        gradientStrokes++;
        strokeColor = colorOf(Array.isArray(stroke.stops) ? stroke.stops[0] : null);
      } else strokeColor = colorOf(stroke);
      strokeColor = strokeColor || '#000000';
      const weight = clamp(int(rawWeight * ratio), 1, 24);
      if (image) {
        props.borderWidth = Math.min(12, weight);
        props.borderColor = strokeColor;
      } else {
        props.strokeWidth = weight;
        props.strokeColor = strokeColor;
        props.strokeAlign = ({ INSIDE: 'inside', OUTSIDE: 'outside' })[String(node.strokeAlign || '').toUpperCase()] || 'center';
        props.strokeJoin = ({ ROUND: 'round', BEVEL: 'bevel' })[String(node.strokeJoin || '').toUpperCase()] || 'miter';
        props.strokeCap = ({ ROUND: 'round', SQUARE: 'square' })[String(node.strokeCap || '').toUpperCase()] || 'butt';
        props.strokeStyle = Array.isArray(node.dashPattern) && node.dashPattern.length ? 'dashed' : 'solid';
        props.strokeMiter = clamp(int(Number(node.strokeMiterLimit || 10) || 10), 1, 180);
      }
    }
    if (node.opacity !== undefined && node.opacity !== null) {
      const opacity = clamp(int(Number(node.opacity) * 100), 0, 100);
      if (opacity < 100) props.opacity = opacity;
    }
  }

  function noteRepeat(node) {
    if (node.repeat > 1) warn(`${String(node.name || node.type || '图层').slice(0, 14)} 有 ${node.repeat} 个重复项，规范包只含代表项。`);
  }

  function baseProps(x, y, width, height) {
    return {
      x, y, width, height,
      paddingX: 0, paddingY: 0, gap: 0, radius: 0, borderWidth: 0,
      visible: true, align: 'start', fit: 'crop',
    };
  }

  function convert(node, parent, depth) {
    if (!node || node.visible === false) return null;
    if (depth > 24) { skippedNodes++; return null; }
    const type = String(node.type || '');
    const w = Number(node.width) || 0;
    const h = Number(node.height) || 0;
    const ownRotation = Number(node.rotation) || 0;
    const parentNode = parent?.node || null;
    const parentEstablishes = !parentNode || Boolean(parent?.establishing);
    // 父级是 GROUP / BOOLEAN 时，子节点 x/y 与父级处在同一坐标系，需要减去父级盒子的左上角。
    const shared = parentNode && !parentEstablishes
      ? boxTopLeftDp(parentNode, Math.max(1, Math.round((Number(parentNode.width) || 0) * ratio)), Math.max(1, Math.round((Number(parentNode.height) || 0) * ratio)))
      : { left: 0, top: 0 };
    const place = (widthDp, heightDp) => {
      const box = boxTopLeftDp(node, widthDp, heightDp);
      return { left: clamp(box.left - shared.left, -3000, 3000), top: clamp(box.top - shared.top, -3000, 10000) };
    };
    const relativeRotation = parentEstablishes ? ownRotation : ownRotation - (Number(parentNode?.rotation) || 0);
    const name = String(node.name || type || '图层').slice(0, 80);

    if (type === 'TEXT') {
      const textObj = node.text || {};
      const text = String(textObj.text || '');
      if (!text.trim() || w <= 0) return null;
      const rawFont = Number(textObj.fontSize) || 16;
      const width = Math.max(1, Math.round(w * ratio));
      const pos = place(w * ratio, h * ratio);
      const round1 = value => Math.round(value * 10) / 10;
      const round2 = value => Math.round(value * 100) / 100;
      const props = {
        ...baseProps(pos.left, pos.top, width, -1),
        fontSize: clamp(int(rawFont * ratio), 8, 120),
        fontWeight: weightOf(textObj),
        color: solidColorOf(node.fills) || solidColorOf(textObj.fills) || '#282235',
        align: ({ LEFT: 'start', CENTER: 'center', RIGHT: 'end', JUSTIFIED: 'start' })[String(textObj.align || 'LEFT').toUpperCase()] || 'start',
      };
      // 换行策略：WIDTH_AND_HEIGHT（自动宽度）在 Figma 里绝不自动折行；固定宽度文本框只有每一行都放得下时才不折行。
      // Android 字体度量与 Figma 有细微差异，不标记的话「开始\n转动」这种刚好占满文本框的两行字会被系统再折成三行，
      // 压到下方内容上。
      const rawLetterSpacing = textObj.letterSpacing !== undefined && textObj.letterSpacing !== null && Number.isFinite(Number(textObj.letterSpacing))
        ? Number(textObj.letterSpacing) : 0;
      const explicitLines = text.split('\n');
      const autoResize = String(textObj.autoResize || '').toUpperCase();
      const autoWidth = autoResize === 'WIDTH_AND_HEIGHT';
      const lineWidthPx = line => {
        let em = 0;
        for (const ch of line) em += ch === ' ' ? 0.3 : ch.codePointAt(0) < 128 ? 0.58 : 1;
        return em * rawFont + Math.max(0, rawLetterSpacing) * line.length;
      };
      const wrappedLineCount = () => {
        let total = 0;
        for (const para of explicitLines) {
          if (!para || !(w > 0)) { total++; continue; }
          let lines = 1, lineW = 0;
          for (const ch of para) {
            const cw = (ch === ' ' ? 0.3 : ch.codePointAt(0) < 128 ? 0.58 : 1) * rawFont + Math.max(0, rawLetterSpacing);
            if (lineW > 0 && lineW + cw > w * 1.02) { lines++; lineW = cw; } else lineW += cw;
          }
          total += lines;
        }
        return Math.max(1, total);
      };
      const estimatedLines = autoWidth ? Math.max(1, explicitLines.length) : wrappedLineCount();
      const linesFit = autoWidth || (w > 0 && explicitLines.every(line => lineWidthPx(line) <= w * 1.04));
      if (explicitLines.length > 1) {
        if (linesFit) props.noWrap = true;
      } else if (linesFit || (h > 0 && h <= rawFont * 1.95)) {
        props.singleLine = true;
      }
      // 行高：规范里显式给了就用；自动高度节点的 height 就是「行数 × 行高」，直接还原 Figma 的真实行距
      // （Android 默认 1.45em 与 Figma 默认 1.4em 有 3%+ 偏差，多行段落会越排越偏）。都没有时按 Figma 默认 1.4em。
      let lineHeightPx = Number(textObj.lineHeight) > 0 ? Number(textObj.lineHeight) : 0;
      if (!(lineHeightPx > 0) && (autoResize === 'HEIGHT' || autoResize === 'WIDTH_AND_HEIGHT') && h > 0) lineHeightPx = h / estimatedLines;
      if (!(lineHeightPx > 0)) lineHeightPx = rawFont * 1.4;
      const lineHeight = round1(clamp(lineHeightPx * ratio, 0, 400));
      if (lineHeight > 0) props.lineHeight = lineHeight;
      // 垂直对齐：v1.8.0 插件起规范包带有 text.valign（TOP / CENTER / BOTTOM），按真实值还原；
      // 旧版规范包缺该字段时，仍按「固定高度框明显高于文字就视为居中」的启发式兜底。
      const rawValign = String(textObj.valign || textObj.textAlignVertical || textObj.verticalAlign || '').toUpperCase();
      const fixedBox = autoResize === 'NONE' && h > 0;
      const contentHeightPx = estimatedLines * lineHeightPx;
      if (fixedBox && (rawValign === 'CENTER' || rawValign === 'BOTTOM')) {
        if (h > contentHeightPx * 1.02) {
          props.height = Math.max(1, Math.round(h * ratio));
          props.valign = rawValign === 'BOTTOM' ? 'bottom' : 'center';
        }
      } else if (!rawValign && fixedBox && h >= contentHeightPx * 1.12) {
        props.height = Math.max(1, Math.round(h * ratio));
      }
      if (rawLetterSpacing) {
        const letterSpacing = round2(clamp(rawLetterSpacing * ratio, -20, 40));
        if (letterSpacing) props.letterSpacing = letterSpacing;
      }
      const fontFamily = androidFamily(textObj.fontFamily);
      if (fontFamily) props.fontFamily = fontFamily;
      // 混排文字（同一文本节点里多种颜色/字号/字重）拆成 spans，由 Compose 用 AnnotatedString 还原。
      if (Array.isArray(textObj.runs) && textObj.runs.length > 1) {
        const spans = [];
        for (const run of textObj.runs) {
          const runText = String(run?.text || '');
          if (!runText) continue;
          const span = { text: runText.slice(0, 5000) };
          const runColor = solidColorOf(run.fills);
          if (runColor && runColor !== props.color) span.color = runColor;
          if (Number(run.fontSize) > 0) {
            const runFont = clamp(int(Number(run.fontSize) * ratio), 8, 120);
            if (runFont !== props.fontSize) span.fontSize = runFont;
          }
          if (run.fontStyle || run.fontWeight !== undefined) {
            const runWeight = weightOf(run);
            if (runWeight !== props.fontWeight) span.fontWeight = runWeight;
          }
          if (run.letterSpacing !== undefined && run.letterSpacing !== null && Number.isFinite(Number(run.letterSpacing))) {
            const runSpacing = round2(clamp(Number(run.letterSpacing) * ratio, -20, 40));
            if (runSpacing !== (props.letterSpacing || 0)) span.letterSpacing = runSpacing;
          }
          spans.push(span);
        }
        const spansHaveStyle = spans.some(span => Object.keys(span).length > 1);
        if (spans.length > 1 && spansHaveStyle && spans.map(span => span.text).join('') === text.slice(0, 5000)) props.spans = spans;
        else mixedTexts++;
      }
      if (node.opacity !== undefined && node.opacity !== null) {
        const opacity = clamp(int(Number(node.opacity) * 100), 0, 100);
        if (opacity < 100) props.opacity = opacity;
      }
      const rotation = composeAngle(relativeRotation);
      if (rotation) props.rotation = rotation;
      noteRepeat(node);
      nodeCount++;
      return { id: makeId(node.id), type: 'Text', sourceNodeId:String(node.id||''), name, text: text.slice(0, 5000), props, children: [] };
    }

    const fills = (Array.isArray(node.fills) ? node.fills : []).filter(fill => fill && fill.visible !== false);
    const imageFill = fills.find(fill => fill.type === 'IMAGE' && fill.imageFile);
    if (node.iconFile || imageFill) {
      const icon = Boolean(node.iconFile);
      const file = String(node.iconFile || imageFill.imageFile);
      const asset = assetOf(file);
      const surface = true;
      if (icon && (w > 0 || h > 0 || (asset.width > 0 && asset.height > 0))) {
        // 旋转节点的 SVG 已由 Figma 按视觉边界导出（含烘焙旋转），尺寸取素材宽高；
        // 未旋转节点以布局框宽高为准（素材可能是缩放前的原始画布尺寸，直接取素材会尺寸错位），
        // 宽/高为 0 的线条类矢量（如竖直分隔线）回退到素材尺寸。
        const id = makeId(node.id);
        const rawW = ownRotation ? (asset.width || w) : (w > 0 ? w : (asset.width || w));
        const rawH = ownRotation ? (asset.height || h) : (h > 0 ? h : (asset.height || h));
        const boxW = Math.max(1, Math.round(rawW * ratio));
        const boxH = Math.max(1, Math.round(rawH * ratio));
        const pos = place(boxW, boxH);
        const props = baseProps(pos.left, pos.top, boxW, boxH);
        if (asset.src) {
          props.src = asset.src;
          props.fit = 'fit';
          assetRefs.push({ nodeId: id, name, file });
        } else {
          props.background = '#ECE8F1';
          props.fit = 'crop';
          missingAssets.push(file);
        }
        applyShape(node, props, { image: true });
        // SVG 图标自身的描边已经画在图形里，不再给图片框叠加矩形边框（否则电池、信号等线框图标会多出一圈框）。
        delete props.borderWidth;
        delete props.borderColor;
        collectEffects(node, props, true);
        if (node.opacity !== undefined && node.opacity !== null) {
          const opacity = clamp(int(Number(node.opacity) * 100), 0, 100);
          if (opacity < 100) props.opacity = opacity;
        }
        // 图标 SVG 已把自身旋转烘焙进路径与视觉边界，这里不再叠加旋转；父级旋转由 Compose 父容器自动继承。
        noteRepeat(node);
        nodeCount++;
        return { id, type: 'Image', sourceNodeId:String(node.id||''), name, text: '', props, children: [] };
      }
      const boxW = Math.max(1, Math.round(w * ratio));
      const boxH = Math.max(1, Math.round(h * ratio));
      const pos = place(w * ratio, h * ratio);
      const props = baseProps(pos.left, pos.top, boxW, boxH);
      if (asset.src) {
        props.src = asset.src;
        props.fit = icon || imageFill?.scaleMode === 'FIT' ? 'fit' : 'crop';
      } else {
        props.background = '#ECE8F1';
        missingAssets.push(file);
      }
      applyShape(node, props, { image: true });
      collectEffects(node, props, surface);
      if (node.opacity !== undefined && node.opacity !== null) {
        const opacity = clamp(int(Number(node.opacity) * 100), 0, 100);
        if (opacity < 100) props.opacity = opacity;
      }
      const rotation = icon ? 0 : composeAngle(relativeRotation);
      if (rotation) props.rotation = rotation;
      noteRepeat(node);
      const id = makeId(node.id);
      if (asset.src) assetRefs.push({ nodeId: id, name, file });
      nodeCount++;
      return { id, type: 'Image', sourceNodeId:String(node.id||''), name, text: '', props, children: [] };
    }

    const establishing = type === 'FRAME' || type === 'INSTANCE' || type === 'COMPONENT';
    const childParent = establishing ? { establishing: true } : { establishing: false, node };
    const children = [];
    for (const child of Array.isArray(node.children) ? node.children : []) {
      const converted = convert(child, childParent, depth + 1);
      if (converted) children.push(converted);
    }
    const hasVisual = fills.some(fill => fill.type === 'IMAGE' || colorOf(fill) !== '#00000000' || gradientOf(fill)) ||
      (Array.isArray(node.strokes) ? node.strokes : []).some(stroke => stroke && stroke.visible !== false && colorOf(stroke) !== '#00000000');
    if (!children.length && !hasVisual) {
      if (node.childrenOmitted || node.children?.length) skippedNodes++;
      return null;
    }
    if (w <= 0 || h <= 0) return null;
    if (type === 'VECTOR') approxVectors++;
    const pos = place(w * ratio, h * ratio);
    const props = baseProps(pos.left, pos.top, Math.max(1, Math.round(w * ratio)), Math.max(1, Math.round(h * ratio)));
    applyShape(node, props, { image: false });
    const surface = Boolean(props.background || props.gradient || props.ellipse || props.strokeWidth);
    collectEffects(node, props, surface);
    if (node.opacity !== undefined && node.opacity !== null) {
      const opacity = clamp(int(Number(node.opacity) * 100), 0, 100);
      if (opacity < 100) props.opacity = opacity;
    }
    const rotation = composeAngle(relativeRotation);
    if (rotation) props.rotation = rotation;
    if (children.length) props.layout = 'absolute';
    noteRepeat(node);
    nodeCount++;
    return { id: makeId(node.id), type: 'Column', sourceNodeId:String(node.id||''), name, text: '', props, children };
  }

  const children = [];
  for (const child of Array.isArray(screen.children) ? screen.children : []) {
    const converted = convert(child, { establishing: true }, 0);
    if (converted) children.push(converted);
  }
  const rootProps = {
    width: -1,
    height: Math.max(1, Math.round((Number(screen.height) || 852) * ratio)),
    paddingX: 0, paddingY: 0, gap: 0, radius: 0, borderWidth: 0,
    layout: 'absolute', visible: true, align: 'start', fit: 'crop',
  };
  const screenFills = (Array.isArray(screen.fills) ? screen.fills : []).filter(fill => fill && fill.visible !== false);
  for (const fill of [...screenFills].reverse()) {
    if (String(fill.type || '').startsWith('GRADIENT')) { const gradient = gradientOf(fill); if (gradient) { rootProps.gradient = gradient; break; } }
    else if (fill.type === 'SOLID') {
      const background = colorOf(fill);
      if (background && background !== '#00000000') { rootProps.background = background; break; }
    }
  }

  const root = {
    id: makeId('root'),
    type: 'Column',
    name: String(screen.name || '设计规范画板').slice(0, 80),
    text: '',
    props: rootProps,
    children,
  };
  if (missingAssets.length) warn(`缺少 ${missingAssets.length} 个素材（如 ${missingAssets.slice(0, 3).join('、')}），已用灰底占位。`);
  if (approxVectors) warn(`${approxVectors} 个矢量图层未导出 SVG，已按外框近似还原。`);
  if (gradientStrokes) warn(`${gradientStrokes} 处渐变描边已按首个色标近似。`);
  if (mixedTexts) warn(`${mixedTexts} 段混排样式的文字已按整段单一样式还原。`);
  if (innerShadows) warn(`${innerShadows} 处内阴影暂未还原。`);
  if (skippedNodes) warn(`${skippedNodes} 个空图层或未导出的子图层已跳过。`);
  return {
    root,
    assets: assetRefs,
    warnings,
    sourceWidth: Number(screen.width) || 1080,
    sourceHeight: Number(screen.height) || 2340,
    logicalWidth,
    screenId: String(screen.id || ''),
    nodeCount: nodeCount + 1,
  };
}
