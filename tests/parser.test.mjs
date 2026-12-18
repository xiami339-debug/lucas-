import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  analyzeProject, openPage, findNode, setProp, applyEdit,
  listAdapters, detectAdapter, dumpPage,
} from '../lib/parser/index.mjs';
import { walk } from '../lib/parser/schema.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const COMPOSE_FIXTURE = path.join(HERE, 'fixtures', 'compose-app');
const XML_FIXTURE = path.join(HERE, 'fixtures', 'xml-app');

function copyDir(from, to) {
  fs.cpSync(from, to, { recursive: true });
  return to;
}

function tempCopy(fixture) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-parser-'));
  const target = path.join(dir, 'app-project');
  copyDir(fixture, target);
  return target;
}

function findAll(root, predicate) {
  const hits = [];
  walk(root, (node) => { if (predicate(node)) hits.push(node); });
  return hits;
}

function byText(root, text) {
  const hit = findAll(root, (n) => n.text === text)[0];
  assert.ok(hit, `没找到文案为「${text}」的节点`);
  return hit;
}

describe('适配器注册表', () => {
  test('同时提供 compose 与 xml 两套', () => {
    const ids = listAdapters().map((a) => a.id).sort();
    assert.deepEqual(ids, ['compose', 'xml']);
  });

  test('每套适配器都声明了可读 / 可写属性', () => {
    for (const adapter of listAdapters()) {
      assert.ok(adapter.capabilities.read.length > 0, `${adapter.id} 没有声明可读属性`);
      assert.ok(adapter.capabilities.write.length > 0, `${adapter.id} 没有声明可写属性`);
    }
  });
});

describe('工程识别', () => {
  test('Compose 工程被识别为 compose', () => {
    const report = analyzeProject(COMPOSE_FIXTURE);
    assert.equal(report.ok, true);
    assert.equal(report.adapter, 'compose');
    assert.equal(report.pages.length, 2);
    assert.deepEqual(report.pages.map((p) => p.name).sort(), ['HomeScreen', 'ProjectDetailScreen']);
    assert.ok(report.pages.every((p) => p.entry));
  });

  test('View + XML 工程被识别为 xml', () => {
    const report = analyzeProject(XML_FIXTURE);
    assert.equal(report.ok, true);
    assert.equal(report.adapter, 'xml');
    assert.equal(report.pages.length, 1);
    assert.match(report.pages[0].name, /activity_home/);
  });

  test('强制指定适配器时优先于自动识别', () => {
    const detection = detectAdapter(XML_FIXTURE, 'compose');
    assert.equal(detection.adapter.id, 'compose');
  });

  test('两种工程都不是时给出明确原因', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-empty-'));
    fs.writeFileSync(path.join(dir, 'README.txt'), 'nothing here');
    const report = analyzeProject(dir);
    assert.equal(report.ok, false);
    assert.match(report.error, /没能识别/);
  });
});

describe('Compose 解析', () => {
  let root;

  before(() => {
    root = openPage(COMPOSE_FIXTURE, 'HomeScreen').root;
  });

  test('根节点是 Column，读到内边距与背景', () => {
    const session = openPage(COMPOSE_FIXTURE, 'HomeScreen');
    assert.equal(session.root.type, 'Column');
    assert.equal(session.root.props.paddingX, 20);
    assert.equal(session.root.props.background, '#F8F6F5');
    assert.equal(session.root.props.width, 'match');
  });

  test('标题读对文案、字号、字重、颜色', () => {
    const title = byText(root, '水平线施工');
    assert.equal(title.type, 'Text');
    assert.equal(title.props.fontSize, 26);
    assert.equal(title.props.fontWeight, 700);
    assert.equal(title.props.color, '#242424');
    assert.equal(title.source.line, 31);
  });

  test('嵌套结构正确：Card > Column > Text', () => {
    const card = findAll(root, (n) => n.type === 'Card')[0];
    assert.ok(card, '没有解析出 Card');
    assert.equal(card.children[0].type, 'Column');
    assert.equal(byText(card, '丹霞新苑5栋1404').props.fontSize, 15);
  });

  test('按钮的唯一子 Text 被并成按钮文案，不在图层里重复', () => {
    const button = findAll(root, (n) => n.type === 'Button')[0];
    assert.equal(button.text, '关于我们');
    assert.equal(button.children.length, 0);
    assert.ok(button.spans.text, '按钮文案要有可写回的位置');
  });

  test('链式 modifier 依次读取：Spacer 的宽高与背景', () => {
    const spacer = findAll(root, (n) => n.type === 'Spacer')[0];
    assert.equal(spacer.props.width, 21);
    assert.equal(spacer.props.height, 3);
    assert.equal(spacer.props.background, '#FFD600');
  });

  test('圆角从 clip(RoundedCornerShape) 读出来', () => {
    const card = findAll(root, (n) => n.type === 'Card')[0];
    assert.equal(card.props.radius, 6);
  });

  test('节点 id 在有变量名时用变量名，否则用路径', () => {
    const ids = findAll(root, () => true).map((n) => n.id);
    assert.equal(new Set(ids).size, ids.length, 'id 有重复');
    assert.ok(ids.every((id) => typeof id === 'string' && id.length > 0));
  });
});

