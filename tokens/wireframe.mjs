const geometryTokens = {
  gap: 'layout.section.gap',
  margin: 'layout.page.margin',
  gutter: 'layout.grid.gutter',
  tight: 'space.1',
  inset: 'space.2',
  padding: 'space.3',
  media: 'space.7',
  'card-radius': 'radius.card',
  'input-radius': 'radius.input',
  'button-radius': 'radius.button',
  'small-radius': 'radius.xs',
  'nav-height': 'size.nav.height',
  'tabs-height': 'size.tabbar.height',
  'input-height': 'size.input.height',
  'button-height': 'size.button.height',
  'row-height': 'size.listrow.height',
  touch: 'size.touch.min',
  icon: 'size.icon.md',
  'tile-height': 'size.avatar.lg',
  border: 'border.width',
};

const textTokens = {
  title: 'textStyle.title1',
  heading: 'textStyle.headline',
  body: 'textStyle.body',
  caption: 'textStyle.caption',
  tab: 'textStyle.tab',
  button: 'textStyle.button',
};

export function wireframeSpec(tokens, { width, height, scale }) {
  const values = {};
  for (const [name, key] of Object.entries(geometryTokens)) values[name] = tokens[key] * scale;
  for (const [name, key] of Object.entries(textTokens)) {
    const type = tokens[key];
    values[name] = type.size * scale;
    values[name + '-weight'] = type.weight;
    values[name + '-leading'] = type.lineHeight;
  }
  const v = values;
  const prompt = [
    '灰度框架尺寸规范（与预览共用设计令牌）',
    `画布 ${width} × ${height} px，倍率 @${scale}x。以下数值已从 pt 换算为画布 px，直接使用。`,
    `字号（px）：页面标题 ${v.title}，模块标题 ${v.heading}，正文 ${v.body}，注释 ${v.caption}，主按钮 ${v.button}，底栏标签 ${v.tab}。`,
    `间距（px）：页面边距 ${v.margin}，模块间距 ${v.gap}，同排卡片间距 ${v.gutter}，内边距 ${v.padding}，小元素间距 ${v.inset} / ${v.tight}。`,
    `圆角（px）：卡片及主图 ${v['card-radius']}，输入框 ${v['input-radius']}，按钮 ${v['button-radius']}，小占位块 ${v['small-radius']}。`,
    `组件尺寸（px）：顶部导航 ${v['nav-height']}，底部导航 ${v['tabs-height']}，输入框 ${v['input-height']}，主按钮 ${v['button-height']}，列表行 ${v['row-height']}，最小触控区 ${v.touch}，常规图标 ${v.icon}。`,
    '保留方案的布局、模块顺序和文字。统一使用灰阶，图片与图标用占位表示。若需要输出结构化模块，尺寸由工作台渲染器应用。',
  ].join('\n');
  return { width, height, scale, values, prompt };
}
