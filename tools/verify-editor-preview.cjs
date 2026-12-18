// Run against an already running local server; all test project APIs are mocked.
// VIBE_TEST_URL can point at an isolated workbench instance.
const {chromium}=require(process.env.PLAYWRIGHT_CORE||'/Applications/ChatGPT.app/Contents/Resources/cua_node/lib/node_modules/playwright-core');
const base=process.env.VIBE_TEST_URL||'http://127.0.0.1:8267';
const assert=require('node:assert/strict');
(async()=>{const browser=await chromium.launch({channel:'chrome',headless:true});try{
const page=await browser.newPage({viewport:{width:1500,height:1100},deviceScaleFactor:2});const errors=[];page.on('pageerror',e=>errors.push(e.message));
const id='00000000-0000-4000-8000-000000000001';
const node=(id,type,props,text='',children=[])=>({id,type,name:id,text,props,children});
const root=node('root','Column',{layout:'absolute',width:393,height:851,background:'#ffffff'},'',[
node('backdrop','Image',{x:0,y:0,width:393,height:851}),node('label','Text',{x:40,y:120,width:220,height:80,fontSize:40,color:'#123456'},'选择文字'),node('rotate','Text',{x:200,y:270,width:100,height:60,fontSize:20,rotation:30},'旋转文字'),node('hidden','Text',{x:40,y:120,width:220,height:80,visible:false},'隐藏')]);
const doc={name:'画布验证',brief:'',tokens:{background:'#fff'},activePage:'home',pages:[{id:'home',name:'首页',root},{id:'detail',name:'详情',root:node('other-root','Column',{width:393,height:851})}]};
await page.route('**/android/api/projects/'+id+'**',async route=>{const path=new URL(route.request().url()).pathname;if(path.endsWith('/frame'))return route.fulfill({status:409,json:{error:'尚无模拟器'}});return route.fulfill({json:{id,name:doc.name,document:doc,revision:1,runtime:{status:'idle'},history:[],currentProject:null}});});
await page.goto(base+'/android?project='+id,{waitUntil:'domcontentloaded'});await page.locator('#live-poster-img').waitFor({state:'visible'});await page.waitForTimeout(300);
await page.evaluate(()=>{setLayout('single');view.k=1;view.tx=100;view.ty=60;applyView();});await page.waitForTimeout(500);
const box=await page.locator('#phone').boundingBox();await page.mouse.click(box.x+box.width*120/393,box.y+box.height*155/851);
assert.equal(await page.evaluate(()=>selected),'label');assert.equal(await page.locator('#selection').isVisible(),true);
const width=await page.locator('#live-poster-img').evaluate(img=>img.naturalWidth);assert.ok(width>=720,'预览分辨率不足：'+width);
await page.mouse.click(box.x+box.width*250/393,box.y+box.height*300/851);assert.equal(await page.evaluate(()=>selected),'rotate');assert.equal(await page.locator('#selection').isVisible(),true);
await page.evaluate(()=>{view.k=1.5;applyView();});await page.waitForTimeout(500);const enlarged=await page.locator('#live-poster-img').evaluate(img=>img.naturalWidth);assert.ok(enlarged>width,'放大后未提升分辨率');
await page.evaluate(()=>setMode('play'));await page.locator('#phone').click({position:{x:50,y:50}});assert.match(await page.locator('#toast').innerText(),/先连接安卓预览/);await page.evaluate(()=>setMode('edit'));
assert.deepEqual(errors,[]);await page.screenshot({path:'/tmp/lucas-preview-verified.png'});console.log(JSON.stringify({selected:'label',width,errors}));
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
