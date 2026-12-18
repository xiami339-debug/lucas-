import {readPrototypeConnections} from './prd.mjs';
import {figmaNative} from './figma-native.mjs';
import {spawn, spawnSync} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const PNG_MAGIC=Buffer.from([137,80,78,71,13,10,26,10]);
const JPEG_MAGIC=Buffer.from([0xff,0xd8,0xff]);
// 画板参考图只需要用于对照/叠加，不必按 1x 原尺寸导出超大 PNG（1080×2340 的 PNG 常达数 MB，
// 经代理下载可能超过 2 分钟）；导出为半尺寸 JPEG 通常只有上百 KB。透明画板退回半尺寸 PNG。
const REFERENCE_SCALE=0.5,REFERENCE_FORMAT='jpg';
export function imageMime(bytes){
  if(bytes.length>=8&&bytes.subarray(0,8).equals(PNG_MAGIC))return 'image/png';
  if(bytes.length>=3&&bytes.subarray(0,3).equals(JPEG_MAGIC))return 'image/jpeg';
  return '';
}
const RETRY_DELAYS=[500,1500];
const RETRY_STATUS=[429,500,502,503,504];
const TRANSIENT_CODES=new Set(['UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','UND_ERR_SOCKET','UND_ERR_CLOSED','UND_ERR_DESTROYED','ECONNRESET','ECONNREFUSED','ETIMEDOUT','ENOTFOUND','EAI_AGAIN','EPIPE','ENETUNREACH','EHOSTUNREACH']);

export function figmaLink(value) {
  const url = new URL(String(value));
  if (url.protocol !== 'https:' || !['figma.com','www.figma.com'].includes(url.hostname)) throw new Error('请使用 Figma Design 文件或画板链接。');
  const match = url.pathname.match(/^\/(?:design|file|proto)\/([a-zA-Z0-9]+)(?:\/|$)/);
  if (!match) throw new Error('请复制 Figma Design 文件或画板链接。');
  return {key:match[1],nodeId:url.searchParams.get('node-id')?.replace(/-/g,':')||null};
}

function abortReason(signal){
  const reason=signal?.reason;
  if(reason instanceof Error)return reason;
  const error=new Error('操作已取消');error.name='AbortError';return error;
}
function finalError(message,status){
  const error=new Error(message);error.final=true;if(status)error.status=status;return error;
}
function causeCode(error){
  return error?.cause?.code||error?.cause?.message||error?.code||error?.message||'未知网络错误';
}
function isTransient(error){
  if(!error)return false;
  if(error.final)return false;
  if(error.name==='SyntaxError')return false;
  if(error.name==='TimeoutError')return true;
  if(error.name==='AbortError')return false;
  if(error.transient)return true;
  if(RETRY_STATUS.includes(error.status))return true;
  if(TRANSIENT_CODES.has(error?.cause?.code)||TRANSIENT_CODES.has(error?.code))return true;
  const message=String(error.message||'');
  return message==='fetch failed'||message==='terminated'||message==='socket hang up'||message==='other side closed'||message==='Load failed';
}
function wait(ms,signal){
  return new Promise((resolve,reject)=>{
    if(signal?.aborted)return reject(abortReason(signal));
    const timer=setTimeout(()=>{cleanup();resolve();},ms);
    function onAbort(){cleanup();reject(abortReason(signal));}
    function cleanup(){clearTimeout(timer);signal?.removeEventListener('abort',onAbort);}
    signal?.addEventListener('abort',onAbort,{once:true});
  });
}

