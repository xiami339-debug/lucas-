import test from 'node:test';
import assert from 'node:assert/strict';
import {createFigmaImporter, downloadWithCurl} from '../lib/figma-import.mjs';
import http from 'node:http';
const box={x:0,y:0,width:393,height:812};
const frame={id:'1:1',type:'FRAME',name:'首页',layoutMode:'VERTICAL',absoluteBoundingBox:box,children:[{id:'1:2',name:'图标',type:'VECTOR',absoluteBoundingBox:{...box,width:24,height:24}},{id:'1:3',type:'TEXT',characters:'首页',style:{fontSize:20},absoluteBoundingBox:box}]};
const png=Buffer.from([137,80,78,71,13,10,26,10,0]);
const input={url:'https://www.figma.com/design/test/file',id:'1:1',token:'test-only'};
test('批量导出，保留图标、字号和对照图，并发送实际进度',async()=>{
 const exports=[],progress=[];
 const importer=createFigmaImporter(async(url,options)=>{
  url=String(url);
  if(url.includes('/nodes?'))return Response.json({nodes:{'1:1':{document:frame}}});
  if(url.includes('/images/')){exports.push(url);return Response.json({images:{'1:1':'https://s3.amazonaws.com/frame.png','1:2':'https://s3.amazonaws.com/icon.png'}});}
  assert.equal(options.redirect,'manual');return new Response(png);
 });
 const result=await importer.layers(input,{progress:message=>progress.push(message)});
 assert.equal(exports.length,1);
 assert.match(decodeURIComponent(exports[0]),/ids=1:2,1:1/);
 assert.equal(result.native.assets.length,1);
 assert.equal(result.native.root.children[0].type,'Image');
 assert.match(result.native.root.children[0].props.src,/data:image\/png;base64,/);
 assert.equal(result.native.root.children[1].props.fontSize,20);
 assert.match(result.src,/data:image\/png;base64,/);
 assert.ok(progress.some(p=>p.includes('已下载素材 2/2')));
});
test('Figma 拒绝导出时明确失败',async()=>{
 const importer=createFigmaImporter(async url=>String(url).includes('/nodes?')?Response.json({nodes:{'1:1':{document:frame}}}):new Response('',{status:403}));
 await assert.rejects(importer.layers(input),/Token.*权限/);
});
test('停止信号传递给 Figma 请求',async()=>{
 const controller=new AbortController();
 const importer=createFigmaImporter(async(url,options)=>new Promise((resolve,reject)=>{
  options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true});controller.abort();
 }));
 await assert.rejects(importer.layers(input,{signal:controller.signal}),{name:'AbortError'});
});

test('字体图标和显式切图组导出真实 PNG，不变成占位文字或拆碎矢量',async()=>{
 const {figmaNative}=await import('../lib/figma-native.mjs');
 const calls=[];
 const source={...frame,children:[
  {id:'2:1',name:'搜索图标',type:'TEXT',characters:'\ue001',style:{fontFamily:'Material Icons'},absoluteBoundingBox:{...box,width:24,height:24}},
  {id:'2:2',name:'横幅插画',type:'GROUP',exportSettings:[{format:'PNG'}],absoluteBoundingBox:{...box,width:100,height:100},children:[{id:'2:3',type:'VECTOR'}]}
 ]};
 const converted=await figmaNative(source,async id=>{calls.push(id);return 'data:image/png;base64,'+png.toString('base64');});
 assert.deepEqual(calls,['2:1','2:2']);
 assert.deepEqual(converted.root.children.map(n=>n.type),['Image','Image']);
 assert.equal(converted.assets.length,2);
 assert.equal(converted.root.children[0].props.background,undefined);
});

test('自由布局保留坐标、尺寸和叠放顺序，文字填充不会误作背景',async()=>{
 const {figmaNative}=await import('../lib/figma-native.mjs');
 const source={...frame,layoutMode:'NONE',absoluteBoundingBox:{x:100,y:200,width:393,height:812},children:[{...frame.children[1],absoluteBoundingBox:{x:120,y:260,width:100,height:30},fills:[{type:'SOLID',color:{r:0,g:0,b:0}}]}]};
 const result=await figmaNative(source,async()=> '');
 assert.equal(result.root.props.layout,'absolute');assert.equal(result.root.props.height,812);
 assert.equal(result.root.children[0].props.x,20);assert.equal(result.root.children[0].props.y,60);
 assert.equal(result.root.children[0].props.color,'#000000');assert.equal(result.root.children[0].props.background,undefined);
 const {validateDocument}=await import('../android-native.mjs');
 const checked=validateDocument({pages:[{id:'home',root:result.root}]});
 assert.equal(checked.pages[0].root.props.layout,'absolute');assert.equal(checked.pages[0].root.children[0].props.y,60);
});

