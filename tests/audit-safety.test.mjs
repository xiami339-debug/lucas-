import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeNativePage, validateDocument, starterDocument } from '../android-native.mjs';
import { cleanDocument } from '../lib/document-clean.mjs';
import { nextRunnableIndex, normalizePlanTasks, createPlanRun, planInputKey } from '../lib/plan-executor.mjs';

const makeNode = (id, type, extra={}) => ({id,type,name:id,text:'',props:{},children:[],...extra});

test('按稳定 Figma ID 保留原动作，并阻止替换掉仍有动作的图层',()=>{
  const current=validateDocument({...starterDocument('案例',''),pages:[
    {id:'home',name:'首页',root:makeNode('home-root','Column',{children:[
      makeNode('home-f1','Button',{action:{type:'count'},text:'保存'}),
    ]})},
  ]});
  const target={id:'home',replaceDesign:true,preserveActions:true};
  const generated={root:makeNode('root','Column',{children:[makeNode('f1','Button',{text:'确认'})]})};
  const next=mergeNativePage(current,target,generated);
  assert.equal(next.pages[0].root.children[0].text,'确认');
  assert.equal(next.pages[0].root.children[0].action.type,'count');
  generated.root.children[0].type='Image';
  assert.throws(()=>mergeNativePage(current,target,generated),/移除已绑定动作/);
  assert.equal(current.pages[0].root.children[0].action.type,'count');
});

test('现有工程的整理保留同名不同内容页及 PRD 关联',()=>{
  const document={pages:[
    {id:'first',name:'详情',root:makeNode('a','Column',{children:[makeNode('b','Text',{text:'商品'})]})},
    {id:'second',name:'详情',root:makeNode('c','Column',{children:[makeNode('d','Text',{text:'政策'})]})},
  ],activePage:'first',prdItems:[{id:'prd',pageId:'second'}]};
  const result=cleanDocument(document,{preservePages:true});
  assert.deepEqual(result.document.pages.map(page=>page.id),['first','second']);
  assert.equal(result.document.prdItems[0].pageId,'second');
});

test('开发计划跳过尚有前置依赖的条目，PRD 或版本变化使计划基线变化',()=>{
  const items=[{id:'first',title:'登录',pageId:'home'},{id:'second',title:'购买',pageId:'home',dependencies:['登录']}];
  const document={prd:'原稿',pages:[{id:'home',designVersion:'v1'}],prdItems:items};
  const tasks=normalizePlanTasks(['second','first'].map(prdId=>({prdId,implementation:'实现',verification:'校验'})),items);
  const run=createPlanRun('project',tasks);
  assert.equal(nextRunnableIndex(run),1);
  run.tasks[1].status='done';
  run.cursor=2;
  assert.equal(nextRunnableIndex(run),0);
  run.tasks[1].status='blocked';
  assert.equal(nextRunnableIndex(run),-1);
  assert.notEqual(planInputKey(document),planInputKey({...document,pages:[{id:'home',designVersion:'v2'}]}));
});
