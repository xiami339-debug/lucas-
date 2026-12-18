import test from 'node:test';
import assert from 'node:assert/strict';
import {buildPrdPrompt,readPrototypeConnections,validatePrd,validatePrdItems,prdAcceptance,prdReviewResults,prdDevelopmentText} from '../lib/prd.mjs';

test('需求和 Figma 都能给 AI 提供 PRD 依据；无依据时报告错误',()=>{
  assert.match(buildPrdPrompt({brief:'做一个计时器'}),/做一个计时器/);
  assert.match(buildPrdPrompt({prdPages:[{name:'计时器',prototype:[{target:'1:2'}]}]}),/"target":"1:2"/);
  assert.throws(()=>buildPrdPrompt({}),/填写项目需求或导入/);
});

test('从真实节点结构提取可用连线，不重复统计旧字段或隐藏节点',()=>{
  const frame={children:[
    {id:'1:1',name:'打开计算器',transitionNodeID:'1:2',interactions:[
      {trigger:{type:'ON_CLICK'},actions:[{type:'NODE',navigation:'NAVIGATE',destinationId:'1:2'}]},
    ]},
    {id:'1:3',name:'返回',reactions:[{trigger:{type:'ON_CLICK'},action:{type:'BACK'}}]},
    {id:'1:4',visible:false,transitionNodeID:'1:5'},
  ]};
  assert.deepEqual(readPrototypeConnections(frame).map(({action,target})=>[action,target]),[['NAVIGATE','1:2'],['BACK',null]]);
});

test('不把缺少章节或章节为空的 AI 输出保存成 PRD',()=>{
  const valid=['功能描述','数据结构','交互逻辑','验收标准','待确认事项'].map(h=>'## '+h+'\n暂无').join('\n');
  assert.equal(validatePrd(valid),valid);
  assert.throws(()=>validatePrd(valid.replace('## 数据结构\n暂无','## 数据结构')),/数据结构/);
});


test('同一份定稿条目用于开发和验收，缺页及定稿不一致均不能通过',()=>{
  const base={page:'首页',title:'打开计算器',action:'点击计算器',expected:'打开计算器页'};
  const items=validatePrdItems([
    {...base,id:'ready',pageId:'home',designVersion:'approved'},
    {...base,id:'missing',pageId:'tools',designVersion:'approved'},
    {...base,id:'old',pageId:'settings',designVersion:'new'},
    {...base,id:'unlinked'},
  ],true);
  const document={prd:'当前确认的正文',prdItems:items,pages:[{id:'home',designVersion:'approved'},{id:'settings',designVersion:'old'}]};
  const report=prdAcceptance(document);
  assert.deepEqual(report.items.map(item=>item.status),['unverified','missing','missing','unverified']);
  assert.match(prdDevelopmentText(document,'home'),/"id":"ready"/);
  assert.doesNotMatch(prdDevelopmentText(document,'home'),/"id":"missing"/);
  assert.throws(()=>prdReviewResults(report,[{id:'old',status:'passed',note:'通过'}]),/无法记录/);
  assert.throws(()=>prdReviewResults(report,[{id:'ready',status:'passed',note:''}]),/填写/);
  assert.throws(()=>validatePrdItems([items[0],items[0]],true),/重复/);
});

test('相关页面及数据变化使旧实测失效，无关 PRD 正文和当前画板变化保留记录',()=>{
  const document={prd:'确认的正文',prdItems:validatePrdItems([
    {id:'link',pageId:'home',title:'跳转',action:'点击',expected:'打开页面',dataKeys:['count']},
  ],true),pages:[{id:'home',root:{action:{type:'navigate',target:'tools'}}},{id:'tools'}],activePage:'home'};
  const report=prdAcceptance(document);
  const saved={key:report.key,results:prdReviewResults(report,[{id:'link',status:'passed',note:'已打开'}])};
  assert.equal(prdAcceptance({...document,activePage:'tools',features:{quality:{replay:{passed:true}}}},saved).items[0].status,'passed');
  assert.equal(prdAcceptance({...document,prd:'修改后的正文'},saved).items[0].status,'passed');
  assert.equal(prdAcceptance({...document,appState:{values:{count:'3'}}},saved).items[0].status,'unverified');
  assert.equal(prdAcceptance({...document,pages:[document.pages[0],{id:'tools',root:{text:'已变更'}}]},saved).items[0].status,'unverified');
  const oldEvidence={key:report.key,results:saved.results.map(entry=>({...entry,fingerprint:'a'.repeat(64)}))};
  assert.equal(prdAcceptance(document,oldEvidence).items[0].status,'passed');
  assert.equal(prdAcceptance({...document,appState:{values:{count:'3'}}},oldEvidence).items[0].status,'unverified');
  document.pages[0].root.action={type:'toast',message:'点击'};
  assert.equal(prdAcceptance(document,saved).items[0].status,'unverified');
});