test('矢量素材 PNG 不重复叠加填充与描边',async()=>{
 const {figmaNative}=await import('../lib/figma-native.mjs');
 const result=await figmaNative({...frame,children:[{...frame.children[0],fills:[{type:'SOLID',color:{r:0,g:0,b:1}}],strokes:[{type:'SOLID',color:{r:0,g:0,b:1}}],strokeWeight:2}]},async()=> 'data:image/png;base64,'+png.toString('base64'));
 assert.equal(result.root.children[0].props.background,undefined);
 assert.equal(result.root.children[0].props.borderWidth,undefined);
});


test('默认 strokeWeight 不会给无描边、隐藏描边或透明描边的图层添加灰框',async()=>{
 const {figmaNative}=await import('../lib/figma-native.mjs');
 const solid={type:'SOLID',color:{r:0.2,g:0.4,b:0.6}};
 for(const strokes of [undefined,[],[{...solid,visible:false}],[{...solid,opacity:0}]]){
  const result=await figmaNative({...frame,strokeWeight:1,strokes,children:[{...frame.children[1],strokeWeight:1,strokes}]},async()=> '');
  assert.equal(result.root.props.borderWidth,0);
  assert.equal(result.root.children[0].props.borderWidth,0);
 }
 const bordered=await figmaNative({...frame,strokeWeight:2,strokes:[solid],children:[]},async()=> '');
 assert.equal(bordered.root.props.borderWidth,2);
 assert.equal(bordered.root.props.borderColor,'#336699');
});

test('Figma 网络抖动会自动重试并成功',async()=>{
 let calls=0;
 const importer=createFigmaImporter(async()=>{
  calls++;
  if(calls<=2){const error=new TypeError('fetch failed');error.cause={code:'UND_ERR_CONNECT_TIMEOUT'};throw error;}
  return Response.json({name:'测试文件',document:{type:'DOCUMENT',children:[{type:'CANVAS',name:'Page 1',children:[frame]}]}});
 });
 const result=await importer.list(input);
 assert.equal(calls,3);
 assert.equal(result.name,'测试文件');
 assert.equal(result.frames.length,1);
});

test('重试耗尽后说明底层网络原因，权限错误不重试',async()=>{
 let network=0;
 const failing=createFigmaImporter(async()=>{network++;const error=new TypeError('fetch failed');error.cause={code:'ECONNRESET'};throw error;});
 await assert.rejects(failing.list(input),/无法连接 Figma 接口.*ECONNRESET.*系统代理/);
 assert.equal(network,3);
 let denied=0;
 const forbidden=createFigmaImporter(async()=>{denied++;return new Response('',{status:403});});
 await assert.rejects(forbidden.list(input),/Token.*权限/);
 assert.equal(denied,1);
});

test('图片下载连接中断会自动重试',async()=>{
 let downloads=0;
 const importer=createFigmaImporter(async(url,options)=>{
  if(String(url).includes('/images/'))return Response.json({images:{'1:1':'https://s3.amazonaws.com/frame.png'}});
  downloads++;
  if(downloads===1){const error=new TypeError('fetch failed');error.cause={code:'ECONNRESET'};throw error;}
  return new Response(png);
 });
 const result=await importer.render(input);
 assert.equal(downloads,2);
 assert.match(result.src,/^data:image\/png;base64,/);
});

test('批量导出里个别节点返回空时单独重试，不中断整张画板',async()=>{
 const imageRequests=[];
 const importer=createFigmaImporter(async(url,options)=>{
  url=String(url);
  if(url.includes('/nodes?'))return Response.json({nodes:{'1:1':{document:frame}}});
  if(url.includes('/images/')){
   imageRequests.push(decodeURIComponent(url));
   if(imageRequests.length===1)return Response.json({images:{'1:1':'https://s3.amazonaws.com/frame.png','1:2':null},err:'Render timeout'});
   return Response.json({images:{'1:2':'https://s3.amazonaws.com/icon.png'}});
  }
  assert.equal(options.redirect,'manual');return new Response(png);
 });
 const result=await importer.layers(input);
 assert.equal(imageRequests.length,2);
 assert.match(imageRequests[1],/ids=1:2/);
 assert.equal(result.native.assets.length,1);
 assert.equal(result.native.root.children[0].props.src.startsWith('data:image/png;base64,'),true);
 assert.equal(result.native.warnings.length,0);
});

