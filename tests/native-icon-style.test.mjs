import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateDocument, nativeContract } from '../android-native.mjs';

const wrap = props => ({ pages: [{ id: 'home', name: '首页', root: { id: 'root', type: 'Column', name: '根', text: '', props: {}, children: [{ id: 'icon', type: 'Image', name: '搜索图标', text: '', props, children: [] }] } }] });

test('图标外观、填充与描边属性允许保存并统一取整', () => {
  const doc = validateDocument(wrap({
    width: 24, height: 24,
    opacity: 88.6, radius: 6,
    fillColor: '#FFFFFF', fillOpacity: 49.4,
    strokeColor: '#CCCCCC', strokeOpacity: 76.5, strokeWidth: 2.4,
    strokeAlign: 'center', strokeStyle: 'dashed', strokeJoin: 'round', strokeCap: 'square', strokeMiter: 30.2,
  }));
  const props = doc.pages[0].root.children[0].props;
  assert.equal(props.opacity, 89);
  assert.equal(props.fillOpacity, 49);
  assert.equal(props.strokeWidth, 2);
  assert.equal(props.strokeOpacity, 77);
  assert.equal(props.strokeMiter, 30);
  assert.equal(props.fillColor, '#FFFFFF');
  assert.equal(props.strokeColor, '#CCCCCC');
  assert.equal(props.strokeAlign, 'center');
  assert.equal(props.strokeStyle, 'dashed');
  assert.equal(props.strokeJoin, 'round');
  assert.equal(props.strokeCap, 'square');
});

test('描边相关属性缺省时补齐默认枚举，未使用描边时不写入多余字段', () => {
  const plain = validateDocument(wrap({ width: 24, height: 24 }));
  assert.equal(plain.pages[0].root.children[0].props.strokeAlign, undefined);
  const stroked = validateDocument(wrap({ strokeWidth: 2, strokeAlign: 'weird', strokeJoin: 'unknown' }));
  const props = stroked.pages[0].root.children[0].props;
  assert.equal(props.strokeAlign, 'center');
  assert.equal(props.strokeStyle, 'solid');
  assert.equal(props.strokeJoin, 'miter');
  assert.equal(props.strokeCap, 'butt');
});

test('图标样式参数超出范围或颜色格式错误会被拒绝', () => {
  assert.throws(() => validateDocument(wrap({ opacity: 101 })), /opacity/);
  assert.throws(() => validateDocument(wrap({ fillOpacity: -1 })), /fillOpacity/);
  assert.throws(() => validateDocument(wrap({ strokeWidth: 41 })), /strokeWidth/);
  assert.throws(() => validateDocument(wrap({ strokeOpacity: 120 })), /strokeOpacity/);
  assert.throws(() => validateDocument(wrap({ strokeMiter: 0 })), /strokeMiter/);
  assert.throws(() => validateDocument(wrap({ strokeColor: 'red' })), /HEX/);
  assert.throws(() => validateDocument(wrap({ fillColor: '#FFF' })), /HEX/);
});


test('模型约定与编辑面板都把图标颜色定义为改图标自身，而不是外加描边', () => {
  assert.match(nativeContract, /recolor the icon's own strokes\/shapes/);
  assert.match(nativeContract, /never draw a frame around an icon/);
  assert.doesNotMatch(nativeContract, /stroke draws around the layer bounds/);
  const page = readFileSync(new URL('../android-studio.html', import.meta.url), 'utf8');
  assert.match(page, /data-prop="iconColor"/);
  assert.match(page, /data-prop="iconStrength"/);
  assert.match(page, /图标颜色与线条/);
  assert.doesNotMatch(page, /data-prop="strokeColor"/);
  assert.doesNotMatch(page, /data-prop="strokeAlign"/);
});


test('图标缩放锚点只接受九宫格枚举，非法值回退左上角', () => {
  const keep = validateDocument(wrap({ width: 20, height: 20, anchor: 'bottom-right' }));
  assert.equal(keep.pages[0].root.children[0].props.anchor, 'bottom-right');
  const bad = validateDocument(wrap({ width: 20, height: 20, anchor: 'bogus' }));
  assert.equal(bad.pages[0].root.children[0].props.anchor, 'top-left');
  const plain = validateDocument(wrap({ width: 20, height: 20 }));
  assert.equal(plain.pages[0].root.children[0].props.anchor, undefined);
  const page = readFileSync(new URL('../android-studio.html', import.meta.url), 'utf8');
  assert.match(page, /data-anchor=/);
  assert.match(page, /function resizeImageByAnchor/);
  assert.match(page, /缩放锚点/);
});

test('自由定位元素的 X／Y 允许负数并取整，编辑面板提供位置输入', () => {
  const doc = validateDocument(wrap({ x: -61.6, y: 406.2, width: 114, height: 40 }));
  const props = doc.pages[0].root.children[0].props;
  assert.equal(props.x, -62);
  assert.equal(props.y, 406);
  assert.throws(() => validateDocument(wrap({ x: -3001 })), /x/);
  const page = readFileSync(new URL('../android-studio.html', import.meta.url), 'utf8');
  assert.match(page, /function positionField/);
  assert.match(page, /位置（相对父级左上角）/);
  // 位置输入允许负数，不能像宽高那样被 Math.max(0,…) 夹回 0。
  assert.match(page, /if\(key!=='x'&&key!=='y'\)value=Math\.max\(0,value\)/);
});
