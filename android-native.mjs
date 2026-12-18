import { createDocumentAssets } from './lib/document-assets.mjs';
import { validatePrd, validatePrdItems, prdAcceptance, prdReviewResults, isPassedReviewStatus } from './lib/prd.mjs';
import { normalizePlanTasks, createPlanRun, applyTaskPatch, nextRunnableIndex, planSummary, planInputKey, explainWaitingTasks } from './lib/plan-executor.mjs';
import { applyDocumentOps } from './lib/doc-patch.mjs';
import { readFile, writeFile, mkdir, rename, link, cp, stat, access, rm, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID, timingSafeEqual, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { normalizeAppState, sanitizeFeatures, FEATURE_ACTIONS, staleToastAction, analyzeFeaturesLocal, applyFeaturePlan, auditFeatureCompleteness, mergeFeaturePlan, featurePlanSummary, featureGateApplies, exportGateDecision } from './lib/feature-plan.mjs';
import { cleanDocument, describeCleanReport } from './lib/document-clean.mjs';
import { collectReplayPlan, adjustBoundaryState, describeReplayPlan } from './lib/interaction-replay.mjs';

export const nativeContract = `Return a JSON document as a JSON-encoded string in the document field. Schema:
{name:string,brief:string,activePage:string,tokens:{background:"#hex"},pages:[{id:string,name:string,root:Node}]}.
Node={id:unique stable string,name:Chinese layer name,type:"Column"|"Row"|"Card"|"Text"|"Button"|"Image"|"Spacer",text:string,props:{visible:boolean,width:number,height:number,paddingX:number,paddingY:number,gap:number,radius:number,fontSize:number,fontWeight:number,color:"#hex",background:"#hex",align:"start"|"center"|"end",borderWidth:number,borderColor:"#hex",opacity:number,fillColor:"#hex",fillOpacity:number,strokeWidth:number,strokeColor:"#hex",strokeOpacity:number,strokeAlign:"inside"|"center"|"outside",strokeStyle:"solid"|"dashed",strokeJoin:"miter"|"round"|"bevel",strokeCap:"butt"|"round"|"square",strokeMiter:number,src:string,fit:"crop"|"fit"},children:Node[],action?:{type:"navigate"|"toast"|"count",target?:pageId,message?:string}}.
All measurements are Android dp and text sp on a 393dp wide phone. width/height -1 means auto; containers fill width by default, Text wraps by default. Row children must have explicit widths or wrap-content Text; no weight support. Keep IDs stable across revisions and preserve manually edited props unless expressly asked to change them. Column/Card support gap and child alignment; Text alignment requires explicit width. Root is a Column with paddingX 20, paddingY 16 and gap. Native safe areas are handled automatically. Image src must be empty unless real image data was supplied; use tasteful colored image placeholders with descriptive text and report missing assets. Never set whole design screenshot as a background or image. Produce real native element hierarchy, not HTML, CSS, WebView, SVG or source code. Include all empty/loading/error text as appropriate, but limit initial app to 1-5 pages and <150 nodes. Buttons use supported actions only; do not claim login/cloud/camera or storage functionality is implemented. Return concise Chinese summary with any approximations. All numeric values (width, height, padding, gap, radius, fontSize, borderWidth, x, y, fontWeight, opacity, fillOpacity, strokeWidth, strokeOpacity, strokeMiter) must be whole integers with no decimal points. opacity/fillOpacity/strokeOpacity are 0-100. On Image/icon layers, fillColor+fillOpacity recolor the icon's own strokes/shapes (like editing an SVG's fill/stroke color; fillOpacity 0 keeps original colors, 100 replaces them with fillColor), and strokeWidth only thickens the icon's own lines (0 keeps the original line weight). Do not set strokeAlign/strokeStyle/strokeCap/strokeJoin/strokeMiter on Image layers and never draw a frame around an icon.`;

const TYPES = new Set(['Column','Row','Card','Text','Button','Image','Spacer','Input','List','Wheel']);
// 通用运行时动作（FeatureRuntime.perform 支持）：状态补丁/开关/循环/步进/弹窗/菜单/筛选/返回。
// 旧 9 种功能动作仍走各自的严格校验；通用动作只做结构与大小上限的安全清洗，保留字段供运行时解释。
const RUNTIME_ACTIONS = ['patch','toggle','cycle','adjust','prompt','openMenu','closeMenu','filter','back'];
function sanitizeRuntimeAction(value, depth = 0) {
 if (value === null || typeof value === 'boolean') return value;
 if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
 if (typeof value === 'string') return value.slice(0, 4000);
 if (Array.isArray(value)) return value.slice(0, 200).map(item => sanitizeRuntimeAction(item, depth + 1));
 if (typeof value === 'object' && depth < 8) {
  const out = {}; let count = 0;
  for (const [key, item] of Object.entries(value)) {
   if (count++ >= 300) break;
   if (typeof key !== 'string' || key.length > 64 || item === undefined) continue;
   const cleaned = sanitizeRuntimeAction(item, depth + 1);
   if (cleaned !== undefined) out[key] = cleaned;
  }
  return out;
 }
 return undefined;
}
const KEY_RE = /^[a-zA-Z0-9_]{1,40}$/;
const UUID = /^[a-f0-9-]{36}$/;
const ID = /^[a-zA-Z0-9_-]{1,80}$/;
const hex = /^#[a-fA-F0-9]{6}(?:[a-fA-F0-9]{2})?$/;
const sleep = ms => new Promise(r=>setTimeout(r,ms));
export function validateDocument(input) {
 if(!input || typeof input!=='object' || !Array.isArray(input.pages) || !input.pages.length || input.pages.length>60) throw new Error('需要 1–60 个页面。');
 const doc=structuredClone(input), ids=new Set(), pages=new Set();let count=0;
 for(const page of doc.pages){if(!ID.test(page.id)||pages.has(page.id))throw new Error('页面编号无效或重复。');pages.add(page.id);page.name=String(page.name||'页面').slice(0,60);}
 function visit(n,depth=0){
  if(!n||!ID.test(n.id)||ids.has(n.id)||!TYPES.has(n.type)||depth>30||++count>3000)throw new Error('元素类型、层级或编号无效。');
  ids.add(n.id);n.name=String(n.name||n.type).slice(0,80);n.text=String(n.text||'').slice(0,5000);
  const p=n.props||{}, clean={};
  for(const [key,min,max] of [['x',-3000,3000],['y',-3000,10000],['width',-1,1600],['height',-1,3000],['paddingX',0,200],['paddingY',0,300],['gap',0,200],['radius',0,200],['fontSize',8,120],['fontWeight',100,900],['borderWidth',0,12],['opacity',0,100],['fillOpacity',0,100],['strokeWidth',0,40],['strokeOpacity',0,100],['strokeMiter',1,180],['rotation',-360,360],['lineHeight',0,400],['letterSpacing',-20,40],['blur',0,60]]){
   if(p[key]!==undefined){
    const raw=Number(p[key]);if(!Number.isFinite(raw))throw new Error(key+' 参数超出范围。');
    // 行高与字距在 393dp 画布上经常是小数（Figma 1080px 画板 ×0.364），取整会丢字距或把行高挤在一起；仅这两项保留两位小数，其余尺寸仍取整。
    const value=(key==='lineHeight'||key==='letterSpacing')?Math.round(raw*100)/100:Math.round(raw);
    if(value<min||value>max)throw new Error(key+' 参数超出范围。');clean[key]=value;
   }
  }
  for(const key of ['color','background','borderColor','fillColor','strokeColor'])if(p[key]){if(!hex.test(p[key]))throw new Error('颜色必须为 HEX 格式。');clean[key]=p[key];}
  if(typeof p.fontFamily==='string'&&['sans-serif','serif','monospace','cursive'].includes(p.fontFamily))clean.fontFamily=p.fontFamily;
  if(p.ellipse===true)clean.ellipse=true;
  if(p.gradient!==undefined&&p.gradient!==null){
   const g=p.gradient,stopList=Array.isArray(g?.stops)?g.stops:[];
   if(!['linear','radial','angular'].includes(g?.type)||stopList.length<2||stopList.length>8)throw new Error('渐变参数无效。');
   const stops=stopList.map(stop=>{
    const position=Math.round(Number(stop?.position)),color=String(stop?.color||'');
    if(!Number.isFinite(position)||position<0||position>100||!hex.test(color))throw new Error('渐变参数无效。');
    return {position,color};
   });
   clean.gradient=g.type==='linear'?{type:g.type,angle:Math.max(-360,Math.min(360,Math.round(Number(g.angle)||0))),stops}:{type:g.type,stops};
  }
  if(p.shadows!==undefined&&p.shadows!==null){
   if(!Array.isArray(p.shadows)||p.shadows.length>4)throw new Error('阴影参数无效。');
   const shadows=p.shadows.map(s=>{
    const part=(value,min,max)=>{const raw=Number(value??0),n=Math.round(raw);if(!Number.isFinite(n)||n<min||n>max)throw new Error('阴影参数无效。');return n;};
    const color=String(s?.color||'');
    if(!hex.test(color))throw new Error('阴影参数无效。');
    return {x:part(s?.x,-400,400),y:part(s?.y,-400,400),blur:part(s?.blur,0,200),spread:part(s?.spread,-100,100),color};
   });
   if(shadows.length)clean.shadows=shadows;
  }
  if(p.layout==='absolute')clean.layout='absolute';
  if(p.singleLine===true)clean.singleLine=true;
  if(p.noWrap===true)clean.noWrap=true;
  if(p.valign!==undefined&&['top','center','bottom'].includes(p.valign))clean.valign=p.valign;
  // 功能补齐扩展属性：输入框 / 列表 / 转盘
  for(const key of ['valueKey','dataKey','textKey','resultKey'])if(typeof p[key]==='string'&&KEY_RE.test(p[key]))clean[key]=p[key];
  for(const key of ['placeholder','initialValue','emptyText'])if(typeof p[key]==='string')clean[key]=String(p[key]).slice(0,200);
  for(const key of ['itemBg','itemTextColor','deleteColor'])if(typeof p[key]==='string'&&hex.test(p[key]))clean[key]=p[key];
  for(const [key,min,max] of [['maxLength',0,1000],['itemHeight',24,200],['itemGap',0,40],['itemRadius',0,100],['itemPaddingX',0,80],['itemFontSize',8,60],['itemFontWeight',100,900],['deleteSize',12,64],['minItems',2,12],['spinDuration',600,6000]]){
   if(p[key]!==undefined){const raw=Number(p[key]);if(!Number.isFinite(raw))throw new Error(key+' 参数超出范围。');const value=Math.round(raw);if(value<min||value>max)throw new Error(key+' 参数超出范围。');clean[key]=value;}
  }
  if(p.clearable===true)clean.clearable=true;
  if(p.deletable===true)clean.deletable=true;
  if(Array.isArray(p.colors)){
   const list=p.colors.slice(0,12).map(c=>String(c));
   if(list.some(c=>!hex.test(c)))throw new Error('转盘配色必须为 HEX 格式。');
   if(list.length)clean.colors=list;
  }
  if(Array.isArray(p.spans)&&p.spans.length>1&&p.spans.length<=24&&n.type==='Text'){
   const spans=[],joined=[];
   for(const s of p.spans){
    if(!s||typeof s.text!=='string'||!s.text)continue;
    const span={text:s.text.slice(0,5000)};joined.push(span.text);
    if(s.color!==undefined){const c=String(s.color);if(!hex.test(c))throw new Error('混排文字颜色无效。');span.color=c;}
    if(s.fontSize!==undefined){const v=Math.round(Number(s.fontSize));if(!Number.isFinite(v)||v<8||v>120)throw new Error('混排文字字号无效。');span.fontSize=v;}
    if(s.fontWeight!==undefined){const v=Math.round(Number(s.fontWeight));if(!Number.isFinite(v)||v<100||v>900)throw new Error('混排文字字重无效。');span.fontWeight=v;}
    if(s.letterSpacing!==undefined){const v=Math.round(Number(s.letterSpacing)*100)/100;if(!Number.isFinite(v)||v<-20||v>40)throw new Error('混排文字字距无效。');span.letterSpacing=v;}
    spans.push(span);
   }
   if(spans.length>1&&joined.join('')===String(n.text||''))clean.spans=spans;
  }
  if(p.anchor!==undefined)clean.anchor=['top-left','top-center','top-right','middle-left','middle-center','middle-right','bottom-left','bottom-center','bottom-right'].includes(p.anchor)?p.anchor:'top-left';
  clean.visible=p.visible!==false;clean.align=['start','center','end'].includes(p.align)?p.align:'start';clean.fit=p.fit==='fit'?'fit':'crop';
  if(['strokeWidth','strokeColor','strokeOpacity','strokeAlign','strokeStyle','strokeJoin','strokeCap','strokeMiter'].some(key=>p[key]!==undefined)){
   clean.strokeAlign=['inside','center','outside'].includes(p.strokeAlign)?p.strokeAlign:'center';
   clean.strokeStyle=p.strokeStyle==='dashed'?'dashed':'solid';
   clean.strokeJoin=['miter','round','bevel'].includes(p.strokeJoin)?p.strokeJoin:'miter';
   clean.strokeCap=['butt','round','square'].includes(p.strokeCap)?p.strokeCap:'butt';
  }
  if(p.src){if(typeof p.src!=='string'||p.src.length>56*1024*1024||!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(p.src))throw new Error('图片需要是本地 PNG/JPEG/WebP，且小于 40MB。');clean.src=p.src;}
  const cut=n.cut,rect=cut?.rect;
  if(n.type==='Image'&&clean.src?.startsWith('data:image/png;base64,')&&
    typeof cut?.id==='string'&&UUID.test(cut.id)&&typeof cut.effectId==='string'&&UUID.test(cut.effectId)&&
    rect&&[rect.x,rect.y,rect.w,rect.h].every(Number.isSafeInteger)&&rect.x>=0&&rect.y>=0&&rect.w>0&&rect.h>0){
   n.cut={id:cut.id,effectId:cut.effectId,name:String(cut.name||'素材').slice(0,60),rect:{x:rect.x,y:rect.y,w:rect.w,h:rect.h}};
  }else delete n.cut;
  n.props=clean;n.children=Array.isArray(n.children)?n.children:[];n.children.forEach(c=>visit(c,depth+1));
  if(n.action){
   if(!n.action||typeof n.action!=='object'||(!FEATURE_ACTIONS.includes(n.action.type)&&!RUNTIME_ACTIONS.includes(n.action.type)))throw new Error('交互动作无效。');
   const a=n.action,type=a.type,out={type};
   if(RUNTIME_ACTIONS.includes(type)){
    const cleaned=sanitizeRuntimeAction(a)||{};
    cleaned.type=type;
    n.action=cleaned;
    return;
   }
   const usesTarget=['navigate','addItemDialog','appendItem','removeItem','clearInput','saveData','spinWheel'].includes(type);
   if(usesTarget)out.target=String(a.target||'').slice(0,80);
   const defaultMessage={navigate:'已点击',toast:'已点击',count:'已点击',addItemDialog:'已添加',appendItem:'已添加',removeItem:'已删除',clearInput:'已清空',saveData:'已保存',spinWheel:'已抽出'}[type]||'已点击';
   out.message=String(a.message||defaultMessage).slice(0,200);
   if(type==='navigate'&&typeof a.parameter==='string'&&a.parameter)out.parameter=a.parameter.slice(0,200);
   if(type==='addItemDialog'){
    out.title=String(a.title||'添加').slice(0,40);
    out.placeholder=String(a.placeholder||'请输入').slice(0,80);
    const v=a.validation&&typeof a.validation==='object'?a.validation:{};
    let maxLength=Math.round(Number(v.maxLength));if(!Number.isFinite(maxLength)||maxLength<1||maxLength>100)maxLength=12;
    out.validation={nonEmpty:v.nonEmpty!==false,maxLength};
   }
   if(type==='removeItem')out.itemFrom=['first','last','selected'].includes(a.itemFrom)?a.itemFrom:'self';
   if(type==='appendItem'&&typeof a.sourceNodeId==='string')out.sourceNodeId=a.sourceNodeId.slice(0,80);
   n.action=out;
  }
 }
 doc.pages.forEach(p=>visit(p.root));if(!pages.has(doc.activePage))doc.activePage=doc.pages[0].id;
 // 运行期数据初值、功能清单与动作目标校验
 doc.appState=normalizeAppState(input.appState);
 if(input.features!==undefined){const features=sanitizeFeatures(input.features);if(features)doc.features=features;else delete doc.features;}else delete doc.features;
 const nodeMap=new Map();
 const collectNodes=node=>{if(!node||typeof node!=='object')return;nodeMap.set(node.id,node);(node.children||[]).forEach(collectNodes);};
 doc.pages.forEach(pg=>collectNodes(pg.root));
 const listKeys=new Set(Object.keys(doc.appState.lists));
 for(const node of nodeMap.values()){
  if(node.type==='Input'){
   if(!node.props.valueKey)throw new Error('输入框缺少数据绑定。');
   if(!(node.props.valueKey in doc.appState.values))doc.appState.values[node.props.valueKey]=String(node.props.initialValue||'');
  }
  if(node.type==='List'||node.type==='Wheel'){
   if(!node.props.dataKey)throw new Error(node.type==='List'?'列表缺少数据绑定。':'转盘缺少数据绑定。');
   if(!listKeys.has(node.props.dataKey))throw new Error(node.type==='List'?'列表数据未初始化。':'转盘数据未初始化。');
  }
  const a=node.action;if(!a)continue;
  if(a.type==='navigate'&&!pages.has(a.target))throw new Error('交互动作无效。');
  if(a.type==='spinWheel'){
   const target=nodeMap.get(a.target);
   if(!target||target.type!=='Wheel')throw new Error('转盘动作目标无效。');
  }
  if(['addItemDialog','appendItem','removeItem'].includes(a.type)&&!listKeys.has(a.target))throw new Error('列表数据目标不存在。');
  if(a.type==='appendItem'&&a.sourceNodeId){const src=nodeMap.get(a.sourceNodeId);if(!src||src.type!=='Input')throw new Error('输入框数据来源无效。');}
  if(a.type==='clearInput'){const target=nodeMap.get(a.target);if(!target||target.type!=='Input')throw new Error('清空输入框目标无效。');}
  if(a.type==='saveData'&&a.target&&!pages.has(a.target))throw new Error('保存后的跳转页面不存在。');
 }
 // 启动页和主页面标记都是可选的：不自动把第一页当成启动页，由用户明确设置。
 if(doc.entryPage!==undefined&&(typeof doc.entryPage!=='string'||!pages.has(doc.entryPage)))delete doc.entryPage;
 if(doc.homePage!==undefined&&(typeof doc.homePage!=='string'||!pages.has(doc.homePage)))delete doc.homePage;
 if(typeof doc.prd==='string')doc.prd=doc.prd.slice(0,24000);else delete doc.prd;
 if(doc.prdItems!==undefined){
  doc.prd=validatePrd(doc.prd);
  doc.prdItems=validatePrdItems(doc.prdItems,true);
 }
 doc.name=String(doc.name||'我的安卓 App').slice(0,60);doc.brief=String(doc.brief||'').slice(0,12000);doc.tokens={background:hex.test(doc.tokens?.background)?doc.tokens.background:'#F5F4F8'};
 return doc;
}

export function figmaActionConflicts(previous, layers) {
 const compatible=new Map(layers.map(layer=>[layer.id,layer.type]));
 const conflicts=[];
 function visit(node){
  if(node.action){
   const prefix=previous.id+'-';
   const sourceId=node.id.startsWith(prefix)?node.id.slice(prefix.length):node.id;
   if((compatible.get(node.id)||compatible.get(sourceId))!==node.type)conflicts.push(node.name||node.id);
  }
  for(const child of node.children||[])visit(child);
 }
 if(previous)visit(previous.root);
 return conflicts;
}

export function mergeNativePage(current, target, generated, cuts = new Map()) {
 const previous=current.pages.find(page=>page.id===target.id);
 if(!previous&&current.pages.length>=60)throw new Error('同一个安卓工程最多支持 60 个页面。');
 if(!generated?.root||generated.root.type!=='Column'||!generated.root.children?.length){
  throw new Error('还原结果缺少可编辑的页面内容，原工程已保留。');
 }
 const page=structuredClone(generated);
 const existingNodes=new Map();
 function collect(node){existingNodes.set(node.id,node);node.children.forEach(collect);}
 if(previous&&(!target.replaceDesign||target.preserveActions))collect(previous.root);
 if(previous&&target.preserveActions){
  const layers=[];
  function walk(node){layers.push(node);node.children.forEach(walk);}
  walk(page.root);
  const conflicts=figmaActionConflicts(previous,layers);
  if(conflicts.length)throw new Error('新版会移除已绑定动作，请先确认并解除这些绑定：'+conflicts.join('、'));
 }
 const prefix=target.id+'-';
 function scope(node){
  if(!ID.test(node?.id))throw new Error('还原结果包含无效的图层编号。');
  if(!existingNodes.has(node.id)&&!node.id.startsWith(prefix))node.id=prefix+node.id;
  const before=existingNodes.get(node.id);
  const prepared=typeof node.cutId==='string'?cuts.get(node.cutId):undefined;
  delete node.cutId;
  delete node.cut;
  if(node.type==='Image'){
   node.props={...node.props};
   delete node.props.src;
   if(before?.type==='Image'&&before.props.src){
    node.props.src=before.props.src;
    if(before.cut)node.cut=before.cut;
   }else if(prepared){
    const {src,...reference}=prepared;
    node.props.src=src;
    node.cut=reference;
   }
  }
  if(before?.action&&before.type===node.type&&(target.preserveActions||before.action.type==='navigate')&&!node.action){
   node.action=structuredClone(before.action);
  }
  if(Array.isArray(node.children))node.children.forEach(scope);
 }
 scope(page.root);
 const next={id:target.id,name:target.name||previous?.name||'新页面',root:page.root};
 const version=target.version||previous?.designVersion;
 if(version)next.designVersion=version;
 const pages=previous?current.pages.map(entry=>entry.id===target.id?next:entry):[...current.pages,next];
 return validateDocument({...current,pages,activePage:target.id});
}

// 交互审计：统计所有 Button，找出没有动作、或跳转目标不存在的那些。
// 只读，不改文档。生成后立刻跑一次，就能知道模型有没有把按钮连上。
export function auditInteractions(document) {
  const pages = Array.isArray(document?.pages) ? document.pages : [];
  const pageIds = new Set(pages.map(page => page.id));
  const missing = [];
  let total = 0;

  const walk = (node, page) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'Button') {
      total += 1;
      const action = node.action;
      const usable = action && ['navigate', 'toast', 'count'].includes(action.type)
        && (action.type !== 'navigate' || pageIds.has(action.target));
      if (!usable) {
        missing.push({
          pageId: page.id,
          pageName: page.name || page.id,
          nodeId: node.id,
          text: String(node.text || '').slice(0, 40),
          reason: !action ? 'no-action' : action.type === 'navigate' ? 'bad-target' : 'bad-type',
        });
      }
    }
    if (Array.isArray(node.children)) node.children.forEach(child => walk(child, page));
  };

  for (const page of pages) walk(page.root, page);
  return { total, linked: total - missing.length, missing };
}