test('个别图层彻底无法导出时留空占位并给出提示，根画板失败才报错',async()=>{
 const importer=createFigmaImporter(async(url,options)=>{
  url=String(url);
  if(url.includes('/nodes?'))return Response.json({nodes:{'1:1':{document:frame}}});
  if(url.includes('/images/'))return Response.json({images:{'1:1':'https://s3.amazonaws.com/frame.png','1:2':null}});
  assert.equal(options.redirect,'manual');return new Response(png);
 });
 const result=await importer.layers(input);
 const skipped=result.native.root.children[0];
 assert.equal(skipped.type,'Spacer');
 assert.equal(skipped.props.width,24);
 assert.equal(skipped.props.height,24);
 assert.match(result.native.warnings.join(' '),/无法从 Figma 导出.*留空占位/);
 const badRoot=createFigmaImporter(async url=>String(url).includes('/nodes?')?Response.json({nodes:{'1:1':{document:frame}}}):Response.json({images:{'1:1':null},err:'node not found'}));
 await assert.rejects(badRoot.layers(input),/无法导出这张画板/);
});

test('curl 下载通道能下载 PNG 并拒绝非 PNG',async()=>{
 const pngBody=Buffer.concat([png,Buffer.alloc(2048,7)]);
 const server=http.createServer((req,res)=>{
  if(req.url==='/ok.png'){res.writeHead(200,{'Content-Type':'image/png'});res.end(pngBody);}
  else{res.writeHead(200);res.end('not an image');}
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+server.address().port;
 try{
  const ok=await downloadWithCurl(base+'/ok.png');
  assert.match(ok.src,/^data:image\/png;base64,/);
  assert.equal(Buffer.from(ok.src.split(',')[1],'base64').length,pngBody.length);
  await assert.rejects(downloadWithCurl(base+'/bad.png'),/不是 PNG/);
 }finally{await new Promise(r=>server.close(r));}
});

test('编组视觉素材整组导出一张图，含可编辑文字的组保留文字并只合成其视觉子组',async()=>{
 const {figmaNative}=await import('../lib/figma-native.mjs');
 const calls=[];
 const box=w=>w;
 const hero={id:'3:1',type:'FRAME',name:'首页',layoutMode:'NONE',absoluteBoundingBox:{x:0,y:0,width:393,height:800},children:[
  {id:'3:10',type:'GROUP',name:'编组-2',absoluteBoundingBox:{x:0,y:0,width:393,height:389},children:[
   {id:'3:11',type:'GROUP',name:'位图',absoluteBoundingBox:{x:0,y:0,width:393,height:389},children:[
    {id:'3:12',type:'VECTOR',name:'蒙版',isMask:true,fills:[{type:'IMAGE'}],absoluteBoundingBox:{x:0,y:0,width:393,height:389}},
    {id:'3:13',type:'RECTANGLE',name:'Rectangle',fills:[{type:'GRADIENT_LINEAR'}],absoluteBoundingBox:{x:-22,y:-42,width:437,height:873}}
   ]},
   {id:'3:14',type:'GROUP',name:'编组-9',absoluteBoundingBox:{x:101,y:109,width:191,height:18},children:[
    {id:'3:15',type:'VECTOR',name:'矩形',absoluteBoundingBox:{x:101,y:119,width:191,height:6}},
    {id:'3:16',type:'TEXT',characters:'我的手机 不该和别人长得一样',style:{fontSize:13},absoluteBoundingBox:{x:105,y:109,width:175,height:18}}
   ]}
  ]}
 ]};
 const converted=await figmaNative(hero,async id=>{calls.push(id);return 'data:image/png;base64,'+png.toString('base64');});
 const group=converted.root.children[0];
 assert.equal(group.type,'Column');
 assert.deepEqual(group.children.map(c=>c.type),['Image','Column']);
 assert.equal(group.children[0].name,'位图');
 assert.equal(group.children[0].props.src.startsWith('data:image/png;base64,'),true);
 assert.equal(group.children[1].children[1].type,'Text');
 assert.equal(group.children[1].children[1].text,'我的手机 不该和别人长得一样');
 assert.deepEqual(calls.sort(),['3:11','3:15'].sort());
});

test('单行文字标记 singleLine 且不再撑宽文本框，多行文字不标记',async()=>{
 const {figmaNative}=await import('../lib/figma-native.mjs');
 const src={id:'4:1',type:'FRAME',name:'页',layoutMode:'NONE',absoluteBoundingBox:{x:0,y:0,width:393,height:800},children:[
  {id:'4:2',type:'TEXT',name:'永久会员',characters:'永久会员',style:{fontSize:15},absoluteBoundingBox:{x:26,y:18,width:58,height:21}},
  {id:'4:3',type:'TEXT',name:'段落',characters:'这是一段会自动换行的说明文字',style:{fontSize:14},absoluteBoundingBox:{x:20,y:100,width:120,height:60}}
 ]};
 const out=await figmaNative(src,async()=> '');
 const [single,para]=out.root.children;
 assert.equal(single.props.singleLine,true);
 assert.equal(single.props.width,58);
 assert.equal(para.props.singleLine,undefined);
 assert.equal(para.props.width,120);
});

test('Figma 手动设置导出的组最优先：即使含可编辑文字或自动布局也整块切图',async()=>{
 const {figmaNative}=await import('../lib/figma-native.mjs');
 const calls=[];
 const box={x:0,y:0,width:393,height:800};
 const src={id:'5:1',type:'FRAME',name:'页',layoutMode:'NONE',absoluteBoundingBox:box,children:[
  {id:'5:2',type:'GROUP',name:'编组-2',exportSettings:[{format:'PNG',constraint:{type:'SCALE',value:1}}],
   absoluteBoundingBox:{x:0,y:0,width:393,height:389},children:[
   {id:'5:3',type:'VECTOR',name:'装饰',absoluteBoundingBox:{x:0,y:0,width:393,height:389}},
   {id:'5:4',type:'TEXT',characters:'我的手机 不该和别人长得一样',style:{fontSize:13},absoluteBoundingBox:{x:105,y:109,width:175,height:18}}
  ]},
  {id:'5:5',type:'FRAME',name:'自动布局行',layoutMode:'HORIZONTAL',exportSettings:[{format:'PNG'}],
   absoluteBoundingBox:{x:0,y:400,width:393,height:60},children:[
   {id:'5:6',type:'TEXT',characters:'永久会员',style:{fontSize:15},absoluteBoundingBox:{x:20,y:410,width:58,height:21}}
  ]}
 ]};
 const out=await figmaNative(src,async id=>{calls.push(id);return 'data:image/png;base64,'+png.toString('base64');});
 assert.deepEqual(calls.sort(),['5:2','5:5']);
 assert.deepEqual(out.root.children.map(c=>c.type),['Image','Image']);
 assert.equal(out.root.children[0].props.src.startsWith('data:image/png;base64,'),true);
 assert.equal(out.root.children[0].children.length,0);
});

test('子级单独设置导出时外层编组不整张吞掉，设置优先、其余节点照常识别',async()=>{
 const {figmaNative}=await import('../lib/figma-native.mjs');
 const calls=[];
 const box={x:0,y:0,width:393,height:800};
 const src={id:'6:1',type:'FRAME',name:'页',layoutMode:'NONE',absoluteBoundingBox:box,children:[
  {id:'6:2',type:'GROUP',name:'编组-2',absoluteBoundingBox:{x:0,y:0,width:393,height:389},children:[
   {id:'6:3',type:'GROUP',name:'手动切图',exportSettings:[{format:'PNG'}],absoluteBoundingBox:{x:0,y:0,width:393,height:200},children:[
    {id:'6:4',type:'VECTOR',name:'形状',absoluteBoundingBox:{x:0,y:0,width:393,height:200}},
    {id:'6:5',type:'TEXT',characters:'贴在图上的字',style:{fontSize:13},absoluteBoundingBox:{x:10,y:10,width:80,height:18}}
   ]},
   {id:'6:6',type:'VECTOR',name:'其余装饰',absoluteBoundingBox:{x:0,y:200,width:393,height:189}}
  ]}
 ]};
 const out=await figmaNative(src,async id=>{calls.push(id);return 'data:image/png;base64,'+png.toString('base64');});
 assert.deepEqual(calls.sort(),['6:3','6:6']);
 const group=out.root.children[0];
 assert.equal(group.type,'Column');
 assert.deepEqual(group.children.map(c=>c.type),['Image','Image']);
 assert.equal(group.children[0].name,'手动切图');
});

test('prefetch 一次取回节点信息，同版本重复导入直接命中缓存',async()=>{
 let nodeCalls=0,imageCalls=0,downloadCalls=0;
 const importer=createFigmaImporter(async(url)=>{
  url=String(url);
  if(url.includes('/nodes?')){nodeCalls++;return Response.json({version:'v1',nodes:{'1:1':{document:frame}}});}
  if(url.includes('/images/')){imageCalls++;return Response.json({images:{'1:1':'https://s3.amazonaws.com/frame.png','1:2':'https://s3.amazonaws.com/icon.png'}});}
  downloadCalls++;return new Response(png);
 });
 await importer.prefetch({url:input.url,ids:['1:1'],token:'t'});
 const first=await importer.layers(input);
 assert.equal(nodeCalls,1);
 assert.equal(imageCalls,1);
 const second=await importer.layers(input);
 assert.equal(nodeCalls,1);
 assert.equal(imageCalls,1);
 assert.equal(downloadCalls,2);
 assert.match(second.src,/base64/);
 assert.equal(first.native.assets.length,1);
});

test('预览过的画板导入时复用预览图，不再重复导出根画板',async()=>{
 const imageCalls=[];
 const importer=createFigmaImporter(async(url)=>{
  url=String(url);
  if(url.includes('/nodes?'))return Response.json({version:'v2',nodes:{'1:1':{document:frame}}});
  if(url.includes('/images/')){imageCalls.push(decodeURIComponent(url));return Response.json({images:{'1:1':'https://s3.amazonaws.com/frame.png','1:2':'https://s3.amazonaws.com/icon.png'}});}
  return new Response(png);
 });
 const preview=await importer.render({url:input.url,id:'1:1',token:'t'});
 const result=await importer.layers(input);
 assert.equal(imageCalls.length,2);
 assert.match(imageCalls[1],/ids=1:2(&|$)/);
 assert.equal(result.src,preview.src);
 const again=await importer.render({url:input.url,id:'1:1',token:'t'});
 assert.equal(again.src,preview.src);
 assert.equal(imageCalls.length,2);
});

test('批量导出每批最多 40 个节点，缺失节点合并成批重试',async()=>{
 const many={...frame,layoutMode:'NONE',children:Array.from({length:44},(_,i)=>({id:'9:'+i,type:'VECTOR',name:'v'+i,absoluteBoundingBox:{x:0,y:0,width:10,height:10}}))};
 const batches=[];let retried=false;
 const importer=createFigmaImporter(async(url)=>{
  url=String(url);
  if(url.includes('/nodes?'))return Response.json({version:'v3',nodes:{'1:1':{document:many}}});
  if(url.includes('/images/')){
   const ids=new URL(url).searchParams.get('ids').split(',');
   batches.push(ids);
   const images={};
   for(const id of ids){
    if(!retried&&(id==='9:3'||id==='9:7'))continue;
    images[id]='https://s3.amazonaws.com/'+id.replace(':','_')+'.png';
   }
   if(!retried&&ids.includes('9:3'))retried=true;
   return Response.json({images});
  }
  return new Response(png);
 });
 const result=await importer.layers(input);
 assert.deepEqual(batches.map(b=>b.length),[40,2,5]);
 assert.deepEqual(batches[1].slice().sort(),['9:3','9:7']);
 assert.equal(result.native.assets.length,44);
});

test('prefetch 分小批取回画板节点，避免一次响应过大撑爆内存',async()=>{
 const batches=[];
 const importer=createFigmaImporter(async url=>{
  url=String(url);
  if(url.includes('/nodes?')){
   const ids=new URL(url).searchParams.get('ids').split(',');
   batches.push(ids);
   const nodes={};
   for(const id of ids)nodes[id]={document:{...frame,id,name:'画板'+id}};
   return Response.json({version:'v9',nodes});
  }
  return new Response(png);
 });
 const ids=Array.from({length:10},(_,i)=>'2:'+(i+1));
 const result=await importer.prefetch({url:input.url,ids,token:'t'});
 assert.deepEqual(batches.map(b=>b.length),[4,4,2]);
 assert.equal(result.count,10);
 // 预取进缓存的画板，随后导入时不再重复读取节点。
 let nodeCalls=0;
 const importer2=createFigmaImporter(async url=>{
  url=String(url);
  if(url.includes('/nodes?')){nodeCalls++;return Response.json({version:'v9',nodes:{'1:1':{document:frame}}});}
  if(url.includes('/images/'))return Response.json({images:{'1:1':'https://s3.amazonaws.com/frame.png','1:2':'https://s3.amazonaws.com/icon.png'}});
  return new Response(png);
 });
 await importer2.prefetch({url:input.url,ids:['1:1'],token:'t'});
 await importer2.layers(input);
 assert.equal(nodeCalls,1);
});
