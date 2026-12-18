import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { designSpecNative, effectiveNodeCount } from '../lib/design-spec.mjs';
import { matchDesignSpecScreen, createDesignSpecStore } from '../lib/design-spec-store.mjs';
import { readZip } from '../lib/zip-read.mjs';
import { validateDocument } from '../android-native.mjs';

const R = 393 / 1080;
const near = (actual, expected, tolerance = 1) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} 应在 ${expected}±${tolerance}`);

function screenOf(children, extra = {}) {
  return { id: '1:1', type: 'FRAME', name: '测试画板', width: 1080, height: 2340, fills: [{ type: 'SOLID', hex: '#FCF8F0', alpha: 1, argb: '#FFFCF8F0' }], children, ...extra };
}
const solid = hex => [{ type: 'SOLID', hex, alpha: 1, argb: '#FF' + hex.replace('#', '') }];

test('设计规范节点转换：渐变/阴影/模糊/旋转/字体/椭圆/图标', () => {
  const asset = 'data:image/png;base64,iVBORw0KGgo=';
  const spec = { meta: { schema: 'design-spec/1' }, tokens: { fonts: [{ family: 'PingFang SC', androidFamily: 'sans-serif' }] }, screens: [] };
  const screen = screenOf([
    {
      id: 'a:1', type: 'VECTOR', name: '设置图标', x: 200, y: 100, width: 88, height: 140, rotation: -90, iconFile: 'icons/i.svg',
    },
    {
      id: 'a:2', type: 'RECTANGLE', name: '图片', x: 108, y: 108, width: 108, height: 108,
      fills: [{ type: 'IMAGE', imageFile: 'images/p.png', scaleMode: 'CROP' }],
    },
    {
      id: 'a:3', type: 'TEXT', name: '标题', x: 40, y: 40, width: 400, height: 50,
      text: { text: '你好', fontSize: 34, fontWeight: 400, fontStyle: 'Semibold', lineHeight: 48, letterSpacing: 2, fontFamily: 'PingFang SC', align: 'CENTER', fills: solid('#282235') },
    },
    {
      id: 'a:4', type: 'RECTANGLE', name: '渐变按钮', x: 0, y: 0, width: 200, height: 100, radius: 20,
      fills: [{ type: 'GRADIENT', kind: 'LINEAR', transform: [[0, 1, 0], [-1, 0, 1]], stops: [{ position: 0, hex: '#FF9A29', alpha: 1 }, { position: 1, hex: '#FF4B00', alpha: 1 }] }],
      strokes: [{ type: 'SOLID', hex: '#FFFFFF', alpha: 1 }], strokeWeight: 6, strokeAlign: 'INSIDE',
      effects: [
        { type: 'DROP_SHADOW', x: 0, y: 8, radius: 24, spread: 2, color: '#B5691A', alpha: 0.2, visible: true },
        { type: 'LAYER_BLUR', radius: 16, visible: true },
      ],
    },
    {
      id: 'a:5', type: 'ELLIPSE', name: '光晕', x: 0, y: 0, width: 100, height: 100,
      fills: [{ type: 'GRADIENT', kind: 'RADIAL', stops: [{ position: 0, hex: '#AE681F', alpha: 0.9 }, { position: 1, hex: '#AE681F', alpha: 0 }] }],
    },
    {
      id: 'a:6', type: 'FRAME', name: '旋转父级', x: 100, y: 100, width: 200, height: 200, rotation: 30, fills: solid('#FFFFFF'),
      children: [{ id: 'a:7', type: 'RECTANGLE', name: '子块', x: 10, y: 20, width: 50, height: 40, fills: solid('#000000') }],
    },
  ]);
  const assets = {
    'icons/i.svg': { src: asset, width: 140, height: 88 },
    'images/p.png': 'data:image/png;base64,AAAA',
  };
  const native = designSpecNative(spec, screen, assets);
  assert.equal(native.sourceWidth, 1080);
  assert.equal(native.logicalWidth, 393);
  assert.equal(native.root.props.height, Math.round(2340 * R));
  assert.equal(native.root.props.background, '#fcf8f0');
  const kids = native.root.children;
  assert.equal(kids.length, 6);

  // 旋转图标：SVG 已内含自身旋转，输出不再叠加自身旋转，尺寸取素材视觉边界；位置按旋转变换后的中心。
  const icon = kids[0];
  assert.equal(icon.type, 'Image');
  assert.equal(icon.props.rotation, undefined);
  assert.equal(icon.props.width, Math.round(140 * R));
  assert.equal(icon.props.height, Math.round(88 * R));
  assert.equal(icon.props.fit, 'fit');
  assert.equal(icon.props.src, asset);
  near(icon.props.x, (130 - 70) * R);
  near(icon.props.y, (144 - 44) * R);
  assert.equal(native.assets[0].nodeId, icon.id);

  // 普通图片填充：按方块中心定位，宽高换算为 dp。
  const photo = kids[1];
  assert.equal(photo.type, 'Image');
  assert.equal(photo.props.width, Math.round(108 * R));
  assert.equal(photo.props.height, Math.round(108 * R));
  near(photo.props.x, 108 * R);
  near(photo.props.y, 108 * R);

  // 文字：字重取 fontStyle（Semibold → 600），保留行高、字距、字体族与单行标记。
  const title = kids[2];
  assert.equal(title.type, 'Text');
  assert.equal(title.text, '你好');
  assert.equal(title.props.fontSize, Math.round(34 * R));
  assert.equal(title.props.fontWeight, 600);
  assert.equal(title.props.lineHeight, Math.round(48 * R * 10) / 10);
  assert.equal(title.props.letterSpacing, Math.round(2 * R * 100) / 100);
  assert.equal(title.props.fontFamily, 'sans-serif');
  assert.equal(title.props.align, 'center');
  assert.equal(title.props.singleLine, true);
  assert.equal(title.props.height, -1);

  // 渐变角度：矩阵 [[0,1,0],[-1,0,1]] 第一行 (0,1) → 90°（自上而下）；圆角/描边/阴影/模糊按比例换算。
  const button = kids[3];
  assert.equal(button.type, 'Column');
  assert.equal(button.props.gradient.type, 'linear');
  assert.equal(button.props.gradient.angle, 90);
  assert.deepEqual(button.props.gradient.stops.map(stop => [stop.position, stop.color]), [[0, '#ff9a29'], [100, '#ff4b00']]);
  assert.equal(button.props.radius, Math.round(20 * R));
  assert.equal(button.props.strokeWidth, Math.round(6 * R));
  assert.equal(button.props.strokeAlign, 'inside');
  assert.equal(button.props.shadows.length, 1);
  assert.equal(button.props.shadows[0].y, Math.round(8 * R));
  assert.equal(button.props.shadows[0].blur, Math.round(24 * R));
  assert.equal(button.props.shadows[0].spread, Math.round(2 * R));
  assert.equal(button.props.shadows[0].color, '#33b5691a');
  assert.equal(button.props.blur, Math.round(16 * R));

  // 椭圆 + 径向渐变（保留透明色标）。
  const halo = kids[4];
  assert.equal(halo.props.ellipse, true);
  assert.equal(halo.props.gradient.type, 'radial');
  assert.equal(halo.props.gradient.stops[1].color, '#00ae681f');

  // 旋转父级下的子节点：原生 rotationZ 会连子级一起旋转，因此父级带旋转、子级只输出相对旋转（0 则省略）与相对父容器左上角的偏移。
  const parent = kids[5];
  assert.equal(parent.props.rotation, -30);
  assert.equal(parent.children.length, 1);
  const child = parent.children[0];
  assert.equal(child.props.rotation, undefined);
  near(child.props.x, 10 * R);
  near(child.props.y, 20 * R);

  // 转换结果可以通过原生文档校验，新字段不会丢失。
  const doc = validateDocument({
    name: '规范测试', brief: '', activePage: 'p1', tokens: { background: '#ffffff' },
    pages: [{ id: 'p1', name: '测试画板', root: native.root }],
  });
  const validated = doc.pages[0].root.children;
  assert.equal(validated[2].props.lineHeight, Math.round(48 * R * 10) / 10);
  assert.equal(validated[3].props.gradient.angle, 90);
  assert.equal(validated[3].props.shadows[0].color, '#33b5691a');
  assert.equal(validated[3].props.blur, Math.round(16 * R));
  assert.equal(validated[4].props.ellipse, true);
  assert.equal(validated[5].props.rotation, -30);
  assert.equal(validated[2].props.fontFamily, 'sans-serif');
  assert.equal(validated[2].props.singleLine, true);
});

test('规范坐标语义：FRAME 子节点相对容器，GROUP/BOOLEAN 共用所属 Frame 坐标系', () => {
  const spec = { meta: { schema: 'design-spec/1' }, tokens: { fonts: [] }, screens: [] };
  const screen = screenOf([
    {
      id: 'g:1', type: 'FRAME', name: '卡片', x: 30, y: 253, width: 1000, height: 270, fills: solid('#FFFFFF'),
      children: [
        {
          id: 'g:2', type: 'GROUP', name: 'Group 15', x: 837, y: 99, width: 201, height: 91,
          children: [
            {
              id: 'g:3', type: 'GROUP', name: 'Group 14', x: 837, y: 99, width: 201, height: 91,
              children: [
                { id: 'g:4', type: 'RECTANGLE', name: '底', x: 837, y: 99, width: 201, height: 91, fills: solid('#FF5B20') },
                { id: 'g:5', type: 'TEXT', name: '字', x: 918, y: 115, width: 84, height: 59, text: { text: '新建', fontSize: 40, fills: solid('#FFFFFF') } },
              ],
            },
          ],
        },
        {
          id: 'g:6', type: 'FRAME', name: '输入区', x: 49, y: 338, width: 984, height: 796, fills: solid('#FFF7E8'),
          children: [
            {
              id: 'g:7', type: 'GROUP', name: 'Group 13', x: 166, y: 404, width: 608, height: 108,
              children: [
                { id: 'g:8', type: 'TEXT', name: '说明', x: 166, y: 404, width: 608, height: 53, text: { text: '说明', fontSize: 30, fills: solid('#333333') } },
              ],
            },
          ],
        },
      ],
    },
  ]);
  const root = designSpecNative(spec, screen, {}).root;
  const card = root.children[0];
  near(card.props.x, 30 * R);
  near(card.props.y, 253 * R);
  near(card.props.width, 1000 * R);
  // GROUP 不建立坐标系：Group 15/14/底/字 的 x/y 都是相对外层「卡片」Frame 的坐标，不能逐层叠加。
  const group15 = card.children[0];
  near(group15.props.x, 837 * R);
  near(group15.props.y, 99 * R);
  const group14 = group15.children[0];
  near(group14.props.x, 0);
  near(group14.props.y, 0);
  const base = group14.children[0];
  near(base.props.x, 0);
  near(base.props.y, 0);
  near(base.props.width, 201 * R);
  const label = group14.children[1];
  near(label.props.x, (918 - 837) * R);
  near(label.props.y, (115 - 99) * R);
  // 嵌套 FRAME 的子节点相对该 FRAME 自己的左上角（与 007 参数设置 = x49,y338 / 子项 x166,y404 一致）。
  const inputFrame = card.children[1];
  near(inputFrame.props.x, 49 * R);
  near(inputFrame.props.y, 338 * R);
  const group13 = inputFrame.children[0];
  near(group13.props.x, 166 * R);
  near(group13.props.y, 404 * R);
  const note = group13.children[0];
  near(note.props.x, 0);
  near(note.props.y, 0);
});

test('规范画板匹配：按 ID 选择同名画板、歧义阻止、唯一名称兼容', () => {
  const variantSmall = { id: '1', name: '018_指尖光环_等待加入', width: 1080, height: 2340, children: [{ id: 'x', type: 'RECTANGLE', fills: solid('#000000') }] };
  const variantBig = {
    id: '2', name: '018_指尖光环_等待加入', width: 1080, height: 2340,
    children: [{ id: 'x', type: 'FRAME', children: [{ id: 'y', type: 'RECTANGLE', fills: solid('#000000') }] }],
  };
  const other = { id: '3', name: '001_转盘模式', width: 1080, height: 2340, children: [] };
  const spec = { screens: [other, variantSmall, variantBig] };
  assert.equal(effectiveNodeCount(variantBig), 3);
  assert.equal(matchDesignSpecScreen(spec, '018_指尖光环_等待加入'), null);
  assert.equal(matchDesignSpecScreen(spec,'改过名',{screenId:'2'}).id,'2');
  assert.equal(matchDesignSpecScreen(spec,'001_转盘模式',{nodeId:'missing'}),null);
  assert.equal(matchDesignSpecScreen(spec, ' 018_指尖光环_等待加入 '), null);
  assert.equal(matchDesignSpecScreen(spec, '001_转盘模式_1080×2340_切图净化版').id, '3');
  assert.equal(matchDesignSpecScreen(spec, '不存在的页面'), null);
  assert.equal(matchDesignSpecScreen(spec, ''), null);
});

test('规范包 ZIP 读取：支持 stored 条目并拒绝损坏文件', () => {
  const content = Buffer.from('hello-spec');
  const name = Buffer.from('design-spec.json');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
  local.writeUInt32LE(content.length, 18); local.writeUInt32LE(content.length, 22); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8);
  central.writeUInt32LE(content.length, 20); central.writeUInt32LE(content.length, 24); central.writeUInt16LE(name.length, 28);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(46 + name.length, 12); eocd.writeUInt32LE(30 + name.length + content.length, 16);
  const zip = Buffer.concat([local, name, content, central, name, eocd]);
  const files = readZip(zip);
  assert.equal(files.get('design-spec.json').toString(), 'hello-spec');
  assert.throws(() => readZip(Buffer.from('not a zip')), /压缩包|ZIP/);
});

test('规范包导入与按页还原：图片入库、图标可降级、未命中返回 null', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vibe-spec-test-'));
  try {
    const spec = {
      meta: { schema: 'design-spec/1', file: { name: '测试规范' }, exportedAt: '2026-12-16T02:41:13.386Z' },
      tokens: { fonts: [] },
      screens: [{
        id: '9:1', name: '测试画板', width: 1080, height: 2340,
        fills: [{ type: 'SOLID', hex: '#FCF8F0', alpha: 1, argb: '#FFFCF8F0' }],
        children: [
          { id: '9:2', type: 'RECTANGLE', name: '照片', x: 0, y: 0, width: 108, height: 108, fills: [{ type: 'IMAGE', imageFile: 'images/p.png', scaleMode: 'CROP' }] },
          { id: '9:3', type: 'RECTANGLE', name: '卡片', x: 10, y: 200, width: 300, height: 120, radius: 24, fills: solid('#FFFFFF') },
        ],
      }],
    };
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const entries = [['design-spec.json', Buffer.from(JSON.stringify(spec))], ['images/p.png', png]];
    const parts = [], central = [];
    let offset = 0;
    for (const [name, data] of entries) {
      const nameBuf = Buffer.from(name); const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
      local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
      parts.push(local, nameBuf, data);
      const cd = Buffer.alloc(46);
      cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0x0800, 8);
      cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(nameBuf.length, 28); cd.writeUInt32LE(offset, 42);
      central.push(cd, nameBuf);
      offset += 30 + nameBuf.length + data.length;
    }
    const cdBuf = Buffer.concat(central); const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12); eocd.writeUInt32LE(offset, 16);
    const zip = Buffer.concat([...parts, cdBuf, eocd]);

    const store = createDesignSpecStore({ dataDir: dir });
    const meta = await store.importZip(zip);
    assert.equal(meta.name, '测试规范');
    assert.equal(meta.screenCount, 1);
    assert.equal(meta.stats.images, 1);
    const status = await store.status();
    assert.equal(status.present, true);
    const native = await store.nativeForPage('测试画板_1080×2340');
    assert.ok(native?.root);
    const photo = native.root.children.find(node => node.name === '照片');
    assert.equal(photo.props.src, 'data:image/png;base64,' + png.toString('base64'));
    assert.equal(await store.nativeForPage('别的页面'), null);
    await store.clear();
    assert.equal((await store.status()).present, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('文字颜色最终取节点 fills；SVG 图标不加多余边框，尺寸按布局框（旋转/零宽回退素材）', () => {
  const spec = { meta: { schema: 'design-spec/1' }, tokens: { fonts: [] }, screens: [] };
  const screen = screenOf([
    {
      id: 't:1', type: 'TEXT', name: '橙色标题', x: 10, y: 10, width: 200, height: 60,
      fills: [{ type: 'SOLID', hex: '#FC640F', alpha: 1, argb: '#FFFC640F' }],
      text: { text: '标题', fontSize: 40, fontStyle: 'Semibold', fontWeight: 400, lineHeight: 56, letterSpacing: 2, align: 'CENTER' },
    },
    {
      id: 'i:1', type: 'VECTOR', name: '线框图标', x: 0, y: 0, width: 40, height: 40, iconFile: 'icons/a.svg',
      strokes: solid('#000000'), strokeWeight: 4,
    },
    { id: 'i:2', type: 'FRAME', name: '缩放图标', x: 0, y: 0, width: 60, height: 60, iconFile: 'icons/b.svg' },
    { id: 'i:3', type: 'VECTOR', name: '分隔线', x: 0, y: 0, width: 0, height: 54, iconFile: 'icons/line.svg' },
    { id: 'i:4', type: 'VECTOR', name: '旋转图标', x: 100, y: 100, width: 40, height: 80, rotation: -90, iconFile: 'icons/rot.svg' },
  ]);
  const assets = {
    'icons/a.svg': { src: 'data:image/png;base64,AAAA', width: 40, height: 40 },
    'icons/b.svg': { src: 'data:image/png;base64,BBBB', width: 106, height: 111 },
    'icons/line.svg': { src: 'data:image/png;base64,CCCC', width: 4, height: 58 },
    'icons/rot.svg': { src: 'data:image/png;base64,DDDD', width: 80, height: 40 },
  };
  const native = designSpecNative(spec, screen, assets);
  const [text, strokeIcon, scaledIcon, lineIcon, rotatedIcon] = native.root.children;
  // 文字颜色来自节点 fills，且行高/字距/字重正常
  assert.equal(text.props.color, '#fc640f');
  assert.equal(text.props.fontSize, Math.round(40 * R));
  assert.equal(text.props.lineHeight, Math.round(56 * R * 10) / 10);
  assert.equal(text.props.letterSpacing, Math.round(2 * R * 100) / 100);
  assert.equal(text.props.fontWeight, 600);
  // 图标 SVG 自带描边，不再给 Image 节点加矩形边框
  assert.equal(strokeIcon.props.borderWidth, undefined);
  assert.equal(strokeIcon.props.borderColor, undefined);
  // 未旋转图标按节点布局框尺寸（素材可能是放大前的原始画布）
  assert.equal(scaledIcon.props.width, Math.round(60 * R));
  assert.equal(scaledIcon.props.height, Math.round(60 * R));
  // 宽为 0 的线型矢量回退到素材尺寸，而不是缩成 1px 看不见
  assert.equal(lineIcon.props.width, Math.max(1, Math.round(4 * R)));
  assert.equal(lineIcon.props.height, Math.round(54 * R));
  // 旋转图标取素材的视觉边界尺寸（烘焙了旋转）
  assert.equal(rotatedIcon.props.width, Math.round(80 * R));
  assert.equal(rotatedIcon.props.height, Math.round(40 * R));
});

test('多行文案不二次折行：自动宽度标 noWrap，固定宽度长段落保留折行；字距/行高保留小数', () => {
  const spec = { meta: { schema: 'design-spec/1' }, tokens: { fonts: [] }, screens: [] };
  const screen = screenOf([
    {
      id: 'm:1', type: 'TEXT', name: '开始转动', x: 485, y: 1171, width: 110, height: 124,
      fills: solid('#FFFFFF'),
      text: { text: '开始\n转动', fontSize: 54, lineHeight: 62, letterSpacing: 2, align: 'LEFT', autoResize: 'WIDTH_AND_HEIGHT' },
    },
    {
      id: 'm:2', type: 'TEXT', name: '长段落', x: 0, y: 0, width: 275, height: 192,
      fills: solid('#282235'),
      text: { text: '这是一段会在固定宽度文本框里自动换行的很长很长的说明文字，用来确认段落仍然正常折行', fontSize: 33, autoResize: 'NONE' },
    },
    {
      id: 'm:3', type: 'TEXT', name: '单行标签', x: 0, y: 0, width: 31, height: 70,
      fills: solid('#282235'),
      text: { text: '轻食', fontSize: 42, lineHeight: 53, letterSpacing: 1, align: 'LEFT', autoResize: 'WIDTH_AND_HEIGHT' },
    },
  ]);
  const native = designSpecNative(spec, screen, {});
  const [multi, paragraph, label] = native.root.children;
  assert.equal(multi.props.noWrap, true);
  assert.equal(multi.props.singleLine, undefined);
  assert.equal(multi.props.letterSpacing, Math.round(2 * R * 100) / 100);
  assert.equal(multi.props.lineHeight, Math.round(62 * R * 10) / 10);
  assert.equal(paragraph.props.noWrap, undefined);
  assert.equal(paragraph.props.singleLine, undefined);
  assert.equal(label.props.singleLine, true);
  const doc = validateDocument({
    name: '折行测试', brief: '', activePage: 'p1', tokens: { background: '#ffffff' },
    pages: [{ id: 'p1', name: '测试画板', root: native.root }],
  });
  const validated = doc.pages[0].root.children;
  assert.equal(validated[0].props.noWrap, true);
  assert.equal(validated[0].props.letterSpacing, Math.round(2 * R * 100) / 100);
  assert.equal(validated[1].props.noWrap, undefined);
});

test('混排文字拆成 spans 并在校验后保留颜色/字号/字重', () => {
  const spec = { meta: { schema: 'design-spec/1' }, tokens: { fonts: [] }, screens: [] };
  const screen = screenOf([
    {
      id: 'r:1', type: 'TEXT', name: '协议', x: 0, y: 0, width: 800, height: 60,
      fills: solid('#A2A2A2'),
      text: {
        text: '同意《会员协议》和《续费协议》', fontSize: 35, align: 'CENTER', autoResize: 'WIDTH_AND_HEIGHT',
        runs: [
          { start: 0, end: 2, text: '同意', fontStyle: 'Regular', fontSize: 35, fills: solid('#A2A2A2') },
          { start: 2, end: 8, text: '《会员协议》', fontStyle: 'Medium', fontSize: 35, fills: solid('#FF5E08') },
          { start: 8, end: 9, text: '和', fontStyle: 'Regular', fontSize: 35, fills: solid('#A2A2A2') },
          { start: 9, end: 15, text: '《续费协议》', fontStyle: 'Medium', fontSize: 35, fills: solid('#FF5E08') },
        ],
      },
    },
  ]);
  const native = designSpecNative(spec, screen, {});
  const text = native.root.children[0];
  assert.deepEqual(text.props.spans.map(span => span.text).join(''), '同意《会员协议》和《续费协议》');
  assert.equal(text.props.spans[1].color, '#ff5e08');
  assert.equal(text.props.spans[1].fontWeight, 500);
  assert.equal(text.props.spans[0].color, undefined);
  assert.equal(native.warnings.some(w => /混排/.test(w)), false);
  const doc = validateDocument({
    name: '混排测试', brief: '', activePage: 'p1', tokens: { background: '#ffffff' },
    pages: [{ id: 'p1', name: '测试画板', root: native.root }],
  });
  const validated = doc.pages[0].root.children[0];
  assert.equal(validated.props.spans.length, 4);
  assert.equal(validated.props.spans[1].color, '#ff5e08');
  assert.equal(validated.props.spans[1].fontWeight, 500);
});

test('固定高度文本框保留框高用于垂直居中；自动高度按 box 高度还原行高、缺省 1.4em', () => {
  const spec = { meta: { schema: 'design-spec/1' }, tokens: { fonts: [] }, screens: [] };
  const screen = screenOf([
    {
      id: 'v:1', type: 'TEXT', name: '按钮文字', x: 118, y: 1962, width: 847, height: 190,
      fills: solid('#FFFFFF'),
      text: { text: '再抛一次', fontSize: 81, align: 'CENTER', autoResize: 'NONE' },
    },
    {
      id: 'v:2', type: 'TEXT', name: '胶囊标签', x: 104, y: 38, width: 242, height: 81,
      fills: solid('#2C1004'),
      text: { text: '正面', fontSize: 45, align: 'CENTER', autoResize: 'NONE' },
    },
    {
      id: 'v:3', type: 'TEXT', name: '自动高度单行', x: 405, y: 107, width: 270, height: 76,
      fills: solid('#2C1004'),
      text: { text: '抛猫猫硬币', fontSize: 54, align: 'LEFT', autoResize: 'WIDTH_AND_HEIGHT' },
    },
    {
      id: 'v:4', type: 'TEXT', name: '紧贴文本', x: 0, y: 0, width: 400, height: 50,
      fills: solid('#2C1004'),
      text: { text: '本次结果', fontSize: 35, align: 'CENTER', autoResize: 'NONE' },
    },
  ]);
  const native = designSpecNative(spec, screen, {});
  const [buttonLabel, pillLabel, title, tight] = native.root.children;
  // 固定框远高于单行文字：保留框高交给渲染器垂直居中
  assert.equal(buttonLabel.props.height, Math.round(190 * R));
  assert.equal(buttonLabel.props.lineHeight, Math.round(81 * 1.4 * R * 10) / 10);
  assert.equal(pillLabel.props.height, Math.round(81 * R));
  assert.equal(pillLabel.props.lineHeight, Math.round(45 * 1.4 * R * 10) / 10);
  // 自动高度节点的 height 即行高，直接还原
  assert.equal(title.props.height, -1);
  assert.equal(title.props.lineHeight, Math.round(76 * R * 10) / 10);
  // 框高只比行高多一点（本次结果 58 vs 49）：不标记固定高度，避免无故下移
  assert.equal(tight.props.height, -1);
  const doc = validateDocument({
    name: '垂直居中测试', brief: '', activePage: 'p1', tokens: { background: '#ffffff' },
    pages: [{ id: 'p1', name: '画板', root: native.root }],
  });
  assert.equal(doc.pages[0].root.children[0].props.height, Math.round(190 * R));
  assert.equal(doc.pages[0].root.children[2].props.height, -1);
});

test('插件导出 valign 时按真实垂直对齐还原：CENTER/BOTTOM 保留框高，TOP 不保留', () => {
  const spec = { meta: { schema: 'design-spec/1' }, tokens: { fonts: [] }, screens: [] };
  const screen = screenOf([
    {
      id: 'va:1', type: 'TEXT', name: '居中文本框', x: 0, y: 0, width: 540, height: 60,
      fills: solid('#282235'),
      text: { text: '居中', fontSize: 40, lineHeight: 56, align: 'LEFT', autoResize: 'NONE', valign: 'CENTER' },
    },
    {
      id: 'va:2', type: 'TEXT', name: '底部对齐', x: 0, y: 100, width: 540, height: 120,
      fills: solid('#282235'),
      text: { text: '底部', fontSize: 40, lineHeight: 56, align: 'LEFT', autoResize: 'NONE', valign: 'BOTTOM' },
    },
    {
      id: 'va:3', type: 'TEXT', name: '顶部对齐', x: 0, y: 250, width: 540, height: 170,
      fills: solid('#282235'),
      text: { text: '顶部', fontSize: 40, lineHeight: 56, align: 'LEFT', autoResize: 'NONE', valign: 'TOP' },
    },
    {
      id: 'va:4', type: 'TEXT', name: '无valign旧数据', x: 0, y: 450, width: 540, height: 60,
      fills: solid('#282235'),
      text: { text: '旧数据', fontSize: 40, lineHeight: 56, align: 'LEFT', autoResize: 'NONE' },
    },
  ]);
  const native = designSpecNative(spec, screen, {});
  const [center, bottom, top, legacy] = native.root.children;
  // 框高只比行高高一点（60 vs 56）：有 valign 时仍按真实值居中并保留框高
  assert.equal(center.props.height, Math.round(60 * R));
  assert.equal(center.props.valign, 'center');
  assert.equal(bottom.props.height, Math.round(120 * R));
  assert.equal(bottom.props.valign, 'bottom');
  assert.equal(top.props.height, -1);
  assert.equal(top.props.valign, undefined);
  // 旧版规范包没有 valign：保持原有 1.12 倍启发式，60/56 不标记
  assert.equal(legacy.props.height, -1);
  assert.equal(legacy.props.valign, undefined);
  const doc = validateDocument({
    name: '垂直对齐字段测试', brief: '', activePage: 'p1', tokens: { background: '#ffffff' },
    pages: [{ id: 'p1', name: '画板', root: native.root }],
  });
  const validated = doc.pages[0].root.children;
  assert.equal(validated[0].props.valign, 'center');
  assert.equal(validated[1].props.valign, 'bottom');
  assert.equal(validated[2].props.valign, undefined);
});
