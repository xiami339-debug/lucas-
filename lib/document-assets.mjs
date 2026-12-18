import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export function createDocumentAssets(root, session) {
  const values=new Map(), hashes=new Map(), pending=new Map();
  function register(value){
    let hash=hashes.get(value);
    if(!hash){
      hash=createHash('sha256').update(value).digest('hex');
      hashes.set(value,hash);values.set(hash,value);
    }
    return hash;
  }
  function hashOf(value){
    return value.match(/^workbench-asset:([a-f0-9]{64})$/)?.[1]||
      value.match(/^\/android\/api\/assets\/([a-f0-9]{64})(?:\?session=[^&]*)?$/)?.[1];
  }
  function map(value,visit){
    if(typeof value==='string')return visit(value);
    if(Array.isArray(value))return value.map(item=>map(item,visit));
    if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,map(item,visit)]));
    return value;
  }
  function get(hash){
    if(!values.has(hash))values.set(hash,readFileSync(join(root,hash),'utf8'));
    return values.get(hash);
  }
  function hydrate(value){
    return map(value,text=>{const hash=hashOf(text);return hash?get(hash):text;});
  }
  function view(value){
    return map(value,text=>{
      const hash=text.startsWith('data:image/')?register(text):hashOf(text);
      return hash?'/android/api/assets/'+hash+'?session='+encodeURIComponent(session):text;
    });
  }
  async function pack(value){
    const result=map(value,text=>{
      if(!text.startsWith('data:image/'))return text;
      const hash=register(text);
      if(!pending.has(hash))pending.set(hash,mkdir(root,{recursive:true}).then(()=>writeFile(join(root,hash),text,{flag:'wx'})).catch(error=>{if(error.code!=='EEXIST'){pending.delete(hash);throw error;}}));
      return 'workbench-asset:'+hash;
    });
    await Promise.all(pending.values());
    return result;
  }
  return {pack,hydrate,view,get};
}