// 本机有 curl 时用它下载 Figma 图片：Node 的 fetch 流式下载经代理明显偏慢，
// 大一点的画板图片经常超过 60 秒；curl 走同样的 HTTPS_PROXY，速度正常且支持超时控制。
const curlAvailable = process.platform!=='win32' && (()=>{
  try{return spawnSync('curl',['--version'],{stdio:'ignore'}).status===0;}catch{return false;}
})();
const CURL_TRANSIENT=new Set([6,7,16,18,28,35,52,56]);
export async function downloadWithCurl(source,{signal,maxBytes=40*1024*1024,timeout=120}={}){
  const dir=await mkdtemp(join(tmpdir(),'vibe-figma-'));
  const file=join(dir,'asset.png');
  try{
    const args=['-sS','-L','--fail','--connect-timeout','15','--max-time',String(timeout),'--max-filesize',String(maxBytes),'-o',file,source];
    const result=await new Promise((resolve,reject)=>{
      let child;
      try{child=spawn('curl',args,{stdio:['ignore','ignore','pipe'],signal});}
      catch(error){reject(error);return;}
      let stderr='';child.stderr.on('data',chunk=>{if(stderr.length<800)stderr+=chunk;});
      child.on('error',reject);
      child.on('close',(code,signalName)=>resolve({code,signalName,stderr}));
    });
    if(signal?.aborted)throw abortReason(signal);
    if(result.code!==0){
      const detail=result.stderr.trim().split('\n').pop()||('');
      if(result.code===63)throw finalError('画板超过 40 MB，请在 Figma 缩小画板后重试。',413);
      const error=new Error(detail||('curl 退出码 '+result.code));
      error.curlCode=result.code;
      error.transient=CURL_TRANSIENT.has(result.code);
      if(result.code===28)error.name='TimeoutError';
      throw error;
    }
    const bytes=await readFile(file);
    if(bytes.length>maxBytes)throw finalError('画板超过 40 MB，请在 Figma 缩小画板后重试。',413);
    const mime=imageMime(bytes);
    if(!mime)throw finalError('导出结果不是 PNG 或 JPEG 图片。');
    return {src:'data:'+mime+';base64,'+bytes.toString('base64')};
  } finally {
    await rm(dir,{recursive:true,force:true}).catch(()=>{});
  }
}