// 自动补全：只处理完全没有 action 的 Button，不碰已有动作。
// 优先级：返回类按钮回入口页 → 文案里出现某个页面名就跳那页 → 其余用 toast。
// 目的是「点得动且尽量跳对」，不确定的一律退化成 toast，不瞎猜。
export function autofillInteractions(document, options = {}) {
  const pages = Array.isArray(document?.pages) ? document.pages : [];
  const entry = pages.some(page => page.id === document?.entryPage)
    ? document.entryPage
    : pages[0]?.id;
  const backPattern = options.backPattern || /(返回|退出|关闭|取消|back|close)/i;
  let filled = 0;

  for (const page of pages) {
    const walk = node => {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'Button' && !node.action) {
        const text = String(node.text || '').trim();
        // 页面名至少两个字才算有效线索，避免「页」「面」这类单字误伤。
        const named = pages.find(other => other.id !== page.id
          && String(other.name || '').trim().length >= 2
          && text.includes(String(other.name).trim()));
        if (entry && entry !== page.id && backPattern.test(text)) {
          node.action = { type: 'navigate', target: entry, message: '已返回' };
        } else if (named) {
          node.action = { type: 'navigate', target: named.id, message: '已打开' + named.name };
        } else {
          node.action = { type: 'toast', message: (text ? text + '：' : '') + '已点击' };
        }
        filled += 1;
      }
      if (Array.isArray(node.children)) node.children.forEach(walk);
    };
    walk(page.root);
  }

  return { filled, ...auditInteractions(document) };
}

export function starterDocument(name='我的安卓 App',brief='') {
 const node=(id,type,name,text,props={},children=[])=>({id,type,name,text,props,children});
 return validateDocument({name,brief,activePage:'home',tokens:{background:'#F5F4F8'},pages:[{id:'home',name:'首页',root:node('root','Column','页面容器','',{paddingX:20,paddingY:22,gap:20},[
  node('eyebrow','Text','顶部标签','为灵感留一个位置',{fontSize:13,color:'#817793'}),
  node('title','Text','页面标题',name,{fontSize:28,fontWeight:700,color:'#282033'}),
  node('intro','Text','页面说明',brief||'点击预览中的任意元素，在右侧调整样式。',{fontSize:15,color:'#746B80'}),
  node('hero','Card','主内容卡片','',{background:'#E6DDF6',radius:24,paddingX:24,paddingY:28,gap:16},[
   node('hero-title','Text','卡片标题','把想法变成真实页面',{fontSize:22,fontWeight:700,color:'#46325F'}),
   node('hero-body','Text','卡片描述','原生安卓渲染 · 参数即时同步',{fontSize:14,color:'#6B587F'}),
   node('hero-image','Image','图片区域','在这里放入你的图片',{height:150,radius:16,background:'#D6C5EF',color:'#695083'})]),
  {...node('primary','Button','主按钮','开始体验 · {count}',{background:'#6946D8',color:'#FFFFFF',fontSize:16,fontWeight:600,radius:16,height:54}),action:{type:'count'}},
  node('tip','Text','底部提示','切换「体验」后可以测试按钮。',{fontSize:12,color:'#8C8497'})])}]});
}