describe('Compose 写回', () => {
  test('改字号生成正确的代码片段与区间', () => {
    const result = setProp({ dir: COMPOSE_FIXTURE, pageId: 'HomeScreen', nodeId: byText(openPage(COMPOSE_FIXTURE, 'HomeScreen').root, '水平线施工').id, prop: 'fontSize', value: 28 });
    assert.equal(result.edit.from, '26.sp');
    assert.equal(result.edit.replacement, '28.sp');
  });

  test('改圆角会替换整段 RoundedCornerShape', () => {
    const root = openPage(COMPOSE_FIXTURE, 'HomeScreen').root;
    const card = findAll(root, (n) => n.type === 'Card')[0];
    const result = setProp({ dir: COMPOSE_FIXTURE, pageId: 'HomeScreen', nodeId: card.id, prop: 'radius', value: 10 });
    assert.equal(result.edit.from, 'RoundedCornerShape(6.dp)');
    assert.equal(result.edit.replacement, 'RoundedCornerShape(10.dp)');
  });

  test('改颜色输出 Color(0xFF...)', () => {
    const root = openPage(COMPOSE_FIXTURE, 'HomeScreen').root;
    const title = byText(root, '水平线施工');
    const result = setProp({ dir: COMPOSE_FIXTURE, pageId: 'HomeScreen', nodeId: title.id, prop: 'color', value: '#1A1A1A' });
    assert.equal(result.edit.replacement, 'Color(0xFF1A1A1A)');
  });

  test('真正写盘后重新解析能读到新值，并留下备份', () => {
    const dir = tempCopy(COMPOSE_FIXTURE);
    const root = openPage(dir, 'HomeScreen').root;
    const title = byText(root, '水平线施工');
    const { edit } = setProp({ dir, pageId: 'HomeScreen', nodeId: title.id, prop: 'fontSize', value: 28 });
    const applied = applyEdit(dir, edit);
    assert.equal(applied.changed, true);
    assert.ok(fs.existsSync(applied.backup));

    const after = byText(openPage(dir, 'HomeScreen').root, '水平线施工');
    assert.equal(after.props.fontSize, 28);
    const source = fs.readFileSync(after.source.file, 'utf8');
    assert.match(source, /fontSize = 28\.sp/);
    assert.doesNotMatch(source, /fontSize = 26\.sp/);
  });

  test('不可写的属性给出可行动的错误', () => {
    const root = openPage(COMPOSE_FIXTURE, 'HomeScreen').root;
    const title = byText(root, '水平线施工');
    assert.throws(
      () => setProp({ dir: COMPOSE_FIXTURE, pageId: 'HomeScreen', nodeId: title.id, prop: 'radius', value: 8 }),
      /没有 radius 的可写位置/,
    );
  });
});

describe('XML 解析', () => {
  let root;

  before(() => {
    root = openPage(XML_FIXTURE, 'layout/activity_home.xml').root;
  });

  test('根节点 LinearLayout(vertical) -> Column，资源引用已解析', () => {
    assert.equal(root.type, 'Column');
    assert.equal(root.props.paddingX, 20);
    assert.equal(root.props.background, '#F8F6F5');
    assert.equal(root.props.width, 'match');
  });

  test('TextView 的 @string/@color 被解析成真实值', () => {
    const title = findNode(root, 'title');
    assert.equal(title.text, '水平线施工');
    assert.equal(title.type, 'Text');
    assert.equal(title.props.fontSize, 26);
    assert.equal(title.props.color, '#242424');
    assert.equal(title.props.fontWeight, 700);
  });

  test('横向 LinearLayout 读成 Row', () => {
    const row = findAll(root, (n) => n.type === 'Row')[0];
    assert.ok(row);
    assert.equal(row.children.length, 2);
    assert.equal(row.children[0].id, 'btn_about');
    assert.equal(row.children[0].props.width, 106);
    assert.equal(row.children[0].props.height, 30);
    assert.equal(row.children[0].props.background, '#FFD600');
    assert.equal(row.children[0].text, '关于我们');
  });

  test('CardView 是 Card，圆角与底色都对', () => {
    const card = findNode(root, 'card_project');
    assert.equal(card.type, 'Card');
    assert.equal(card.props.radius, 6);
    assert.equal(card.props.background, '#FFFFFF');
    assert.equal(findNode(card, 'project_name').text, '丹霞新苑5栋1404');
  });

  test('id 来自 @+id，缺失时用路径兜底', () => {
    const ids = findAll(root, () => true).map((n) => n.id);
    assert.ok(ids.includes('title'));
    assert.ok(ids.every(Boolean));
    assert.equal(new Set(ids).size, ids.length);
  });
});