// 一次 curl 进程批量下载多张素材：同一进程内的并行传输共享连接池，TLS 握手只在首批发生一次，
// 后续素材复用连接（实测经代理单次新建连接约 1.5~3 秒，复用后约 0.2 秒）。
// 每一项是否成功、失败原因、文件内容都单独校验，个别失败不影响同批其它素材。
const CURL_MARKER='@@CURL@@';
const CURL_TIMEOUT_CODE=28,CURL_HTTP_ERROR=22,CURL_TOO_LARGE=63;
function curlQuote(value){
  return '"'+String(value).replace(/\\/g,'\\\\').replace(/"/g,'\\"').replace(/\r/g,'\\r').replace(/\n/g,'\\n')+'"';
}
function curlFailure(code,http){
  if(code===CURL_TOO_LARGE)return {error:'素材超过 40 MB，无法导入。',transient:false};
  if(code===CURL_TIMEOUT_CODE)return {error:'下载图片超时或速度过慢',transient:true};
  if(code===CURL_HTTP_ERROR){const status=Number(http)||0;return {error:'下载图片失败'+(status?'（'+status+'）':''),transient:!status||status===408||status===429||status>=500};}
  return {error:'下载图片中断（代码 '+code+'）',transient:true};
}
export async function downloadManyWithCurl(items,{signal,concurrency=8,maxBytes=40*1024*1024,timeout=600,onDone}={}){
  const results=new Map();
  if(!items.length)return results;
  const dir=await mkdtemp(join(tmpdir(),'vibe-figma-batch-'));
  try{
    const jobs=[];
    items.forEach((item,index)=>{
      jobs.push('output = '+curlQuote(join(dir,'a'+index+'.bin')),'url = '+curlQuote(item.url));
    });
    const configPath=join(dir,'jobs.cfg');
    await writeFile(configPath,jobs.join('\n')+'\n');
    const args=['-sS','-L','--fail','--connect-timeout','15','--max-time',String(timeout),'--max-filesize',String(maxBytes),
      '--speed-limit','256','--speed-time','30',
      '--parallel','--parallel-max',String(Math.max(1,Math.min(concurrency,items.length))),
      '--write-out','\n'+CURL_MARKER+'%{urlnum}|%{http_code}|%{exitcode}|%{size_download}|%{errormsg}\n',
      '--config',configPath];
    const child=spawn('curl',args,{stdio:['ignore','pipe','pipe'],signal});
    let stderr='';child.stderr.on('data',chunk=>{if(stderr.length<800)stderr+=chunk;});
    const handlers=[];
    let buffer='';
    child.stdout.on('data',chunk=>{
      buffer+=chunk.toString('utf8');
      let newline;
      while((newline=buffer.indexOf('\n'))>=0){
        const raw=buffer.slice(0,newline).trim();buffer=buffer.slice(newline+1);
        if(!raw.startsWith(CURL_MARKER))continue;
        const match=raw.slice(CURL_MARKER.length).match(/^(\d+)\|(\d*)\|(\d+)\|(\d+)\|(.*)$/);
        if(!match)continue;
        const index=Number(match[1]),item=items[index];
        if(!item||results.has(item.id))continue;
        const http=Number(match[2]||0),code=Number(match[3]);
        handlers.push((async()=>{
          let outcome;
          if(code===0){
            try{
              const bytes=await readFile(join(dir,'a'+index+'.bin'));
              const mime=imageMime(bytes);
              if(bytes.length>maxBytes)outcome={error:'素材超过 40 MB，无法导入。',transient:false};
              else if(!mime)outcome={error:'导出结果不是 PNG 或 JPEG 图片。',transient:false};
              else outcome={src:'data:'+mime+';base64,'+bytes.toString('base64')};
            }catch(error){outcome={error:'下载文件读取失败',transient:true};}
          }else outcome=curlFailure(code,http);
          results.set(item.id,outcome);
          try{onDone?.(item,outcome);}catch(error){console.error('[figma:download]',error?.message||error);}
        })());
      }
    });
    try{
      await new Promise((resolve,reject)=>{
        child.on('error',reject);
        child.on('close',()=>resolve());
      });
    }catch(error){
      if(signal?.aborted)throw abortReason(signal);
      throw error;
    }
    if(signal?.aborted)throw abortReason(signal);
    await Promise.all(handlers);
    if(!results.size&&stderr.trim())console.error('[figma:download-batch]',stderr.trim().split('\n').slice(-2).join(' | '));
    // 进程异常退出时没来得及写结果的条目也按失败上报，避免调用方一直等。
    for(const item of items){
      if(results.has(item.id))continue;
      const outcome={error:'下载被中断'+(stderr.trim()?'（curl 异常退出）':''),transient:true};
      results.set(item.id,outcome);
      try{onDone?.(item,outcome);}catch(error){console.error('[figma:download]',error?.message||error);}
    }
    return results;
  } finally {
    await rm(dir,{recursive:true,force:true}).catch(()=>{});
  }
}

export function createFigmaImporter(fetcher=fetch) {
  // 导入缓存（只在服务进程内有效，不落盘）：
  // - nodeCache：prefetch 批量取回多个画板的节点树，避免每张画板单独请求，60 秒内有效；
  //   节点树体积很大（一个 1080×2340 画板可达几十 MB），必须设上限，否则一次导入几十张会把服务内存撑爆。
  // - resultCache：同一画板且 Figma 文件版本未变时，重新导入直接复用上次结果；
  // - renderCache：预览过的画板导入时复用预览图，不再重复导出根画板，10 分钟内有效。
  const NODE_TTL=10*60*1000,RENDER_TTL=10*60*1000;
  function makeCache(limit,maxBytes){
    const map=new Map();let size=0;
    return {
      get(key){return map.get(key)?.value||null;},
      set(key,value,bytes=0){
        if(map.has(key)){size-=map.get(key).bytes||0;map.delete(key);}
        map.set(key,{value,bytes});size+=bytes;
        while(map.size>limit||(maxBytes&&size>maxBytes)){
          const first=map.keys().next().value,old=map.get(first);size-=old.bytes||0;map.delete(first);
        }
      },
      clear(){map.clear();size=0;}
    };
  }
  const nodeCache=makeCache(16,120*1024*1024);
  const resultCache=makeCache(12,160*1024*1024);
  const renderCache=makeCache(24,96*1024*1024);
  const nativeBytes=native=>{let total=0;const walk=n=>{const src=n?.props?.src;if(typeof src==='string')total+=src.length;for(const child of n?.children||[])walk(child);};walk(native?.root);return total;};
  // 粗估节点树的字符体积（不生成字符串，避免估算本身造成内存峰值），用于给 nodeCache 记账。
  const approxBytes=value=>{
    if(!value||typeof value!=='object')return 0;
    if(Array.isArray(value)){let total=0;for(const item of value)total+=approxBytes(item);return total;}
    let total=0;
    for(const key in value){const item=value[key];total+=key.length+(typeof item==='string'?item.length:item&&typeof item==='object'?approxBytes(item):8);}
    return total;
  };

  // 所有请求都走这里：网络抖动 / 超时 / 5xx / 429 自动重试，最多 3 次；
  // 用户主动停止（外层 signal 中止）立即结束；最终失败时把底层原因（如 ECONNRESET、
  // UND_ERR_CONNECT_TIMEOUT）写进中文提示，便于判断是不是网络或系统代理的问题。
  async function withRetry(task,{signal,label,timeout=45000}={}){
    let lastError;
    for(let attempt=0;attempt<=RETRY_DELAYS.length;attempt++){
      if(signal?.aborted)throw abortReason(signal);
      const timeoutSignal=AbortSignal.timeout(timeout);
      const combined=signal?AbortSignal.any([signal,timeoutSignal]):timeoutSignal;
      try{
        return await task(combined);
      }catch(error){
        if(signal?.aborted)throw abortReason(signal);
        lastError=error;
        if(!isTransient(error)||attempt===RETRY_DELAYS.length)break;
        await wait(RETRY_DELAYS[attempt],signal);
      }
    }
    if(lastError?.final)throw lastError;
    if(lastError?.name==='SyntaxError')throw finalError('Figma 返回的数据不完整，请重试。');
    if(lastError?.name==='TimeoutError')throw finalError('连接 Figma 超时（'+label+'超过 '+Math.round(timeout/1000)+' 秒），请检查网络或系统代理后重试。');
    if(lastError?.status===429)throw finalError('Figma 请求过于频繁，请稍后重试。',429);
    if(lastError?.status)throw finalError('Figma 服务暂时不可用（'+lastError.status+'），请稍后重试。',lastError.status);
    throw finalError('无法连接 Figma 接口（'+label+'）：'+causeCode(lastError)+'。请检查本机网络或系统代理（需能访问 api.figma.com）后重试。');
  }

  async function request(path,token,signal,label='读取 Figma 数据',timeout=60000){
    return withRetry(async combined=>{
      let response;
      try{
        response=await fetcher('https://api.figma.com/v1/'+path,{headers:{'X-Figma-Token':token},signal:combined});
      }catch(error){throw error;}
      if(!response.ok){
        const message=response.status===429?'Figma 请求过于频繁，请稍后重试。':response.status===403||response.status===401?'Figma Token 没有访问该文件的权限，请检查 file_content:read 权限。':'Figma 读取失败（'+response.status+'）。';
        // 429 仍按瞬时错误重试；401/403/404 等权限或地址问题不重试。
        if(RETRY_STATUS.includes(response.status)){const error=new Error(message);error.status=response.status;throw error;}
        throw finalError(message,response.status);
      }
      return response.json();
    },{signal,label,timeout});
  }

  async function list(input) {
    const link=figmaLink(input.url), token=String(input.token||process.env.FIGMA_TOKEN||'').trim();
    if(!token)throw new Error('请填写有 file_content:read 权限的 Figma Token。');
    const data=await request('files/'+link.key,token,undefined,'读取 Figma 文件');
    const frames=[];
    function walk(node,page,insideFrame=false) {
      if(node.visible===false)return;
      if(node.type==='CANVAS')page=node.name;
      const frame=['FRAME','COMPONENT','INSTANCE','COMPONENT_SET'].includes(node.type);
      if(frame&&(!insideFrame||node.id===link.nodeId)){
        const box=node.absoluteBoundingBox;
        if(box?.width>0&&box?.height>0)frames.push({id:node.id,name:node.name,page,width:box.width,height:box.height,selected:node.id===link.nodeId});
      }
      for(const child of node.children||[])walk(child,page,insideFrame||frame);
    }
    walk(data.document,'');
    return {name:data.name,frames};
  }

  async function render(input) {
    const link=figmaLink(input.url),token=String(input.token||process.env.FIGMA_TOKEN||'').trim();
    if(!token)throw new Error('请填写 Figma Token。');
    const id=String(input.id||'');
    if(!/^\d+:\d+$/.test(id))throw new Error('无效画板编号。');
    const cacheKey=link.key+':'+id;
    const cached=renderCache.get(cacheKey);
    if(cached&&Date.now()-cached.at<RENDER_TTL)return {src:cached.src};
    const result=await request('images/'+link.key+'?format='+REFERENCE_FORMAT+'&scale='+REFERENCE_SCALE+'&ids='+encodeURIComponent(id),token,undefined,'导出画板');
    const downloaded=await download(result.images?.[id]);
    renderCache.set(cacheKey,{src:downloaded.src,at:Date.now()},downloaded.src.length);
    return downloaded;
  }

  // 批量预取多张画板的图层节点信息：一次请求取回，供随后并行的 layers() 直接复用。
  async function prefetch(input) {
    const link=figmaLink(input.url),token=String(input.token||process.env.FIGMA_TOKEN||'').trim();
    if(!token)throw new Error('请填写 Figma Token。');
    const ids=(Array.isArray(input.ids)?input.ids:[]).map(String).filter(id=>/^\d+:\d+$/.test(id));
    if(!ids.length)return {count:0};
    // 分小批取回：一次请求 40 张画板的节点树可能有几百 MB，JSON 解析会瞬间吃满内存把服务进程撑退。
    const CHUNK=4;
    let count=0,totalBytes=0;
    for(let start=0;start<ids.length;start+=CHUNK){
      const chunk=ids.slice(start,start+CHUNK);
      const data=await request('files/'+link.key+'/nodes?ids='+encodeURIComponent(chunk.join(',')),token,undefined,'读取画板图层',120000);
      const version=data.version||data.lastModified||'';
      for(const id of chunk){
        const frame=data.nodes?.[id]?.document;
        if(frame?.absoluteBoundingBox){
          const bytes=approxBytes(frame);
          nodeCache.set(link.key+':'+id,{frame,version,fetchedAt:Date.now()},bytes);
          totalBytes+=bytes;count++;
        }
      }
    }
    if(count)console.log('[figma:prefetch]',count,'frames,',Math.round(totalBytes/1048576)+'MB');
    return {count};
  }

  async function download(source,signal) {
    if(!source)throw new Error('该画板无法导出，请检查是否可见。');
    const url=new URL(source);
    const accepted=target=>target.protocol==='https:'&&(target.hostname.endsWith('.amazonaws.com')||target.hostname.endsWith('.figma.com'));
    if(!accepted(url))throw new Error('Figma 返回了无法识别的图片地址。');
    if(curlAvailable&&fetcher===fetch){
      for(let attempt=0;attempt<=RETRY_DELAYS.length;attempt++){
        if(signal?.aborted)throw abortReason(signal);
        try{
          return await downloadWithCurl(url.href,{signal});
        }catch(error){
          if(signal?.aborted)throw abortReason(signal);
          if(error?.final||error?.status&&!RETRY_STATUS.includes(error.status))throw error;
          if(isTransient(error)&&attempt<RETRY_DELAYS.length){await wait(RETRY_DELAYS[attempt],signal);continue;}
          if(error?.name==='TimeoutError')throw finalError('画板已导出，但下载图片超时（单次 120 秒）。请检查网络或系统代理后重试。');
          if(error?.status)throw finalError('下载画板图片失败（'+error.status+'）。',error.status);
          throw finalError('画板已导出，但下载图片中断：'+(error?.message||'网络错误')+'。请检查网络或系统代理后重试。');
        }
      }
    }
    let bytes;
    for(let attempt=0;attempt<=RETRY_DELAYS.length;attempt++){
      if(signal?.aborted)throw abortReason(signal);
      const timeoutSignal=AbortSignal.timeout(120000);
      const combined=signal?AbortSignal.any([signal,timeoutSignal]):timeoutSignal;
      try{
        let destination=url,response;
        for(let redirects=0;redirects<=4;redirects++){
          if(!accepted(destination))throw finalError('图片重定向地址无法识别。');
          response=await fetcher(destination,{signal:combined,redirect:'manual'});
          if(![301,302,303,307,308].includes(response.status))break;
          const location=response.headers.get('location');
          if(!location||redirects===4)throw finalError('图片重定向次数过多。');
          destination=new URL(location,destination);
        }
        if(!response.ok){
          const message='下载画板图片失败（'+response.status+'）。';
          if(RETRY_STATUS.includes(response.status)){const error=new Error(message);error.status=response.status;throw error;}
          throw finalError(message,response.status);
        }
        const chunks=[];let size=0;
        for await(const chunk of response.body){size+=chunk.length;if(size>40*1024*1024)throw finalError('画板超过 40 MB，请在 Figma 缩小画板后重试。');chunks.push(chunk);}
        bytes=Buffer.concat(chunks);
        if(!imageMime(bytes))throw finalError('导出结果不是 PNG 或 JPEG 图片。');
        break;
      }catch(error){
        if(signal?.aborted)throw abortReason(signal);
        if(isTransient(error)&&attempt<RETRY_DELAYS.length){await wait(RETRY_DELAYS[attempt],signal);continue;}
        if(error?.final||error?.status)throw error;
        if(error?.name==='TimeoutError')throw finalError('画板已导出，下载图片超过 120 秒。请检查网络后重试。');
        throw finalError('画板已导出，但下载图片中断：'+causeCode(error)+'。请检查网络或系统代理后重试。');
      }
    }
    return {src:'data:'+imageMime(bytes)+';base64,'+bytes.toString('base64')};
  }

  async function layers(input,{signal,progress=()=>{}}={}){
    const link=figmaLink(input.url),token=String(input.token||process.env.FIGMA_TOKEN||'').trim();
    if(!token)throw new Error('请填写 Figma Token。');
    if(!/^\d+:\d+$/.test(String(input.id)))throw new Error('无效画板编号。');
    const cacheKey=link.key+':'+input.id;
    let entry=nodeCache.get(cacheKey);
    if(!entry||Date.now()-entry.fetchedAt>NODE_TTL){
      progress('正在读取画板图层');
      const data=await request('files/'+link.key+'/nodes?ids='+encodeURIComponent(input.id),token,signal,'读取画板图层');
      const frame=data.nodes?.[input.id]?.document;
      if(!frame?.absoluteBoundingBox)throw new Error('无法读取该画板图层。');
      entry={frame,version:data.version||data.lastModified||'',fetchedAt:Date.now()};
      nodeCache.set(cacheKey,entry,approxBytes(frame));
    }
    const frame=entry.frame;
    // 同一画板且文件版本没变：直接复用上次导入结果（重新导入几乎瞬间完成）。
    const cachedResult=resultCache.get(cacheKey);
    if(cachedResult&&entry.version&&cachedResult.version===entry.version){
      progress('使用上次导入结果');
      return cachedResult.result;
    }
    // 用同一个转换器收集实际需要导出的节点，避免导出无关图层。
    const ids=new Set();
    await figmaNative(frame,async id=>{ids.add(id);return '';});
    const assetIds=[...ids].filter(id=>id!==input.id);
    // 预览过的画板：复用预览图作为画板参考图，不再重复导出根画板。
    const preview=renderCache.get(cacheKey);
    const previewSrc=preview&&Date.now()-preview.at<RENDER_TTL?preview.src:null;
    const exported=new Map(),failed=new Map();
    let downloadKnown=0,downloadDone=0;
    const acceptAsset=(id,src)=>{
      exported.set(id,src);
      // 根画板图一旦下好就缓存：重试失败画板时不必重新导出主图。
      if(id===input.id)renderCache.set(cacheKey,{src,at:Date.now()},src.length);
      downloadDone++;progress('已下载素材 '+downloadDone+'/'+downloadKnown);
    };
    const failAsset=(id,message)=>{
      failed.set(id,message);downloadDone++;
      progress('素材下载失败，已留空占位：'+message);
    };
    // 根画板参考图按半尺寸导出并立即开始，和图层批量导出/下载并行；
    // 有填充色的画板用 JPEG（通常只有上百 KB），透明画板保留 PNG 以免透明区域被填成底色。
    const hasVisibleFill=(frame.fills||[]).some(paint=>paint.visible!==false&&(paint.opacity??1)>0);
    const referenceFormat=hasVisibleFill?REFERENCE_FORMAT:'png';
    downloadKnown++;
    const rootTask=(async()=>{
      if(previewSrc)return previewSrc;
      let result;
      try{
        result=await request('images/'+link.key+'?format='+referenceFormat+'&scale='+REFERENCE_SCALE+'&ids='+encodeURIComponent(input.id),token,signal,'导出画板参考图');
      }catch(error){
        if(signal?.aborted)throw abortReason(signal);
        throw new Error('画板主图导出失败（'+(error?.message||'Figma 请求失败')+'）。已导出的图层已缓存，直接重试即可。');
      }
      const url=result.images?.[input.id];
      if(!url){const reason=result.err||'Figma 没有返回画板图片';throw new Error('Figma 无法导出这张画板（'+reason+'），请检查画板是否可见后重试。');}
      try{return (await download(url,signal)).src;}
      catch(error){
        if(signal?.aborted)throw abortReason(signal);
        throw new Error('画板主图下载失败（'+(error?.message||'网络错误')+'）。已导出的图层已缓存，直接重试即可。');
      }
    })().then(src=>{acceptAsset(input.id,src);return src;});
    // 提前失败时先挂一个空的 catch，避免在其它图层还在导出时触发未处理拒绝；最终仍会 await 抛出。
    rootTask.catch(()=>{});

    // 批量渲染：每批 24 个节点、2 批同时导出；某节点在批量请求里因渲染超时被 Figma 返回 null 时，
    // 缺失节点再按每批 8 个重试，仍拿不到就记录原因、该图层留空占位，不中断整张画板。
    const BATCH=24,BATCH_CONCURRENCY=2,RETRY_BATCH=8;
    const exportBatch=async batch=>{
      const result=await request('images/'+link.key+'?format=png&scale=1&ids='+encodeURIComponent(batch.join(',')),token,signal,'导出图层素材');
      const urls=new Map(),missing=[];
      for(const id of batch){
        if(result.images?.[id])urls.set(id,result.images[id]);
        else{missing.push(id);if(result.err)console.error('[figma:images]',id,result.err);}
      }
      return {urls,missing,err:result.err};
    };
    const transientFailures=[];
    const downloadEntries=async entries=>{
      if(!entries.length)return;
      downloadKnown+=entries.length;
      if(curlAvailable&&fetcher===fetch){
        // 一批素材交给一个 curl 进程并行下载：进程内复用连接，避免每张图都重新握手 TLS。
        const retryable=[];
        await downloadManyWithCurl(entries,{signal,concurrency:8,onDone:(item,outcome)=>{
          if(outcome.src)acceptAsset(item.id,outcome.src);
          else if(outcome.transient)retryable.push(item);
          else failAsset(item.id,outcome.error);
        }});
        for(const item of retryable)transientFailures.push(item);
        return;
      }
      // 没有本机 curl 时退回 fetch 逐项下载（仍带自动重试）。
      let cursor=0;
      await Promise.all(Array.from({length:Math.min(8,entries.length)},async()=>{
        while(cursor<entries.length){
          if(signal?.aborted)throw abortReason(signal);
          const item=entries[cursor++];
          try{acceptAsset(item.id,(await download(item.url,signal)).src);}
          catch(error){
            if(signal?.aborted)throw abortReason(signal);
            if(error?.name==='AbortError')throw error;
            failAsset(item.id,error?.message||'下载失败');
          }
        }
      }));
    };
    const batches=[];
    for(let start=0;start<assetIds.length;start+=BATCH)batches.push(assetIds.slice(start,start+BATCH));
    let batchCursor=0,finishedBatches=0;
    const exportWorker=async()=>{
      while(batchCursor<batches.length){
        if(signal?.aborted)throw abortReason(signal);
        const batch=batches[batchCursor++];
        progress('已读取图层，正在批量导出素材 '+Math.min((finishedBatches+1)*BATCH,assetIds.length)+'/'+assetIds.length);
        let outcome;
        try{
          outcome=await exportBatch(batch);
        }catch(error){
          if(signal?.aborted)throw abortReason(signal);
          if(error?.name==='AbortError')throw error;
          // 单批导出失败（如 Figma 对这批素材持续超时/限流）不拖垮整张画板：先把这批记为缺失，
          // 统一在缺失重试阶段再试一次；根画板仍拿不到时才会报错。
          outcome={urls:new Map(),missing:batch.slice(),err:error?.message||'导出失败'};
        }
        const urls=new Map(outcome.urls),missing=outcome.missing;
        for(let i=0;i<missing.length;i+=RETRY_BATCH){
          if(signal?.aborted)throw abortReason(signal);
          const group=missing.slice(i,i+RETRY_BATCH);
          progress('正在重试 '+group.length+' 个图层（本张待重试 '+Math.max(0,missing.length-i)+' 个）');
          try{
            const retried=await exportBatch(group);
            for(const [id,url] of retried.urls)urls.set(id,url);
            for(const id of retried.missing)failed.set(id,retried.err||outcome.err||'Figma 返回空结果');
          }catch(error){
            if(signal?.aborted)throw abortReason(signal);
            if(error?.name==='AbortError')throw error;
            for(const id of group)failed.set(id,error?.message||outcome.err||'导出失败');
          }
        }
        finishedBatches++;
        // 每批素材一拿到地址就立刻开始下载：上一批下载和下一批导出同时进行，不再等全部导出完才下载。
        await downloadEntries([...urls].map(([id,url])=>({id,url})));
      }
    };
    await Promise.all(Array.from({length:Math.min(BATCH_CONCURRENCY,Math.max(1,batches.length))},exportWorker));
    if(transientFailures.length){
      progress('正在重试 '+transientFailures.length+' 个失败素材');
      await wait(400,signal).catch(()=>{throw abortReason(signal);});
      await downloadManyWithCurl(transientFailures,{signal,concurrency:8,onDone:(item,outcome)=>{
        if(outcome.src)acceptAsset(item.id,outcome.src);
        else failAsset(item.id,outcome.error||'下载失败');
      }});
    }
    const rootSrc=await rootTask;
    if(signal?.aborted)throw abortReason(signal);
    progress('素材已转换，正在生成原生安卓图层');
    const native=await figmaNative(frame,async id=>exported.get(id)||undefined);
    if(failed.size)native.warnings.push(failed.size+' 个图层 Figma 无法单独导出，已留空占位（'+[...failed.keys()].slice(0,5).join('、')+(failed.size>5?' 等':'')+'）。');
    if(signal?.aborted)throw abortReason(signal);
    const result={native,src:exported.get(input.id)||rootSrc,prototype:readPrototypeConnections(frame)};
    if(entry.version)resultCache.set(cacheKey,{version:entry.version,result},nativeBytes(native));
    if(result.src)renderCache.set(cacheKey,{src:result.src,at:Date.now()},result.src.length);
    return result;
  }
  return {list,render,layers,prefetch};
}