export function createNativeWorkbench({base,port,session,ai}) {
 const assets=createDocumentAssets(join(base,'.workspace','native-assets'),session);
 const root=join(base,'.workspace','android'), sdk=join(homedir(),'Library/Android/sdk');
 const java=join(homedir(),'Library/Java/JavaVirtualMachines/microsoft-21.jdk/Contents/Home');
 const gradle=join(homedir(),'Library/Android/gradle/gradle-8.11.1/bin/gradle');
 const env={...process.env,JAVA_HOME:java,ANDROID_HOME:sdk,ANDROID_SDK_ROOT:sdk,PATH:java+'/bin:'+process.env.PATH};
 const projects=new Map(), children=new Set(); let closing=false, operation=null, currentProject=null, frame=null, frameAt=0, framePromise=null, emulatorTask=null;
 const planControls=new Map();
 const serial='emulator-5580', avd='Vibe_Designer_API35';
 const json=(res,status,data)=>{if(res.assetReferences)data=assets.view(data);res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
 async function body(req){let chunks=[],size=0;for await(const chunk of req){size+=chunk.length;if(size>512*1024*1024)throw new Error('请求过大');chunks.push(chunk);}return assets.hydrate(JSON.parse(Buffer.concat(chunks).toString()||'{}'));}
 function dir(id){if(!UUID.test(id))throw new Error('项目编号无效');return join(root,id);}
 // 多画板预览运行时状态（不落盘）：只服务「当前画板」的实时画面，串行队列避免截图重叠。
 // 全览里的其他画板缩略图由工作台用页面数据本地轻量绘制，不再切模拟器逐页补图。
 const newPreview=()=>({live:null,lastReport:null,chain:Promise.resolve()});
 async function load(id){
  if(projects.has(id))return projects.get(id);
  let raw;
  try{raw=await readFile(join(dir(id),'project.json'),'utf8');}
  catch(error){
   if(error.code==='ENOENT')throw Object.assign(new Error('还没有创建这个安卓项目。'),{code:'PROJECT_NOT_FOUND'});
   throw error;
  }
  if(projects.has(id))return projects.get(id);
  const data=JSON.parse(raw);
  data.document=validateDocument(assets.hydrate(data.document));
  data.history=(data.history||[]).map(item=>({...item,document:assets.hydrate(item.document)}));
  data.runtime=null;data.bounds=null;data.preview=newPreview();
  if(data.planRun?.status==='running'){
   const run=data.planRun;
   run.status='stopped';run.activeTaskId=null;run.stopRequested=false;run.pauseRequested=false;
   run.updatedAt=Date.now();run.finishedAt=run.updatedAt;
   for(const task of run.tasks||[])if(task.status==='running'){
    task.status='pending';task.message='上次运行中断，可从已保存的检查点继续。';
   }
  }
  projects.set(id,data);
  return data;
 }
 async function createProjectFile(p){
  await mkdir(dir(p.id),{recursive:true});
  const file=join(dir(p.id),'project.json'),tmp=file+'.'+randomUUID()+'.tmp';
  try{
   const {bounds,runtime,preview,...stored}=p;
   await writeFile(tmp,JSON.stringify(await assets.pack(stored)),{flag:'wx'});
   await link(tmp,file);
   projects.set(p.id,p);
  }finally{await rm(tmp,{force:true}).catch(()=>{});}
 }
 const HISTORY_MAX=30,HISTORY_BYTES=64*1024*1024,SNAPSHOT_SKIP_BYTES=24*1024*1024;
 function approximateDocumentBytes(doc){
  let total=0;
  const walk=n=>{if(!n||typeof n!=='object')return;if(typeof n.props?.src==='string')total+=n.props.src.length;total+=160;(n.children||[]).forEach(walk);};
  (doc?.pages||[]).forEach(p=>walk(p.root));return total;
 }
 function pushHistory(p,label,document){
  // 批量导入大量高清画板时文档本身很大：超过 24MB 的文档不再保留整份历史快照，避免项目文件成倍膨胀；
  // 其余快照按总数 30 条且合计约 64MB 为上限，超出时丢弃最旧的。
  const bytes=approximateDocumentBytes(document);
  if(bytes<=SNAPSHOT_SKIP_BYTES){
   p.history=[{id:randomUUID(),label,time:Date.now(),document:structuredClone(document)},...(p.history||[])];
  }
  const kept=[];
  let total_=0;
  for(const item of p.history||[]){
   if(kept.length>=HISTORY_MAX)break;
   const size=item.document?approximateDocumentBytes(item.document):0;
   if(kept.length&&total_+size>HISTORY_BYTES)break;
   kept.push(item);total_+=size;
  }
  p.history=kept;
 }
 const projectWrites=new WeakMap();
 async function persist(p){
  const write=(projectWrites.get(p)||Promise.resolve()).catch(()=>{}).then(async()=>{
   await mkdir(dir(p.id),{recursive:true});
   const tmp=join(dir(p.id),'project.json.tmp');
   await writeFile(tmp,JSON.stringify(await assets.pack({...p,bounds:undefined,runtime:undefined,preview:undefined})));
   await rename(tmp,join(dir(p.id),'project.json'));
  });
  projectWrites.set(p,write);
  return write;
 }
 // 手动整理保留页面和需求关联。预览、导出和生成不自动整理工程。
 async function ensureClean(p,label){
  const result=cleanDocument(p.document,{preservePages:true});
  if(!result.changed)return result;
  const before={document:p.document,revision:p.revision,history:p.history,cleanReport:p.cleanReport};
  try{
   pushHistory(p,label,p.document);
   p.document=validateDocument(result.document);
   p.revision++;
   p.preview.lastReport=null;
   p.cleanReport={at:Date.now(),revision:p.revision,label,summary:describeCleanReport(result.report),report:result.report};
   await persist(p);
  }catch(error){Object.assign(p,before);throw error;}
  return result;
 }
 const publicProject=p=>({id:p.id,document:p.document,revision:p.revision,history:(p.history||[]).map(h=>({id:h.id,label:h.label,time:h.time})),runtime:p.runtime,bounds:p.bounds,artifact:p.artifact,acceptanceSkipped:p.acceptanceSkip||null,cleaned:p.cleanReport||null,currentProject,planRun:p.planRun||null,planSummary:p.planRun?planSummary(p.planRun):null});
 function command(exe,args,{cwd,timeout=180000,onOutput}={}){return new Promise((resolve,reject)=>{
  if(closing){reject(new Error('工作台正在关闭'));return;}
  const child=spawn(exe,args,{cwd,env,stdio:['ignore','pipe','pipe']});children.add(child);let buffers=[],length=0,tail='';
  const timer=setTimeout(()=>{child.kill('SIGTERM');setTimeout(()=>child.kill('SIGKILL'),1500).unref();},timeout);
  child.on('error',error=>{children.delete(child);clearTimeout(timer);reject(error);});
  child.stdout.on('data',b=>{length+=b.length;if(length<24*1024*1024)buffers.push(b);onOutput?.(b.toString());});
  child.stderr.on('data',b=>{tail=(tail+b.toString()).slice(-5000);onOutput?.(b.toString());});
  child.on('close',code=>{children.delete(child);clearTimeout(timer);const output=Buffer.concat(buffers);if(code===0)resolve(output);else reject(new Error((tail||output.toString().slice(-3000)||'命令执行失败')+' [exit '+code+']'));});
 });}
 const adb=(args,opts)=>command(join(sdk,'platform-tools/adb'),['-s',serial,...args],opts);
 async function boot(p){
  await access(join(sdk,'emulator/emulator')).catch(()=>{throw new Error('还没有安装安卓模拟器。');});
  await command(join(sdk,'platform-tools/adb'),['start-server']);
  const avds=(await command(join(sdk,'emulator/emulator'),['-list-avds'])).toString();
  if(!avds.split(/\r?\n/).includes(avd)){
   await command(join(sdk,'cmdline-tools/latest/bin/avdmanager'),['create','avd','-n',avd,'-k','system-images;android-35;google_apis;arm64-v8a','-d','pixel_6','--force']);
   const config=join(homedir(),'.android/avd',avd+'.avd/config.ini');
   let text=await readFile(config,'utf8');text=text.replace(/^hw.ramSize=.*$/m,'hw.ramSize=2048');
   text+='\nhw.lcd.width=1080\nhw.lcd.height=2340\nhw.lcd.density=440\nshowDeviceFrame=no\n';await writeFile(config,text);
  }
  let live=false;try{live=(await adb(['get-state'],{timeout:3000})).toString().trim()==='device';}catch{}
  if(!live){
   if(!emulatorTask||emulatorTask.exitCode!==null){emulatorTask=spawn(join(sdk,'emulator/emulator'),['-avd',avd,'-port','5580','-no-window','-no-audio','-no-boot-anim','-no-snapshot','-gpu','swiftshader','-memory','2048','-cores','2'],{env,stdio:'ignore'});emulatorTask.on('error',()=>{});}
  }
  for(let attempt=0;attempt<100;attempt++){
   if(closing)throw new Error('工作台正在关闭');
   try{if((await adb(['shell','getprop','sys.boot_completed'],{timeout:3000})).toString().trim()==='1'){
    await adb(['shell','settings','put','system','screen_off_timeout','2147483647']);await adb(['shell','input','keyevent','82']);return;
   }}catch{}
   if(emulatorTask&&emulatorTask.exitCode!==null)throw new Error('模拟器启动失败，请检查可用内存。');
   await sleep(1200);
  }throw new Error('模拟器启动超时，请重试。');
 }
 // 预览文档瘦身：只给当前页保留图片数据，其他页去掉 src。几十页 Figma 素材如果整包塞给 App，
 // 38MB 的 document.json 在读取/解析时会直接 OOM；切页时桥接接口再按目标页下发对应图片。
 function compactDocument(document,activePageId){
  const strip=node=>{
   if(!node)return node;
   const props=node.props;
   if(props&&typeof props.src==='string'&&props.src){
    const nextProps={...props};delete nextProps.src;
    return {...node,props:nextProps,children:(node.children||[]).map(strip)};
   }
   return node.children?.length?{...node,children:node.children.map(strip)}:node;
  };
  return {...document,activePage:activePageId,pages:document.pages.map(pg=>pg.id===activePageId?pg:{...pg,root:strip(pg.root)})};
 }
 async function scaffold(p,preview,snapshot){
  const project=join(dir(p.id),'project');await mkdir(project,{recursive:true});
  await cp(join(base,'native-template'),project,{recursive:true});
  await rm(join(project,'MainActivity.kt'),{force:true});
  await writeFile(join(project,'settings.gradle.kts'),(await readFile(join(base,'native-template/settings.gradle.kts'),'utf8')).replace('rootProject.name = "AndroidCheck"','rootProject.name = "VibeNative"'));
  const app=join(project,'app'), assets=join(app,'src/main/assets');await mkdir(assets,{recursive:true});
  const kotlinDir=join(app,'src/main/java/com/vibe/nativeapp');
  await mkdir(kotlinDir,{recursive:true});
  for(const file of (await readdir(join(base,'native-template'))).filter(name=>name.endsWith('.kt'))){
   await writeFile(join(kotlinDir,file),await readFile(join(base,'native-template',file)));
  }
  await writeFile(join(project,'local.properties'),'sdk.dir='+sdk+'\n');
  await mkdir(join(project,'.gradle'),{recursive:true});await writeFile(join(project,'.gradle/config.properties'),'java.home='+java+'\n');
  const pkg='com.vibe.p'+p.id.replaceAll('-','');
  let build=await readFile(join(base,'native-template/app/build.gradle.kts'),'utf8');
  build=build.replace('com.example.androidcheck','com.vibe.nativeapp').replace('applicationId = "com.example.androidcheck"','applicationId = "'+pkg+'"');
  // Namespace and application ID are independent; exported projects keep a stable ID.
  build=build.replace(/applicationId = "[^"]+"/,'applicationId = "'+pkg+(preview?'.preview':'')+'"');
  await writeFile(join(app,'build.gradle.kts'),build);
  const label=snapshot.name.replace(/[<>&"']/g,'').slice(0,50)||'我的 App';
  await writeFile(join(app,'src/main/AndroidManifest.xml'),'<manifest xmlns:android="http://schemas.android.com/apk/res/android"><uses-permission android:name="android.permission.INTERNET"/><application android:label="'+label+'" android:usesCleartextTraffic="'+preview+'" android:theme="@android:style/Theme.Material.Light.NoActionBar"><activity android:name="com.vibe.nativeapp.MainActivity" android:exported="true"><intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter></activity></application></manifest>');
  const {reference:unusedReference,prd,prdItems,...runtimeDocument}=snapshot;
  if(!preview)runtimeDocument.activePage=snapshot.entryPage||snapshot.pages[0].id;
  if(preview){
   await writeFile(join(assets,'document.json'),JSON.stringify(compactDocument(runtimeDocument,runtimeDocument.activePage)));
  }else{
   // 导出包离线运行：把内嵌 base64 图片拆成 assets/cuts 下的独立文件，document.json 只保留 asset: 引用。
   // 整份文档图片可达 130MB+，一次性读成字符串在手机上会 OOM。
   const cutDir=join(assets,'cuts');await mkdir(cutDir,{recursive:true});
   const written=new Map();
   const externalize=node=>{
    if(!node)return;
    const props=node.props;
    if(props&&typeof props.src==='string'&&props.src.startsWith('data:image/')){
     const m=props.src.match(/^data:image\/([a-zA-Z0-9.+-]+);base64,([\s\S]*)$/);
     if(m){
      const data=Buffer.from(m[2],'base64');
      const ext=m[1].toLowerCase()==='jpeg'?'jpg':m[1].toLowerCase();
      const file=createHash('sha256').update(data).digest('hex').slice(0,20)+'.'+ext;
      props.src='asset:cuts/'+file;
      if(!written.has(file))written.set(file,data);
     }
    }
    for(const child of node.children||[])externalize(child);
   };
   for(const pg of runtimeDocument.pages||[])externalize(pg.root);
   for(const [file,data] of written)await writeFile(join(cutDir,file),data);
   await writeFile(join(assets,'document.json'),JSON.stringify(runtimeDocument));
  }
  await writeFile(join(assets,'bridge.json'),JSON.stringify(preview?{url:'http://10.0.2.2:'+port+'/native-bridge/'+p.id+'?token='+p.bridgeToken}:{}));
  if(!preview){
   const handoffDir=join(project,'vibe-handoff');
   await rm(handoffDir,{recursive:true,force:true});
   const entries=[];
   const images=new Map();
   function collectMaterials(node,page){
    if(node.cut){
     const file=node.cut.id+'.png';
     entries.push({pageId:page.id,page:page.name,nodeId:node.id,element:node.name,file,...node.cut});
     images.set(file,node.props.src);
    }
    node.children.forEach(child=>collectMaterials(child,page));
   }
   snapshot.pages.forEach(page=>collectMaterials(page.root,page));
   if(entries.length){
    await mkdir(handoffDir,{recursive:true});
    for(const [file,src] of images)await writeFile(join(handoffDir,file),Buffer.from(src.split(',')[1],'base64'));
    await writeFile(join(handoffDir,'materials.json'),JSON.stringify(entries,null,2));
   }
  }
  await writeFile(join(project,'PRD.md'),snapshot.prd ? snapshot.prd+'\n' : '# '+snapshot.name+'\n\n'+snapshot.brief+'\n\n## 页面\n'+snapshot.pages.map(pg=>'- '+pg.name).join('\n')+'\n\n页面使用原生 Kotlin + Jetpack Compose。外观和基础点击交互由 app/src/main/assets/document.json 定义，未接入登录、云端或业务数据库。\n');
  const checklist=join(project,'PRD-items.json');
  if(snapshot.prdItems)await writeFile(checklist,JSON.stringify(snapshot.prdItems,null,2)+'\n');
  else await rm(checklist,{force:true});
  await writeFile(join(project,'.gitignore'),'local.properties\n.gradle/\n**/build/\n.idea/\n');
  return {project,pkg:pkg+(preview?'.preview':'')};
 }
 async function build(p,preview,meta){
  if(operation)throw new Error('另一个项目正在编译或启动，请稍后。');
  if(!preview&&meta?.prdKey!==prdAcceptance(p.document)?.key)throw new Error('交付内容已变更，请重新查看 PRD 验收后再导出。');
  operation=p.id; const revision=p.revision,snapshot=structuredClone(p.document);
  p.runtime={status:'building',message:'正在编译原生安卓项目…',log:'',startedAt:Date.now()};
  (async()=>{try{
   const {project,pkg}=await scaffold(p,preview,snapshot);
   await command(gradle,['--console=plain','assembleDebug'],{cwd:project,timeout:600000,onOutput:line=>{p.runtime.log=(p.runtime.log+line).slice(-12000);const task=line.match(/> Task ([^\n]+)/);if(task)p.runtime.message='正在编译 '+task[1];}});
   const apk=join(dir(p.id),preview?'preview.apk':'app.apk'),tmp=apk+'.tmp';
   try{
    await cp(join(project,'app/build/outputs/apk/debug/app-debug.apk'),tmp);
    await rename(tmp,apk);
   }finally{await rm(tmp,{force:true}).catch(()=>{});}
   if(preview){p.preview.live=null;p.preview.lastReport=null;p.runtime.message='正在启动安卓模拟器…';await boot(p);p.runtime.message='正在安装预览应用…';await adb(['install','-r',apk],{timeout:90000});await adb(['shell','am','start','-n',pkg+'/com.vibe.nativeapp.MainActivity']);currentProject=p.id;frame=null;p.bounds=null;p.runtime.status='ready';p.runtime.message='原生安卓预览已连接，等待参数同步。';}
   else {p.artifact={revision,time:Date.now(),name:snapshot.name+(meta?.deliveryMode==='verified'?'-已验收':'-试装')+'-r'+revision+'-Debug.apk',deliveryMode:meta?.deliveryMode||'trial',bytes:(await stat(apk)).size};if(meta?.skippedAcceptance){const skip=meta.skippedAcceptance;p.acceptanceSkip={at:Date.now(),revision:skip.revision||revision,failed:skip.failed||[]};}p.runtime.status='exported';p.runtime.message='APK 已生成，包含第 '+revision+' 次修改；可离线运行。';await persist(p);}
  }catch(error){p.runtime.status='failed';p.runtime.message=error.message;p.runtime.log=(p.runtime.log+'\n'+error.message).slice(-12000);}finally{operation=null;}})();
 }
 async function screenshot(){
  if(frame&&Date.now()-frameAt<250)return frame;
  if(!framePromise)framePromise=adb(['exec-out','screencap','-p'],{timeout:6000}).then(b=>{if(b[0]!==137)throw new Error('未收到有效安卓画面');frame=b;frameAt=Date.now();return b;}).finally(()=>{framePromise=null;});
  return framePromise;
 }
 async function bridge(req,res,url){
  const match=url.pathname.match(/^\/native-bridge\/([a-f0-9-]{36})$/);if(!match)return false;
  try{const p=await load(match[1]);const given=Buffer.from(url.searchParams.get('token')||''),expected=Buffer.from(p.bridgeToken);
   if(given.length!==expected.length||!timingSafeEqual(given,expected)){json(res,403,{error:'预览令牌失效'});return true;}
   if(req.method==='GET'){const {reference:unusedReference,...runtimeDocument}=p.document;
    const revision=p.revision;
    const unchangedRevision=Number(url.searchParams.get('revision'))===revision;
    const requested=url.searchParams.get('page');
    const forceSelection=p.preview.selection&&url.searchParams.get('selection')!==p.preview.selection.nonce;
    const active=forceSelection?p.preview.selection.page:unchangedRevision&&p.document.pages.some(page=>page.id===requested)?requested:p.document.activePage;
    if(!forceSelection&&unchangedRevision&&url.searchParams.get('assetsPage')===active)json(res,200,{revision,unchanged:true});
    else json(res,200,{document:compactDocument(runtimeDocument,active),revision,selection:p.preview.selection?.nonce||''});
   }
   else if(req.method==='POST'&&url.searchParams.has('report')){
    const report=await body(req);
    const revision=Number(report.revision),page=String(report.page);
    const renderedRevision=Number(report.renderedRevision),renderedPage=String(report.renderedPage||'');
    p.bounds={revision,page,canGoBack:report.canGoBack===true,nodes:Array.isArray(report.nodes)?report.nodes.slice(0,400):[],receivedAt:Date.now()};
    p.preview.lastReport={revision,page,renderedRevision,renderedPage,at:Date.now()};
    json(res,200,{ok:true});
   }else json(res,405,{error:'不支持此操作'});
  }catch{json(res,404,{error:'预览项目不可用'});}return true;
 }
 // 预览任务排队：截图切页和实时画面都按顺序执行，避免实时截图插进切页过程中拍到别的页面。
 function enqueuePreview(p,task){
  const run=p.preview.chain.catch(()=>{}).then(task);
  p.preview.chain=run;
  return run;
 }
 async function waitPreviewReport(p,predicate,timeout){
  const start=Date.now();
  while(Date.now()-start<timeout){
   if(p.preview.lastReport&&predicate(p.preview.lastReport))return p.preview.lastReport;
   await sleep(60);
  }
  return null;
 }
 // 实时截图必须用全新一帧：先等在途截图结束并丢弃 250ms 缓存，避免把上一页的旧画面当成当前页。
 async function freshScreenshot(){
  if(framePromise){try{await framePromise;}catch{}}
  frame=null;frameAt=0;
  return screenshot();
 }
 
const pkgOf=p=>'com.vibe.p'+p.id.replaceAll('-','');
const previewPkgOf=p=>pkgOf(p)+'.preview';

// ---- 「AI 补齐功能」验收：在模拟器上真实点按整条流程（输入→新增→转盘→出结果→删除） ----
async function waitBoundsFor(p,{page,pred,timeout=15000,since=0}={}){
 const start=Date.now();
 while(Date.now()-start<timeout){
  const b=p.bounds;
  if(b&&Array.isArray(b.nodes)&&(!page||b.page===page)&&(b.receivedAt||0)>=since){
   const map=new Map(b.nodes.filter(n=>n&&n.id).map(n=>[n.id,n]));
   if(!pred||pred(map))return map;
  }
  await sleep(100);
 }
 return null;
}
async function ensureAdbIme(){
 let imes='';
 try{imes=(await adb(['shell','ime','list','-s'])).toString();}catch{}
 if(!imes.includes('com.android.adbkeyboard/.AdbIME')){
  const apk=join(base,'tools','ADBKeyboard.apk');
  await access(apk).catch(()=>{throw new Error('缺少验收用的中文输入工具 tools/ADBKeyboard.apk。');});
  await adb(['install','-r',apk],{timeout:60000});
  try{await adb(['shell','ime','enable','com.android.adbkeyboard/.AdbIME']);}catch{}
 }
 const prev=(await adb(['shell','settings','get','secure','default_input_method'])).toString().trim();
 await adb(['shell','ime','enable','com.android.adbkeyboard/.AdbIME']);
 await adb(['shell','ime','set','com.android.adbkeyboard/.AdbIME']);
 await sleep(350);
 return prev;
}
async function restoreAdbIme(prev){
 const target=prev&&prev!=='null'?prev:'com.google.android.inputmethod.latin/com.android.inputmethod.latin.LatinIME';
 try{await adb(['shell','ime','set',target]);}catch{}
}
async function readFeatureEvents(){
 let out='';
 try{out=(await adb(['logcat','-d','-v','raw','-s','VibeFeature:D'],{timeout:8000})).toString();}catch{return [];}
 const events=[];
 for(const line of out.split(/\r?\n/)){
  const at=line.indexOf('EVENT ');
  if(at<0)continue;
  try{const obj=JSON.parse(line.slice(at+6).trim());if(obj&&typeof obj.event==='string')events.push(obj);}catch{}
 }
 return events;
}
async function waitFeatureEvents(pred,timeout=5000){
 const start=Date.now();
 let events=await readFeatureEvents();
 while(Date.now()-start<timeout){
  if(pred(events))return events;
  await sleep(160);
  events=await readFeatureEvents();
 }
 return events;
}
function acceptanceOpenNode(doc,step){
 if(step.openNodeId)return step.openNodeId;
 const page=doc.pages.find(pg=>pg.id===step.pageId);
 if(!page)return null;
 let found=null;
 const walk=n=>{if(found)return;if(n.action?.type==='addItemDialog'){found=n.id;return;}(n.children||[]).forEach(walk);};
 walk(page.root);
 return found;
}
async function runAcceptance(p,mode){
 const doc=p.document;
 const features=doc.features;
 if(!features?.plan)throw new Error('请先应用功能清单，再运行验收。');
 const steps=Array.isArray(features.plan.acceptance?.steps)?features.plan.acceptance.steps:[];
 if(!steps.length)throw new Error('功能清单里没有验收步骤。');
 if(mode==='apk'){
  if(!p.artifact||p.artifact.revision!==p.revision)throw new Error('请先导出包含最新修改的 APK，再跑 APK 验收。');
  const preview=features.acceptance?.preview;
  if(!preview?.passed)throw new Error('请先通过模拟器完整流程验收，再用新导出的 APK 复验。');
  if(!Array.isArray(preview.trace)||!preview.trace.length)throw new Error('缺少模拟器验收轨迹，请重新跑一次模拟器验收。');
 }
 if(operation)throw new Error('另一个项目正在编译或启动，请稍后。');
 const entryPage=doc.entryPage||doc.pages[0].id;
 if(mode==='preview'){
  if(currentProject!==p.id||p.runtime?.status!=='ready'){
   await build(p,true);
   const started=Date.now();
   while(Date.now()-started<12*60*1000){
    if(p.runtime?.status==='ready')break;
    if(p.runtime?.status==='failed')throw new Error(p.runtime.message||'预览构建失败。');
    await sleep(1000);
   }
   if(p.runtime?.status!=='ready')throw new Error('预览构建超时，请重试。');
  }
  if(p.document.activePage!==entryPage){
   const next=structuredClone(p.document);next.activePage=entryPage;
   p.document=validateDocument(next);p.revision++;p.preview.lastReport=null;await persist(p);
  }
  const report=await waitPreviewReport(p,r=>r.revision===p.revision&&r.renderedRevision===p.revision&&r.renderedPage===r.page&&r.page===entryPage,60000);
  if(!report)throw new Error('预览 App 没有切换到启动页，请重试。');
 }
 const pkg=mode==='preview'?previewPkgOf(p):pkgOf(p);
 if(mode==='apk'){
  await adb(['install','-r',join(dir(p.id),'app.apk')],{timeout:90000});
 }
 const prevIme=await ensureAdbIme();
 const stepTrace=[];
 const results=[];
 const traceSource=mode==='apk'?features.acceptance.preview.trace:null;
 try{
  await adb(['shell','pm','clear',pkg]);
  await adb(['logcat','-c']);
  // 清掉上一轮验收留下的画面回报和控件边界，避免新 App 还没渲染完就点到旧坐标。
  p.preview.lastReport=null;p.bounds=null;
  await adb(['shell','am','start','-n',pkg+'/com.vibe.nativeapp.MainActivity']);
  await sleep(mode==='preview'?3000:3000);
  if(mode==='preview'){
   const report=await waitPreviewReport(p,r=>r.revision===p.revision&&r.renderedRevision===p.revision&&r.renderedPage===r.page&&r.page===entryPage,60000);
   if(!report)throw new Error('预览 App 启动后没有回报画面。');
   await sleep(500);
  }
  const bootEvents=await waitFeatureEvents(ev=>ev.some(e=>e.event==='INIT'),15000);
  const initEvent=bootEvents.find(e=>e.event==='INIT');
  if(!initEvent)throw new Error('App 启动后没有运行期事件（VibeFeature INIT），请确认已安装最新构建。');
  let state=initEvent.state||normalizeAppState(doc.appState);
  for(const step of steps){
   const queue=mode==='apk'?traceSource.filter(t=>t.step===step.id):null;
   let qi=0;
   const runEntry=async e=>{
    if(e.a==='tap'){await adb(['shell','input','tap',String(e.x),String(e.y)]);await sleep(e.wait||500);}
    else if(e.a==='swipe'){await adb(['shell','input','swipe',String(e.x1),String(e.y1),String(e.x2),String(e.y2),'240']);await sleep(e.wait||500);}
    else if(e.a==='input'){await adb(['shell','am','broadcast','-a','ADB_INPUT_TEXT','--es','msg',e.text]);await sleep(e.wait||400);}
   };
   const nextEntry=async kind=>{
    while(queue&&qi<queue.length){
     const e=queue[qi++];
     if(e.a===kind)return e;
     await runEntry(e);
    }
    throw new Error('验收轨迹与步骤「'+step.label+'」不一致（需要 '+kind+'）。');
   };
   const tapAt=async(x,y,wait=550)=>{
    const X=Math.round(x),Y=Math.round(y);
    if(mode==='apk'){
     const e=await nextEntry('tap');
     await adb(['shell','input','tap',String(e.x),String(e.y)]);
     await sleep(Math.max(wait,e.wait||0));
     return {x:e.x,y:e.y};
    }
    await adb(['shell','input','tap',String(X),String(Y)]);
    stepTrace.push({step:step.id,a:'tap',x:X,y:Y,wait});
    await sleep(wait);
    return {x:X,y:Y};
   };
   const swipeAt=async(x1,y1,x2,y2,wait=500)=>{
    const coords=[x1,y1,x2,y2].map(v=>Math.round(v));
    if(mode==='apk'){
     const e=await nextEntry('swipe');
     await adb(['shell','input','swipe',String(e.x1),String(e.y1),String(e.x2),String(e.y2),'240']);
     await sleep(Math.max(wait,e.wait||0));
     return;
    }
    await adb(['shell','input','swipe',...coords.map(String),'240']);
    stepTrace.push({step:step.id,a:'swipe',x1:coords[0],y1:coords[1],x2:coords[2],y2:coords[3],wait});
    await sleep(wait);
   };
   const inputText=async text=>{
    if(mode==='apk'){
     const e=await nextEntry('input');
     await adb(['shell','am','broadcast','-a','ADB_INPUT_TEXT','--es','msg',e.text]);
     await sleep(e.wait||400);
     return;
    }
    await adb(['shell','am','broadcast','-a','ADB_INPUT_TEXT','--es','msg',text]);
    stepTrace.push({step:step.id,a:'input',text,wait:400});
    await sleep(400);
   };
   const tapBox=async(id,{wait=550,page=null,fresh=false}={})=>{
    if(mode==='apk'){
     const e=await nextEntry('tap');
     await adb(['shell','input','tap',String(e.x),String(e.y)]);
     await sleep(Math.max(wait,e.wait||0));
     return {x:e.x,y:e.y};
    }
    const map=await waitBoundsFor(p,{page:page||undefined,pred:m=>m.has(id),since:fresh?Date.now():0});
    if(!map)throw new Error('画面里找不到控件「'+id+'」。');
    const b=map.get(id);
    if(!(b.width>0&&b.height>0))throw new Error('控件「'+id+'」没有可点击区域。');
    return tapAt(b.x+b.width/2,b.y+b.height/2,wait);
   };
   const mark=(await readFeatureEvents()).length;
   try{
    if(step.type==='add-dialog-blank'){
     const openId=acceptanceOpenNode(doc,step);
     if(!openId)throw new Error('找不到新增按钮。');
     await tapBox(openId,{page:step.pageId,wait:650});
     if(mode==='preview'){
      const map=await waitBoundsFor(p,{pred:m=>m.has('__dialog_input')&&m.has('__dialog_confirm')});
      if(!map)throw new Error('点击新增后没有弹出输入弹窗。');
     }else await sleep(600);
     await tapBox('__dialog_confirm',{wait:650});
     const events=await waitFeatureEvents(ev=>ev.slice(mark).some(e=>e.event==='ADD_REJECT'),4000);
     const slice=events.slice(mark);
     if(slice.some(e=>e.event==='ADD_OK'))throw new Error('空白内容竟然被添加了。');
     if(!slice.some(e=>e.event==='ADD_REJECT'&&e.reason==='blank'))throw new Error('空白内容没有被拒绝。');
     const countAfter=(slice[slice.length-1]?.state?.lists?.options||[]).length;
     if(countAfter!==(state.lists?.options||[]).length)throw new Error('空白内容改变了选项数量。');
     await tapBox('__dialog_cancel',{wait:500});
     if(mode==='preview'){
      const closed=await waitBoundsFor(p,{pred:m=>!m.has('__dialog_confirm')},3000);
      if(!closed)throw new Error('取消后弹窗没有关闭。');
     }else await sleep(500);
     results.push({id:step.id,label:step.label,passed:true,detail:'空白保存被拒绝，选项数量保持 '+(state.lists?.options||[]).length});
    }else if(step.type==='add-dialog'){
     const text=String(step.text||'奶茶');
     const openId=acceptanceOpenNode(doc,step);
     if(!openId)throw new Error('找不到新增按钮。');
     await tapBox(openId,{page:step.pageId,wait:650});
     if(mode==='preview'){
      const map=await waitBoundsFor(p,{pred:m=>m.has('__dialog_input')&&m.has('__dialog_confirm')});
      if(!map)throw new Error('点击新增后没有弹出输入弹窗。');
     }else await sleep(600);
     await tapBox('__dialog_input',{wait:500});
     await inputText(text);
     await sleep(700);
     await tapBox('__dialog_confirm',{wait:800,fresh:true});
     const events=await waitFeatureEvents(ev=>ev.slice(mark).some(e=>e.event==='ADD_OK'&&e.text===text),5000);
     const added=events.slice(mark).find(e=>e.event==='ADD_OK'&&e.text===text);
     if(!added)throw new Error('保存后没有新增「'+text+'」。');
     const next=added.state||{};
     const items=next.lists?.options||[];
     if(!items.some(it=>it.text===text))throw new Error('列表数据里没有「'+text+'」。');
     const prevCount=(state.lists?.options||[]).length;
     if(items.length!==prevCount+1)throw new Error('新增后选项数量应为 '+(prevCount+1)+'，实际 '+items.length+'。');
     if(mode==='preview'){
      const closed=await waitBoundsFor(p,{pred:m=>!m.has('__dialog_confirm')},3000);
      if(!closed)throw new Error('保存后弹窗没有关闭。');
     }else await sleep(500);
     state=next;
     results.push({id:step.id,label:step.label,passed:true,detail:'新增「'+text+'」，选项数量 '+prevCount+'→'+items.length});
    }else if(step.type==='spin'){
     if(!step.nodeId)throw new Error('找不到开始按钮。');
     await tapBox(step.nodeId,{page:step.pageId,wait:500});
     const waitMs=Math.max(3000,Number(step.waitMs)||3600);
     const events=await waitFeatureEvents(ev=>ev.slice(mark).some(e=>e.event==='SPIN_RESULT'),waitMs+3000);
     const slice=events.slice(mark);
     const started=slice.find(e=>e.event==='SPIN_START');
     const resultEv=slice.find(e=>e.event==='SPIN_RESULT');
     if(!started)throw new Error('点击开始后转盘没有启动。');
     if(!resultEv)throw new Error('转盘旋转结束后没有产生结果。');
     const items=resultEv.state?.lists?.options||[];
     if(!resultEv.text||!items.some(it=>it.text===resultEv.text))throw new Error('转盘结果「'+(resultEv.text||'')+'」不在选项里。');
     if(resultEv.state?.result!==resultEv.text)throw new Error('页面结果没有更新为选中项。');
     state=resultEv.state;
     results.push({id:step.id,label:step.label,passed:true,detail:'转盘旋转后选出「'+resultEv.text+'」'});
    }else if(step.type==='delete-item'){
     const itemText=String(step.itemText||'奶茶');
     const listNodeId=step.listNodeId;
     const editPage=step.pageId;
     const entryNodeId=step.editEntryNodeId;
     const optionsBefore=state.lists?.options||[];
     const indexBefore=optionsBefore.findIndex(it=>it.text===itemText);
     if(indexBefore<0)throw new Error('当前选项里没有「'+itemText+'」。');
     if(entryNodeId)await tapBox(entryNodeId,{wait:900});
     if(mode==='preview'){
      const report=await waitPreviewReport(p,r=>r.page===editPage&&r.renderedPage===editPage&&r.revision===p.revision,6000);
      if(!report)throw new Error('没有进入选项编辑页。');
     }else await sleep(700);
     const itemId=listNodeId+'#item-'+indexBefore;
     const deleteId=listNodeId+'#delete-'+indexBefore;
     if(mode==='preview'){
      let map=await waitBoundsFor(p,{page:editPage,pred:m=>m.has(listNodeId)&&m.has(itemId)&&m.has(deleteId),since:Date.now()-2500});
      if(!map)throw new Error('编辑页列表里找不到「'+itemText+'」这一项。');
      let listBox=map.get(listNodeId),target=map.get(deleteId);
      for(let k=0;k<4;k++){
       const cy=target.y+target.height/2;
       if(cy>=listBox.y+8&&cy<=listBox.y+listBox.height-8)break;
       const x=listBox.x+listBox.width/2;
       await swipeAt(x,listBox.y+listBox.height-24,x,listBox.y+40,650);
       map=await waitBoundsFor(p,{page:editPage,pred:m=>m.has(deleteId)&&m.has(listNodeId),since:Date.now()-150});
       if(!map)throw new Error('滚动后找不到删除按钮。');
       listBox=map.get(listNodeId);target=map.get(deleteId);
      }
     }else await sleep(500);
     await tapBox(deleteId,{page:editPage,wait:800});
     const events=await waitFeatureEvents(ev=>ev.slice(mark).some(e=>e.event==='DELETE_OK'),5000);
     const deleted=events.slice(mark).find(e=>e.event==='DELETE_OK');
     if(!deleted)throw new Error('点垃圾桶后没有删除记录。');
     if(deleted.text!==itemText)throw new Error('删除的是「'+deleted.text+'」，不是「'+itemText+'」。');
     const after=deleted.state?.lists?.options||[];
     if(after.length!==optionsBefore.length-1)throw new Error('删除后数量应减少 1，实际 '+optionsBefore.length+'→'+after.length+'。');
     if(after.some(it=>it.text===itemText))throw new Error('「'+itemText+'」还在列表里。');
     const expected=optionsBefore.filter((_,i)=>i!==indexBefore).map(it=>it.text);
     const actual=after.map(it=>it.text);
     if(JSON.stringify(expected)!==JSON.stringify(actual))throw new Error('删除影响了其它选项。');
     state=deleted.state;
     results.push({id:step.id,label:step.label,passed:true,detail:'只删除「'+itemText+'」，数量 '+optionsBefore.length+'→'+after.length+'，其它选项不变'});
    }else{
     throw new Error('尚未实现该验收步骤 '+step.type);
    }
   }catch(error){
    results.push({id:step.id,label:step.label||step.type,passed:false,detail:error.message});
    return {passed:false,summary:'验收未通过：'+error.message,steps:results,trace:mode==='preview'?stepTrace:null,error:error.message};
   }
  }
  const finalOptions=state.lists?.options||[];
  const summary='已通过：'+steps.map(s=>s.label).join(' → ')+'（最终 '+finalOptions.length+' 个选项）';
  return {passed:true,summary,steps:results,trace:mode==='preview'?stepTrace:null};
 }finally{
  await restoreAdbIme(prevIme);
  if(mode==='apk'){
   try{await adb(['shell','am','start','-n',previewPkgOf(p)+'/com.vibe.nativeapp.MainActivity']);}catch{}
  }
 }
}
// ---- 阶段 4：通用交互回放（在模拟器预览里真实点按开关 / 循环 / 步进，用 STATE_SAVE 事件校验状态变量变化） ----
async function runInteractionReplay(p) {
 const doc=p.document;
 const emptyPlan=collectReplayPlan(doc,{startPageId:doc.activePage||doc.entryPage});
 if(!emptyPlan.total)return {passed:true,total:0,passedCount:0,skippedCount:0,pageCount:0,startPageId:emptyPlan.startPageId,steps:[],summary:describeReplayPlan(emptyPlan)};
 if(operation)throw new Error('另一个项目正在编译或启动，请稍后。');
 if(currentProject!==p.id||p.runtime?.status!=='ready'){
  await build(p,true);
  const started=Date.now();
  while(Date.now()-started<12*60*1000){
   if(p.runtime?.status==='ready')break;
   if(p.runtime?.status==='failed')throw new Error(p.runtime.message||'预览构建失败。');
   await sleep(1000);
  }
  if(p.runtime?.status!=='ready')throw new Error('预览构建超时，请重试。');
 }
 const pkg=previewPkgOf(p),component=pkg+'/com.vibe.nativeapp.MainActivity';
 const size=/Physical size: (\d+)x(\d+)/.exec((await adb(['shell','wm','size'])).toString());
 if(!size)throw new Error('无法读取模拟器分辨率。');
 const screenWidth=Number(size[1]),topInset=Number(process.env.TOP_INSET||130);
 const px=(point,designWidth)=>{
  const scale=screenWidth/(Number(designWidth)||393);
  return [Math.round((point.x+point.width/2)*scale),Math.round(topInset+(point.y+point.height/2)*scale)];
 };
 const launch=async()=>{
  await adb(['shell','pm','clear',pkg]);
  await adb(['logcat','-c']);
  p.preview.lastReport=null;p.bounds=null;
  await adb(['shell','am','start','-n',component]);
  await sleep(3000);
  const report=await waitPreviewReport(p,r=>r.revision===p.revision&&r.renderedRevision===p.revision&&r.renderedPage===r.page,60000);
  if(!report)throw new Error('预览 App 启动后没有回报画面。');
  const boot=await waitFeatureEvents(ev=>ev.some(e=>e.event==='INIT'),15000);
  const init=boot.find(e=>e.event==='INIT');
  if(!init)throw new Error('App 启动后没有运行期事件（VibeFeature INIT）。');
  return {page:report.page,vars:{...(init.state?.vars||{})}};
 };
 // 先启动一次拿到实际起始页，再按导航图生成回放计划（不同项目的启动页可能是任一画板）。
 const probe=await launch();
 const plan=collectReplayPlan(doc,{startPageId:probe.page});
 const steps=[];
 let preloaded=probe;
 for(const group of plan.pages){
  let boot;
  try{boot=preloaded||await launch();preloaded=null;}catch(error){
   for(const c of group.controls)steps.push({page:group.pageName,label:c.label,action:c.type,key:c.key,ok:false,error:error.message});
   continue;
  }
  let vars=boot.vars;
  let navigated=true;
  for(const hop of group.path){
   p.preview.lastReport=null;
   const [hx,hy]=px(hop,hop.designWidth);
   await adb(['shell','input','tap',String(hx),String(hy)]);
   const report=await waitPreviewReport(p,r=>r.revision===p.revision&&r.renderedRevision===p.revision&&r.renderedPage===hop.target,8000);
   if(!report){
    navigated=false;
    for(const c of group.controls)steps.push({page:group.pageName,label:c.label,action:c.type,key:c.key,ok:false,tap:[hx,hy],error:'点击导航「'+hop.label+'」后未进入目标页'});
    break;
   }
   await sleep(280);
  }
  if(!navigated)continue;
  for(const control of group.controls){
   const boundary=adjustBoundaryState(control,vars);
   if(boundary.skip){steps.push({page:group.pageName,label:control.label,action:control.type,key:control.key,ok:true,skipped:true,error:boundary.reason});continue;}
   if(!control.key){steps.push({page:group.pageName,label:control.label,action:control.type,key:control.key,ok:false,error:'控件缺少状态变量 key'});continue;}
   const [baseX,baseY]=px(control,group.designWidth);
   const offsets=[[0,0],[14,0],[-14,0],[0,14],[0,-14],[0,28]];
   let hit=null;
   for(let i=0;i<offsets.length&&!hit;i++){
    const x=baseX+offsets[i][0],y=baseY+offsets[i][1];
    const mark=(await readFeatureEvents()).length;
    await adb(['shell','input','tap',String(x),String(y)]);
    for(let wait=0;wait<7;wait++){
     await sleep(180);
     const slice=(await readFeatureEvents()).slice(mark);
     const saved=[...slice].reverse().find(e=>e.event==='STATE_SAVE'&&e.state?.vars&&String(e.state.vars[control.key]??'')!==String(vars[control.key]??''));
     if(saved){hit={x,y,attempts:i+1,repaired:i>0,vars:{...vars,...saved.state.vars}};break;}
    }
   }
   if(hit){
    vars=hit.vars;
    steps.push({page:group.pageName,label:control.label,action:control.type,key:control.key,ok:true,tap:[hit.x,hit.y],attempts:hit.attempts,repaired:hit.repaired});
   }else{
    steps.push({page:group.pageName,label:control.label,action:control.type,key:control.key,ok:false,tap:[baseX,baseY],attempts:offsets.length,error:'中心与周边偏移均未触发状态变化（可能被上层节点遮挡或点击区域过小）'});
   }
  }
 }
 const passedCount=steps.filter(s=>s.ok).length,failedSteps=steps.filter(s=>!s.ok),skippedCount=steps.filter(s=>s.ok&&s.skipped).length;
 const passed=failedSteps.length===0;
 const summary=passed
  ? (skippedCount?`交互回放通过：${passedCount} 个控件（其中 ${skippedCount} 个已到边界跳过）`:`交互回放通过：${passedCount} 个开关/循环/步进控件点按后状态均生效`)
  : `交互回放未通过：${failedSteps.length} 个控件未生效（${failedSteps.slice(0,3).map(s=>s.label+'：'+s.error).join('；')}）`;
 return {passed,total:plan.total,passedCount,skippedCount,pageCount:plan.pages.length,startPageId:plan.startPageId,steps,summary};
}
 function requireCurrentPlan(p){
  if(p.planRun?.inputKey!==planInputKey(p.document)){
   throw Object.assign(new Error('PRD 或页面定稿已变化，或开发计划来自旧版。请重新生成开发计划。'),{status:409});
  }
 }
 // 逐项执行开发计划：暂停在当前项完成后生效，停止会中止当前项并保留已完成检查点，失败停在失败项等待重试。
 async function runPlan(p){
  if(planControls.has(p.id))return;
  const run=p.planRun;
  if(!run)return;
  const control={controller:new AbortController()};
  planControls.set(p.id,control);
  const pushLog=(entry)=>{run.log=[...(run.log||[]),{at:Date.now(),...entry}].slice(-100);};
  try{
   while(run.status==='running'){
    if(run.stopRequested){run.status='stopped';break;}
    if(run.pauseRequested){run.status='paused';run.pauseRequested=false;break;}
    const index=nextRunnableIndex(run);
    if(index<0){
     explainWaitingTasks(run);
     run.status=run.tasks.some(task=>task.waitReason&&task.status==='pending')?'paused':'completed';
     break;
    }
    run.cursor=index;
    const task=run.tasks[index];
    run.activeTaskId=task.id;
    task.status='running';task.attempts=(task.attempts||0)+1;task.message='正在执行…';run.updatedAt=Date.now();
    await persist(p);
    const before={document:p.document,revision:p.revision,history:p.history};
    try{
     requireCurrentPlan(p);
     if(!ai?.runPlanTask)throw Object.assign(new Error('当前没有配置可执行开发计划的 AI 引擎'),{blocked:true});
     const prdItem=(p.document.prdItems||[]).find(item=>item.id===task.prdId)||null;
     if(!prdItem)throw Object.assign(new Error('当前 PRD 已缺少此需求，请重新生成计划。'),{blocked:true});
     const patch=await ai.runPlanTask({projectId:p.id,revision:before.revision,task,prdItem,document:before.document,signal:control.controller.signal});
     if(run.stopRequested||control.controller.signal.aborted)throw Object.assign(new Error('已停止'),{stopped:true});
     requireCurrentPlan(p);
     if(p.revision!==before.revision)throw new Error('执行期间工程已修改，本次结果未应用。');
     const result=applyTaskPatch(p.document,task,patch,{validate:validateDocument});
     pushHistory(p,'开发计划：'+task.title+' 前自动备份',p.document);
     p.document=result.document;p.revision++;p.preview.lastReport=null;
     task.status='done';task.message='已实现并保存（第 '+p.revision+' 次修改）';
     task.result={summary:result.summary||'',applied:result.applied,revision:p.revision,at:Date.now()};
     task.checkpoint={revision:p.revision,at:Date.now(),taskId:task.id};
     run.lastCheckpointAt=Date.now();run.cursor=index+1;
     try{await persist(p);}
     catch(error){
      if(p.document===result.document)Object.assign(p,before);
      task.checkpoint=null;
      throw new Error('写入开发检查点失败，本项未提交：'+error.message);
     }
     pushLog({taskId:task.id,status:'done',summary:result.summary||task.title});
    }catch(error){
     if(error?.stopped||control.controller.signal.aborted||run.stopRequested){
      task.status='pending';task.message='已停止；本项作用已撤销，保留在检查点之前。';
      run.stopRequested=true;run.status='stopped';
     }else if(error?.blocked){
      task.status='blocked';task.message='阻塞：'+error.message;
      task.result={blocked:true,reason:error.message,at:Date.now()};
      run.cursor=index+1;pushLog({taskId:task.id,status:'blocked',reason:error.message});
     }else{
      task.status='failed';task.message=error?.message||'执行失败';
      task.result={failed:true,reason:task.message,at:Date.now()};
      run.status='failed';pushLog({taskId:task.id,status:'failed',reason:task.message});
     }
    }
    run.activeTaskId=null;run.updatedAt=Date.now();
    if(task.status!=='done')await persist(p);
    if(run.stopRequested){run.status='stopped';run.stopRequested=false;break;}
    if(run.pauseRequested&&run.status==='running'){run.status='paused';run.pauseRequested=false;break;}
   }
  }catch(error){
   const task=run.tasks.find(item=>item.id===run.activeTaskId);
   if(task?.status==='running'){task.status='failed';task.message=error.message;}
   run.status='failed';run.error=error.message;
  }finally{
   run.activeTaskId=null;run.pauseRequested=false;run.stopRequested=false;run.updatedAt=Date.now();
   if(run.status==='running')run.status='stopped';
   if(run.status==='completed'||run.status==='stopped'||run.status==='failed')run.finishedAt=run.finishedAt||Date.now();
   planControls.delete(p.id);
   await persist(p).catch(error=>{run.error=error.message;run.status='failed';});
  }
 }
 function planView(p){
  const run=p.planRun;
  return {plan:run||null,summary:run?planSummary(run):null,running:planControls.has(p.id)};
 }

async function handle(req,res,url){
  if(url.pathname==='/android'&&req.method==='GET'){
   res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Security-Policy':"frame-ancestors 'self'; base-uri 'none'; object-src 'none'"});res.end((await readFile(join(base,'android-studio.html'),'utf8')).replace('%%SESSION%%',session));return true;
  }
  if(!url.pathname.startsWith('/android/api/'))return false;
  const assetMatch=url.pathname.match(/^\/android\/api\/assets\/([a-f0-9]{64})$/);
  if(assetMatch&&req.method==='GET'&&url.searchParams.get('session')===session){
    try{
      const value=assets.get(assetMatch[1]), match=value.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/s);
      if(!match)throw new Error('素材格式无效');
      res.writeHead(200,{'Content-Type':match[1],'Cache-Control':'private, max-age=31536000, immutable'});
      res.end(Buffer.from(match[2],'base64'));
    }catch{res.writeHead(404);res.end();}
    return true;
  }
  res.assetReferences=req.headers['x-workbench-assets']==='references';
  if(req.headers['x-workbench-session']!==session){json(res,403,{error:'工作台已重启，请刷新页面。'});return true;}
  if(req.method!=='GET'&&req.headers.origin!=='http://127.0.0.1:'+port){json(res,403,{error:'请从本机工作台操作。'});return true;}
  try{
   if(url.pathname==='/android/api/environment'){
    const exists=async p=>access(p).then(()=>true,()=>false);
    json(res,200,{java:await exists(java+'/bin/java'),gradle:await exists(gradle),sdk:await exists(sdk+'/platforms/android-35/android.jar'),emulator:await exists(sdk+'/emulator/emulator'),image:await exists(sdk+'/system-images/android-35/google_apis/arm64-v8a/system.img'),currentProject,busy:operation,activePlans:planControls.size});return true;
   }
   const handoffMatch=url.pathname.match(/^\/android\/api\/handoff\/([a-f0-9-]{36})$/);
   if(handoffMatch){
    const hid=handoffMatch[1];
    if(req.method==='PUT'||req.method==='POST'){
     const data=await body(req);
     if(!data||typeof data!=='object'||Array.isArray(data)){json(res,400,{error:'交接内容无效。'});return true;}
     await mkdir(dir(hid),{recursive:true});
     const target=join(dir(hid),'handoff.json'),tmp=target+'.tmp';
     const savedAt=Date.now();
     await writeFile(tmp,JSON.stringify({...data,savedAt}));
     await rename(tmp,target);
     json(res,200,{ok:true,handoffId:typeof data.handoffId==='string'?data.handoffId:null,savedAt});return true;
    }
    if(req.method==='GET'){
     try{const data=JSON.parse(await readFile(join(dir(hid),'handoff.json'),'utf8'));json(res,200,data);}
     catch{json(res,404,{error:'没有找到交接上下文（可能已被清理）。请回到工作台重新点击「进入安卓开发」。'});}
     return true;
    }
    json(res,405,{error:'不支持这个请求。'});return true;
   }
   const match=url.pathname.match(/^\/android\/api\/projects\/([a-f0-9-]{36})(?:\/(backup|frame|build|export|selection|prd-acceptance|input|checkpoint|restore|source|code|clean|interactions|document|plan|plan\/(?:start|pause|resume|stop|retry)|features\/analyze|features\/apply|features\/audit|features\/accept|features\/accept-apk|features\/replay))?$/);
   if(!match){json(res,404,{error:'接口不存在：'+req.method+' '+url.pathname});return true;}
   const [,id,action]=match;
   let p;
   try{p=await load(id);}
   catch(error){
    if(error.code!=='PROJECT_NOT_FOUND')throw Object.assign(new Error('无法读取当前安卓工程，已保留原文件，请先检查工程备份。'+error.message),{status:422});
    if(req.method!=='POST'||(action&&action!=='backup'))throw error;
    const data=await body(req);
    const restoring=action==='backup';
    if(restoring&&data?.format!=='lucas-android-backup-v1')throw new Error('安卓工程备份格式无效。');
    const document=restoring?validateDocument(data.document):starterDocument(data.name,data.brief);
    const history=restoring&&Array.isArray(data.history)?data.history.slice(0,HISTORY_MAX).map(item=>({
     id:randomUUID(),label:String(item.label||'以前的版本').slice(0,80),time:Number(item.time)||Date.now(),document:validateDocument(item.document),
    })):[];
    p={id,document,revision:restoring?Math.max(1,Math.trunc(Number(data.revision)||1)):1,bridgeToken:randomUUID(),history,bounds:null,runtime:null,preview:newPreview()};
    if(restoring&&data.prdReview&&Array.isArray(data.prdReview.results)){
     p.prdReview={key:String(data.prdReview.key||''),results:data.prdReview.results.slice(0,120)};
    }
    if(restoring&&data.planRun?.inputKey===planInputKey(document)&&Array.isArray(data.planRun.tasks)){
     const restored=normalizePlanTasks(data.planRun.tasks,document.prdItems||[],document.pages);
     p.planRun={...createPlanRun(id,restored),inputKey:planInputKey(document)};
     for(const task of restored){
      const saved=data.planRun.tasks.find(entry=>entry.prdId===task.prdId);
      if(saved?.status==='done')Object.assign(task,{status:'done',message:'已从备份恢复完成记录'});
     }
     explainWaitingTasks(p.planRun);
    }
    try{await createProjectFile(p);}
    catch(e){
     if(e.code!=='EEXIST')throw e;
     json(res,409,{error:'同一工程已存在，请重新读取。'});return true;
    }
    json(res,201,publicProject(p));return true;
   }
   if(action==='backup'&&req.method==='GET'){
    if(p.planRun?.status==='running'||operation===id){
     json(res,409,{error:'工程正在开发或编译，结束后再备份。'});return true;
    }
    json(res,200,{format:'lucas-android-backup-v1',revision:p.revision,document:p.document,history:p.history,
      ...(p.prdReview?{prdReview:p.prdReview}:{}),...(p.planRun?{planRun:p.planRun}:{})});
   }else if(action==='backup'&&req.method==='POST'){
    json(res,409,{error:'不能将备份覆盖到已有安卓工程。'});return true;
   }else if(!action&&req.method==='GET'){const result=publicProject(p);if(Number(url.searchParams.get('revision'))===p.revision)delete result.document;json(res,200,result);}
   else if(!action&&req.method==='PUT'){
    if(p.planRun?.status==='running'){json(res,409,{error:'开发计划正在逐项执行，请暂停或停止后再整体修改项目。'});return true;}
    const data=await body(req);if(data.revision!==p.revision){json(res,409,{error:'项目已被另一窗口修改，请刷新后继续。'});return true;}
    const doc=validateDocument(data.document);const old={document:p.document,revision:p.revision};
    const oldActive=p.document.activePage;
    p.document=doc;p.revision++;
    // 版本或当前页已变：旧回报作废，等预览 App 按新版本重新绘制并回报后才允许截图。
    p.preview.lastReport=null;
    try{await persist(p);}catch(e){Object.assign(p,old);throw e;}json(res,200,publicProject(p));
   }else if(action==='build'&&req.method==='POST'){await build(p,true);json(res,202,publicProject(p));}
   else if(action==='selection'&&req.method==='POST'){
    const data=await body(req);
    if(!p.document.pages.some(page=>page.id===data.pageId))throw new Error('页面不存在。');
    p.document.activePage=data.pageId;
    p.preview.selection={page:data.pageId,nonce:randomUUID()};
    json(res,200,{revision:p.revision});
   }
   else if(action==='prd-acceptance'&&req.method==='GET'){
    json(res,200,{report:prdAcceptance(p.document,p.prdReview)});
   }
   else if(action==='prd-acceptance'&&req.method==='POST'){
    const data=await body(req);
    const report=prdAcceptance(p.document,p.prdReview);
    if(!report||report.key!==data?.key){json(res,409,{error:'交付内容已变更，请重新打开 PRD 验收。'});return true;}
    const previous=p.prdReview;
    const results=prdReviewResults(report,data.results,{allowAuto:true}).map(result=>{
     if(result.status==='auto-passed'){
      // 自动通过只能保留原有自动验收记录，人工保存不能把未验证条目改成自动通过。
      const previous=report.items.find(item=>item.id===result.id)?.record;
      if(!previous||previous.status!=='auto-passed'||previous.mode!=='auto')throw new Error('自动通过只能由自动验收写入。');
      result.mode='auto';
     }
     return {...result,revision:p.revision,appVersion:'rev-'+p.revision};
    });
    const review={key:report.key,results};
    p.prdReview=review;
    try{await persist(p);}catch(error){if(p.prdReview===review)p.prdReview=previous;throw error;}
    json(res,200,{report:prdAcceptance(p.document,p.prdReview)});
   }
   else if(action==='export'&&req.method==='POST'){
    if(p.planRun?.status==='running'){json(res,409,{error:'开发计划正在逐项执行，请暂停或停止后再导出 APK。'});return true;}
    const data=await body(req).catch(()=>({}));
    const report=prdAcceptance(p.document,p.prdReview);
    if(report&&data?.prdKey!==report.key){json(res,409,{error:'请查看当前交付版本的 PRD 验收结果，再导出 APK。'});return true;}
    const decision=exportGateDecision(p.document,{skipAcceptance:data?.skipAcceptance===true,revision:p.revision});
    if(decision.blocked){json(res,409,{error:decision.error,audit:decision.audit,canSkip:true});return true;}
    const review=prdAcceptance(p.document,p.prdReview);
    const verified=Boolean(review?.items.length)&&review.items.every(item=>isPassedReviewStatus(item.status))&&!decision.skipped;
    if(data.deliveryMode==='verified'&&!verified){json(res,409,{error:'仍有未通过的 PRD 条目，请完成验收或选择试装 APK。'});return true;}
    const meta={deliveryMode:verified?'verified':'trial',prdKey:report?.key,skippedAcceptance:decision.skipped?{revision:p.revision,failed:decision.failed.map(c=>c.label+(c.detail?'（'+c.detail+'）':''))}:null};
    await build(p,false,meta);json(res,202,{...publicProject(p),skippedAcceptance:decision.skipped});
   }
   else if(action==='export'&&req.method==='GET'){
    if(!p.artifact||p.artifact.revision!==p.revision||operation===id){
     json(res,409,{error:'当前工程版本的 APK 尚未就绪，请完成编译或重新生成。'});return true;
    }
    const artifact=p.artifact;
    const apk=await readFile(join(dir(id),'app.apk'));
    if(operation===id||p.revision!==artifact.revision||p.artifact!==artifact){
     json(res,409,{error:'APK 版本已变化，请重新下载。'});return true;
    }
    res.writeHead(200,{'Content-Type':'application/vnd.android.package-archive','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(artifact.name),'Cache-Control':'no-store'});res.end(apk);
   }else if(action==='frame'&&req.method==='GET'){
    if(currentProject!==id){json(res,409,{error:'请先启动这个项目的安卓预览'});return true;}
    const wantPage=url.searchParams.get('page')||'';
    const wantRev=Number(url.searchParams.get('revision'));
    const allowNav=url.searchParams.get('nav')==='1';
    if(!wantPage||!p.document.pages.some(pg=>pg.id===wantPage)){json(res,409,{error:'画面页面无效'});return true;}
    if(!Number.isFinite(wantRev)||wantRev!==p.revision){json(res,409,{error:'项目版本已更新，等待画面同步'});return true;}
    if(!allowNav&&wantPage!==p.document.activePage){json(res,409,{error:'正在切换画板，等待画面同步'});return true;}
    // 只有预览 App 回报「当前版本 + 目标画板已经真正绘制」后才截屏；否则返回 409，由前端继续显示该页缩略图/同步中。
    const result=await enqueuePreview(p,async()=>{
     if(currentProject!==id||p.revision!==wantRev||(!allowNav&&p.document.activePage!==wantPage))return {error:'等待画面同步'};
     const report=await waitPreviewReport(p,r=>{
      if(p.revision!==wantRev)return false;
      if(!allowNav&&p.document.activePage!==wantPage)return false;
      if(r.revision!==wantRev||r.renderedRevision!==wantRev)return false;
      if(r.renderedPage!==r.page||!p.document.pages.some(pg=>pg.id===r.page))return false;
      return allowNav||r.page===wantPage;
     },1600);
     if(!report)return {error:'等待画面同步'};
     const actualPage=allowNav?String(report.page):wantPage;
     await sleep(140);
     if(currentProject!==id||p.revision!==wantRev||(!allowNav&&p.document.activePage!==wantPage))return {error:'等待画面同步'};
     const shot=await freshScreenshot();
     if(currentProject!==id||p.revision!==wantRev||(!allowNav&&p.document.activePage!==wantPage))return {error:'等待画面同步'};
     return {shot,page:actualPage,rev:wantRev};
    });
    if(result.error){json(res,409,{error:result.error});return true;}
    p.preview.live=result.shot;
    res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'no-store','X-Native-Project':id,'X-Native-Page':result.page,'X-Native-Revision':String(result.rev)});res.end(result.shot);return true;
   }else if(action==='input'&&req.method==='POST'){
    if(currentProject!==id)throw new Error('当前预览属于其他项目');const data=await body(req);
    const int=x=>{if(!Number.isFinite(x)||x<0||x>5000)throw new Error('触控坐标无效');return String(Math.round(x));};
    if(data.type==='tap')await adb(['shell','input','tap',int(data.x),int(data.y)]);
    else if(data.type==='swipe')await adb(['shell','input','swipe',int(data.x),int(data.y),int(data.x2),int(data.y2),'220']);
    else if(data.type==='back')await adb(['shell','input','keyevent','4']);else throw new Error('不支持此操作');frame=null;json(res,200,{ok:true});
   }else if(action==='interactions'&&req.method==='POST'){
    // 一键补齐：只给完全没有动作的 Button 补默认动作，已有动作一律不动。
    // 在克隆上操作，校验失败时不会污染内存里的工程。
    const before=auditInteractions(p.document);
    if(!before.missing.length){json(res,200,{...publicProject(p),filled:0,audit:before});return true;}
    const draft=structuredClone(p.document);
    const result=autofillInteractions(draft);
    const doc=validateDocument(draft);
    const old={document:p.document,revision:p.revision};
    p.document=doc;p.revision++;p.preview.lastReport=null;
    try{await persist(p);}catch(e){Object.assign(p,old);throw e;}
    json(res,200,{...publicProject(p),filled:result.filled,audit:{total:result.total,linked:result.linked,missing:result.missing}});
   }else if(action==='features/audit'&&req.method==='GET'){
    json(res,200,{revision:p.revision,audit:auditFeatureCompleteness(p.document,{revision:p.revision}),gate:featureGateApplies(p.document)});
   }else if(action==='features/analyze'&&req.method==='POST'){
    const data=await body(req).catch(()=>({}));
    const local=analyzeFeaturesLocal(p.document);
    let plan=local,source='rules',notice='';
    if(ai?.analyzeFeatures){
     try{
      const result=await ai.analyzeFeatures(p.document,{useReference:data.useReference!==false,mode:data.mode==='pages'?'pages':'whole'});
      if(result?.plan){
       plan=mergeFeaturePlan(result.plan,local,p.document);
       source='ai';
       notice=result.notice||'';
      }
     }catch(error){
      console.error('[features:analyze]',error.message);
      notice='AI 分析不可用，已改用本地规则生成功能清单：'+error.message;
     }
    }else{
     notice='当前没有配置 AI 分析引擎，已使用本地规则生成功能清单。';
    }
    json(res,200,{revision:p.revision,plan,source,notice,summary:featurePlanSummary(plan),audit:auditFeatureCompleteness(p.document,{revision:p.revision})});
   }else if(action==='features/apply'&&req.method==='POST'){
    const data=await body(req);
    const plan=data.plan||p.document.features?.plan;
    if(!plan||typeof plan!=='object')throw new Error('请先运行 AI 识别，生成功能清单。');
    const result=applyFeaturePlan(p.document,plan,data.answers||{});
    const doc=validateDocument(result.document);
    const old={document:p.document,revision:p.revision};
    pushHistory(p,'应用功能清单前自动备份',p.document);
    p.document=doc;p.revision++;p.preview.lastReport=null;
    try{await persist(p);}catch(e){Object.assign(p,old);throw e;}
    json(res,200,{...publicProject(p),report:result.report,summary:featurePlanSummary(plan),audit:auditFeatureCompleteness(p.document,{revision:p.revision})});
   }else if(action==='features/accept'&&req.method==='POST'){
    const result=await runAcceptance(p,'preview');
    const doc=structuredClone(p.document);
    doc.features=doc.features||{};
    // 验收记录只是元数据：不增加 revision，盖当前 revision 戳；文档再改后旧记录会因版本不符自动失效。
    doc.features.acceptance={...(doc.features.acceptance||{}),preview:{passed:result.passed,summary:result.summary,steps:result.steps,trace:result.trace,revision:p.revision,at:Date.now()}};
    p.document=validateDocument(doc);p.preview.lastReport=null;
    await persist(p);
    const payload={...publicProject(p),acceptance:{mode:'preview',...result},audit:auditFeatureCompleteness(p.document,{revision:p.revision})};
    if(url.searchParams.get('lean')==='1')delete payload.document;
    json(res,200,payload);
   }else if(action==='features/accept-apk'&&req.method==='POST'){
    const result=await runAcceptance(p,'apk');
    const doc=structuredClone(p.document);
    doc.features=doc.features||{};
    doc.features.acceptance={...(doc.features.acceptance||{}),apk:{passed:result.passed,summary:result.summary,steps:result.steps,revision:p.revision,at:Date.now(),artifactRevision:p.artifact?.revision}};
    p.document=validateDocument(doc);
    await persist(p);
    const payload={...publicProject(p),acceptance:{mode:'apk',...result},audit:auditFeatureCompleteness(p.document,{revision:p.revision})};
    if(url.searchParams.get('lean')==='1')delete payload.document;
    json(res,200,payload);
   }else if(action==='features/replay'&&req.method==='POST'){
    // 阶段 4：通用交互回放。只记录元数据（不增加 revision），盖当前 revision 戳；文档修改后需重新回放。
    const result=await runInteractionReplay(p);
    const doc=structuredClone(p.document);
    doc.features=doc.features||{};
    doc.features.quality={...(doc.features.quality||{}),replay:{passed:result.passed,summary:result.summary,total:result.total,passedCount:result.passedCount,skippedCount:result.skippedCount||0,steps:result.steps.slice(0,60),revision:p.revision,at:Date.now()}};
    p.document=validateDocument(doc);p.preview.lastReport=null;
    await persist(p);
    const payload={...publicProject(p),replay:result,audit:auditFeatureCompleteness(p.document,{revision:p.revision})};
    if(url.searchParams.get('lean')==='1')delete payload.document;
    json(res,200,payload);
   }else if(action==='document'&&req.method==='PATCH'){
    if(p.planRun?.status==='running'){json(res,409,{error:'开发计划正在逐项执行，请暂停或停止后再手动修改。'});return true;}
    const data=await body(req);
    if(data.baseRevision!==p.revision){json(res,409,{error:'项目已被另一窗口修改，请刷新后继续。'});return true;}
    const result=applyDocumentOps(p.document,data.ops);
    const doc=validateDocument(result.document);
    const old={document:p.document,revision:p.revision};
    p.document=doc;p.revision++;p.preview.lastReport=null;
    try{await persist(p);}catch(error){Object.assign(p,old);throw error;}
    json(res,200,{...publicProject(p),applied:result.applied.length});
   }else if(action==='plan'&&req.method==='GET'){
    json(res,200,planView(p));
   }else if(action==='plan'&&(req.method==='POST'||req.method==='PUT')){
    if(p.planRun?.status==='running'){json(res,409,{error:'开发计划正在执行，请先停止或等待完成。'});return true;}
    const data=await body(req);
    const items=p.document.prdItems||[];
    if(!items.length)throw new Error('请先确认 PRD，并关联页面后再生成开发计划。');
    if(data.baseRevision!==undefined&&data.baseRevision!==p.revision){json(res,409,{error:'计划生成后工程已更新，请基于当前版本重新生成。'});return true;}
    const tasks=normalizePlanTasks(data?.tasks,items,p.document.pages);
    const previous=p.planRun;
    p.planRun={...createPlanRun(p.id,tasks),inputKey:planInputKey(p.document)};
    explainWaitingTasks(p.planRun);
    try{await persist(p);}catch(error){p.planRun=previous;throw error;}
    json(res,200,planView(p));
   }else if(action==='plan/start'&&req.method==='POST'){
    if(!p.planRun)throw new Error('请先生成开发计划，再开始逐项执行。');
    if(p.planRun.status==='running'){json(res,409,{error:'开发计划正在执行。'});return true;}
    if(p.planRun.status==='failed'){json(res,409,{error:'有失败项，请先重试失败项或重新生成计划。'});return true;}
    requireCurrentPlan(p);
    if(nextRunnableIndex(p.planRun)<0){throw new Error('没有待执行的任务；如需重跑请重试具体条目。');}
    p.planRun.pauseRequested=false;p.planRun.stopRequested=false;p.planRun.finishedAt=null;
    p.planRun.startedAt=p.planRun.startedAt||Date.now();p.planRun.status='running';p.planRun.updatedAt=Date.now();
    await persist(p);
    void runPlan(p);
    json(res,202,planView(p));
   }else if(action==='plan/pause'&&req.method==='POST'){
    if(!p.planRun||p.planRun.status!=='running'){json(res,409,{error:'开发计划当前没有在执行。'});return true;}
    p.planRun.pauseRequested=true;p.planRun.updatedAt=Date.now();await persist(p);
    json(res,200,planView(p));
   }else if(action==='plan/resume'&&req.method==='POST'){
    if(!p.planRun||p.planRun.status!=='paused'){json(res,409,{error:'开发计划当前没有暂停。'});return true;}
    requireCurrentPlan(p);
    if(nextRunnableIndex(p.planRun)<0){json(res,409,{error:'还有前置任务未通过，请先处理阻塞项。'});return true;}
    p.planRun.pauseRequested=false;p.planRun.stopRequested=false;p.planRun.status='running';p.planRun.updatedAt=Date.now();
    await persist(p);
    void runPlan(p);
    json(res,202,planView(p));
   }else if(action==='plan/stop'&&req.method==='POST'){
    if(!p.planRun||p.planRun.status!=='running'){json(res,409,{error:'开发计划当前没有在执行。'});return true;}
    p.planRun.stopRequested=true;p.planRun.updatedAt=Date.now();
    planControls.get(p.id)?.controller.abort();
    json(res,200,planView(p));
   }else if(action==='plan/retry'&&req.method==='POST'){
    if(!p.planRun)throw new Error('还没有开发计划。');
    if(p.planRun.status==='running'){json(res,409,{error:'开发计划正在执行，请先暂停或等待当前项完成。'});return true;}
    requireCurrentPlan(p);
    const data=await body(req);
    const index=p.planRun.tasks.findIndex(task=>task.id===data?.taskId);
    if(index<0)throw new Error('任务不存在。');
    const task=p.planRun.tasks[index];
    task.status='pending';task.message='等待重试…';task.result=null;task.blocker='';
    p.planRun.cursor=index;p.planRun.pauseRequested=false;p.planRun.stopRequested=false;p.planRun.finishedAt=null;
    p.planRun.startedAt=p.planRun.startedAt||Date.now();p.planRun.status='running';p.planRun.updatedAt=Date.now();
    await persist(p);
    void runPlan(p);
    json(res,202,planView(p));
   }else if(action==='checkpoint'&&req.method==='POST'){
    const data=await body(req);pushHistory(p,String(data.label||'视觉调整').slice(0,80),p.document);await persist(p);json(res,200,publicProject(p));
   }else if(action==='restore'&&req.method==='POST'){
    if(p.planRun?.status==='running'){json(res,409,{error:'开发计划正在逐项执行，请暂停或停止后再恢复版本。'});return true;}
    if(operation)throw new Error('请等编译结束后再恢复版本');const data=await body(req),version=p.history.find(h=>h.id===data.versionId);if(!version)throw new Error('版本不存在');
    pushHistory(p,'恢复前自动备份',p.document);p.document=validateDocument(version.document);p.revision++;p.preview.lastReport=null;await persist(p);json(res,200,publicProject(p));
   }else if(action==='clean'&&req.method==='POST'){
    const result=await ensureClean(p,'手动清理文档前自动备份');
    json(res,200,{...publicProject(p),cleanResult:{changed:result.changed,summary:describeCleanReport(result.report),report:result.report}});
   }else if(action==='code'&&req.method==='GET'){
    // Read-only inspection: never scaffold, compile or touch local settings.
    const allowed=[
     ['app/src/main/assets/document.json','页面布局与属性','json'],
     ['app/src/main/java/com/vibe/nativeapp/MainActivity.kt','Kotlin 原生渲染器','kotlin'],
     ['app/src/main/java/com/vibe/nativeapp/FeatureRuntime.kt','功能补齐运行期组件','kotlin'],
     ['app/src/main/AndroidManifest.xml','应用清单','xml'],
     ['app/build.gradle.kts','应用构建配置','kotlin'],
     ['build.gradle.kts','项目构建配置','kotlin'],
     ['settings.gradle.kts','工程与依赖仓库','kotlin']
    ];
    const requested=url.searchParams.get('file');
    if(requested&&!allowed.some(([name])=>name===requested))throw new Error('该文件不在可查看的源码范围内。');
    const files=[];
    for(const [name,label,language] of allowed){
     if(requested&&requested!==name)continue;
     let content='',origin='project',available=true,note='已写入工程的源码；界面参数以当前页面文档为准。';
     if(name.endsWith('/document.json')){
      const {reference:unusedReference,...runtimeDocument}=p.document;
      content=JSON.stringify(runtimeDocument,null,2);origin='live';note='当前自动保存的页面结构和属性；Kotlin 渲染器根据它创建原生控件。';
     }else{
      try{content=await readFile(join(dir(id),'project',name),'utf8');}
      catch(error){
       if(error.code!=='ENOENT')throw error;
       const templateFile=name.split('/').pop();
       if(templateFile==='MainActivity.kt'||templateFile==='FeatureRuntime.kt'){content=await readFile(join(base,'native-template',templateFile),'utf8');origin='template';note='原生模板。首次编译时写入工程，目前尚无这个项目的落盘文件。';}
       else {available=false;origin='pending';note='尚未生成工程文件，首次编译后可查看。';}
      }
     }
     files.push({path:name,label,language,content,origin,available,note});
    }
    json(res,200,{revision:p.revision,files,architecture:'页面结构保存在 document.json；MainActivity.kt 是通用 Kotlin + Compose 渲染器。当前并非每个页面单独生成一个 Kotlin 文件。'});
   }else if(action==='source'&&req.method==='GET'){
    if(operation)throw new Error('请等编译结束后再导出工程');operation=p.id;
    try {
     await scaffold(p,false,p.document);
     const folder=join(dir(id),'project');await command(gradle,['--console=plain','wrapper','--gradle-distribution-url','https://repo.huaweicloud.com/gradle/gradle-8.11.1-bin.zip','--gradle-distribution-sha256-sum','f397b287023acdba1e9f6fc5ea72d22dd63669d59ed4a289a29b1a76eee151c6'],{cwd:folder,timeout:180000});
     const zip=await command('/usr/bin/zip',['-qr','-','.','-x','*/build/*','.gradle/*','local.properties'],{cwd:folder});
     res.writeHead(200,{'Content-Type':'application/zip','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(p.document.name+'-安卓工程.zip')});res.end(zip);
    } finally { operation=null; }
   }else json(res,405,{error:'不支持此操作'});
  }catch(error){json(res,error.code==='PROJECT_NOT_FOUND'?404:(error.status||400),{error:error.message});}return true;
 }
 async function saveFromModel(id,document,expectedRevision){
  const p=await load(id);
  if(p.revision!==expectedRevision)throw new Error('生成期间页面已有手动修改，已保留手动修改。请重新生成。');
  const doc=validateDocument(document);
  const before={document:p.document,revision:p.revision,history:p.history,cleanReport:p.cleanReport};
  pushHistory(p,'AI 修改前自动备份',p.document);
  p.document=doc;p.revision++;p.preview.lastReport=null;
  try{await persist(p);}catch(error){Object.assign(p,before);throw error;}
  return publicProject(p);
 }
 function close(){closing=true;for(const control of planControls.values())control.controller.abort();for(const child of children)child.kill('SIGTERM');if(emulatorTask)emulatorTask.kill('SIGTERM');}
 return {handle,bridge,load,saveFromModel,close,resolveAssets:assets.hydrate};
}