test('只改左右内距后，上下内距保留原值', () => {
  const dir = tempCopy(COMPOSE_FIXTURE);
  const pageId = 'HomeScreen';
  const nodeId = openPage(dir, pageId).root.id;
  applyEdit(dir, setProp({ dir, pageId, nodeId, prop: 'paddingX', value: 40 }).edit);
  const { paddingX, paddingY } = openPage(dir, pageId).root.props;
  assert.deepEqual([paddingX, paddingY], [40, 20]);
});

test('Compose 文案中的美元符号按字面量写入并读回', () => {
  const dir = tempCopy(COMPOSE_FIXTURE);
  const pageId = 'HomeScreen';
  const title = byText(openPage(dir, pageId).root, '水平线施工');
  const value = '总价 $price 与 $5';
  const { edit } = setProp({ dir, pageId, nodeId: title.id, prop: 'text', value });
  assert.equal(edit.replacement, '"总价 \\$price 与 \\$5"');
  applyEdit(dir, edit);
  byText(openPage(dir, pageId).root, value);
});

test('XML 文案中的引号、尖括号和与号可写回并按原文读出', () => {
  const dir = tempCopy(XML_FIXTURE);
  const pageId = 'layout/activity_home.xml';
  const value = '他说"你好" & <欢迎>，it\'s OK';
  const { edit } = setProp({ dir, pageId, nodeId: 'title', prop: 'text', value });
  assert.doesNotMatch(edit.replacement, /["'<>]|&(?!quot;|apos;|lt;|gt;|amp;)/);
  applyEdit(dir, edit);
  assert.equal(findNode(openPage(dir, pageId).root, 'title').text, value);
});

describe('XML 写回', () => {
  test('改字号输出 28sp', () => {
    const root = openPage(XML_FIXTURE, 'layout/activity_home.xml').root;
    const title = findNode(root, 'title');
    const result = setProp({ dir: XML_FIXTURE, pageId: 'layout/activity_home.xml', nodeId: title.id, prop: 'fontSize', value: 28 });
    assert.equal(result.edit.from, '26sp');
    assert.equal(result.edit.replacement, '28sp');
  });

  test('写盘后重新解析读到新值，且只改了一处', () => {
    const dir = tempCopy(XML_FIXTURE);
    const pageId = 'layout/activity_home.xml';
    const title = findNode(openPage(dir, pageId).root, 'title');
    const { edit } = setProp({ dir, pageId, nodeId: title.id, prop: 'fontSize', value: 30 });
    const applied = applyEdit(dir, edit);
    assert.equal(applied.changed, true);

    const after = findNode(openPage(dir, pageId).root, 'title');
    assert.equal(after.props.fontSize, 30);
    const source = fs.readFileSync(after.source.file, 'utf8');
    assert.equal((source.match(/android:textSize="30sp"/g) || []).length, 1);
  });

  test('改背景色写回十六进制', () => {
    const root = openPage(XML_FIXTURE, 'layout/activity_home.xml').root;
    const card = findNode(root, 'card_project');
    const result = setProp({ dir: XML_FIXTURE, pageId: 'layout/activity_home.xml', nodeId: card.id, prop: 'background', value: '#FAFAFA' });
    assert.equal(result.edit.replacement, '#FAFAFA');
  });
});

describe('导出交接数据', () => {
  test('dumpPage 给出可做规格表的行', () => {
    const dump = dumpPage(COMPOSE_FIXTURE, 'HomeScreen');
    assert.equal(dump.adapter, 'compose');
    assert.ok(dump.rows.length >= 8);
    const title = dump.rows.find((r) => r.text === '水平线施工');
    assert.equal(title.props.fontSize, 26);
    assert.ok(title.line > 0);
    assert.ok(title.depth >= 1);
  });
});
