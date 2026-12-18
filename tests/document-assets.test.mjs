import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createDocumentAssets} from '../lib/document-assets.mjs';

test('素材去重、重启恢复和浏览器引用往返保持页面数据及交互',async()=>{
 const root=await mkdtemp(join(tmpdir(),'lucas-assets-test.'));
 try{
  const a='data:image/png;base64,AAAA',b='data:image/jpeg;base64,BBBB';
  const doc={pages:[{root:{props:{src:a},action:{type:'navigate',target:'detail'}}},{root:{props:{src:a}}}],reference:b};
  const assets=createDocumentAssets(root,'session');
  const packed=await assets.pack(doc);
  assert.ok(JSON.stringify(packed).length<1000);
  assert.equal((await readdir(root)).length,2);
  const restarted=createDocumentAssets(root,'new-session');
  assert.deepEqual(restarted.hydrate(packed),doc);
  const view=restarted.view(packed);
  assert.match(view.pages[0].root.props.src,/\/android\/api\/assets\/[a-f0-9]{64}\?session=new-session/);
  assert.deepEqual(restarted.hydrate(view),doc);
  assert.deepEqual(doc.pages[0].root.action,{type:'navigate',target:'detail'});
 }finally{await rm(root,{recursive:true,force:true});}
});
