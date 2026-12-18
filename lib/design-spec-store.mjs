import { readFile, writeFile, mkdir, rm, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { readZip } from './zip-read.mjs';
import { designSpecNative, effectiveNodeCount } from './design-spec.mjs';
import { evaluateInChrome } from './chrome-evaluate.mjs';

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
const CHROME_CANDIDATES = [
  process.env.VIBE_CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

const safeRelative = path => typeof path === 'string' && path.length <= 300 && !path.startsWith('/') && !path.split('/').includes('..');

export function normalizeScreenName(name) {
  return String(name || '').toLowerCase().replace(/×/g, 'x').replace(/[\s_\-·.()（）]+/g, '');
}
function coreScreenName(name) {
  return normalizeScreenName(name)
    .replace(/^\d+/, '')
    .replace(/\d+x\d+/g, '')
    .replace(/切图净化版|切图|净化/g, '');
}

// 按画板名匹配规范里的画板：先全名归一化精确匹配，再放宽到去掉序号、尺寸与「切图净化版」后的核心名。
// 同名画板（Figma 里的多个变体）取有效节点最多的一份。
export function matchDesignSpecScreen(spec, pageName, source = {}) {
  const nodeId=source.nodeId||source.screenId;
  if(nodeId){
    if(source.fileKey&&spec?.meta?.file?.key&&source.fileKey!==spec.meta.file.key)return null;
    const matches=(spec.screens||[]).filter(screen=>(screen.source?.nodeId||screen.id)===nodeId&&
      (!source.pageId||(screen.source?.pageId||screen.pageId)===source.pageId));
    return matches.length===1?matches[0]:null;
  }
  const screens = Array.isArray(spec?.screens) ? spec.screens : [];
  if (!screens.length || !pageName) return null;
  const key = normalizeScreenName(pageName);
  if (!key) return null;
  const exact = screens.filter(screen => normalizeScreenName(screen.name) === key);
  if (exact.length) return exact.length===1?exact[0]:null;
  const core = coreScreenName(pageName);
  if (!core) return null;
  const loose = screens.filter(screen => coreScreenName(screen.name) === core);
  if (loose.length) return loose.length===1?loose[0]:null;
  return null;
}

async function findChrome(preferred) {
  for (const path of [preferred, ...CHROME_CANDIDATES]) {
    if (path && existsSync(path)) return path;
  }
  return null;
}

// 用无头 Chrome 把一批 SVG 一次性栅格化成 PNG（每个图标独立 canvas），返回 file → {png,width,height}。
async function rasterizeIcons(items, chrome) {
  const result = new Map();
  if (!items.length) return { result, failure: '' };
  const bin = await findChrome(chrome);
  if (!bin) return { result, failure: '本机没有找到 Chrome，SVG 图标无法转成 PNG' };
  try {
    const payload = items.map(item => ({ f: item.file, u: item.src || 'data:image/svg+xml;base64,' + Buffer.from(item.svg, 'utf8').toString('base64'), crop:item.crop, width:item.width,height:item.height }));
    const expression = `(async()=>{ const items=${JSON.stringify(payload)}; const out={}; for(const it of items){ try{ const img=new Image(); img.src=it.u; await img.decode(); if(!img.naturalWidth||!img.naturalHeight) throw new Error('空图片'); const maxDim=Math.max(it.width||img.naturalWidth,it.height||img.naturalHeight); let scale=Math.min(6,Math.max(1.5,160/maxDim)); scale=Math.min(scale,1024/maxDim); const c=document.createElement('canvas'); c.width=Math.max(1,Math.round((it.width||img.naturalWidth)*scale)); c.height=Math.max(1,Math.round((it.height||img.naturalHeight)*scale)); const ctx=c.getContext('2d'); if(it.crop){
 const [[a,b,tx],[d,e,ty]]=it.crop,det=a*e-b*d;
 if(!Number.isFinite(det)||Math.abs(det)<1e-10)throw new Error('无效裁切矩阵');
 ctx.setTransform(c.width*e/det,-c.height*d/det,-c.width*b/det,c.height*a/det,c.width*(b*ty-e*tx)/det,c.height*(d*tx-a*ty)/det);
 ctx.drawImage(img,0,0,1,1);
 }else ctx.drawImage(img,0,0,c.width,c.height); out[it.f]={w:img.naturalWidth,h:img.naturalHeight,png:c.toDataURL('image/png')}; }catch(e){ out[it.f]={error:String((e&&e.message)||e)}; } } return out; })()`;
    const data = await evaluateInChrome(bin, expression);
    const failures = [];
    for (const item of items) {
      const entry = data[item.file];
      if (typeof entry?.png === 'string' && entry.png.startsWith('data:image/png;base64,')) {
        result.set(item.file, { png: Buffer.from(entry.png.slice(22), 'base64'), width: entry.w, height: entry.h });
      } else failures.push((item.node?.name || item.file) + '：' + (entry?.error || '没有返回图片'));
    }
    if (failures.length) return { result, failure: failures.slice(0, 3).join('；') };
  } catch (error) {
    return { result, failure: '图片转换失败：' + String(error?.message || error).slice(0, 160) };
  }
  return { result, failure: '' };
}

export function createDesignSpecStore({ dataDir, chrome = '' }) {
  const root = join(dataDir, 'design-specs');
  const activeDir = join(root, 'active');
  let state = null;
  let loading = null;
  let mutex = Promise.resolve();
  const withLock = fn => {
    const run = mutex.then(fn, fn);
    mutex = run.then(() => {}, () => {});
    return run;
  };

  async function loadActive() {
    if (state) return state;
    if (loading) return loading;
    loading = (async () => {
      try {
        const meta = JSON.parse(await readFile(join(activeDir, 'meta.json'), 'utf8'));
        const spec = JSON.parse(await readFile(join(activeDir, 'spec.json'), 'utf8'));
        let index = { images: {}, icons: {} };
        try { index = JSON.parse(await readFile(join(activeDir, 'assets-index.json'), 'utf8')); } catch {}
        state = { meta, spec, index, dir: activeDir };
        return state;
      } catch {
        return null;
      } finally {
        loading = null;
      }
    })();
    return loading;
  }

  const publicMeta = meta => ({
    id: meta.id, name: meta.name, exportedAt: meta.exportedAt, importedAt: meta.importedAt,
    screenCount: meta.screenCount, stats: meta.stats, warnings: meta.warnings, screens: meta.screens,
  });

  async function importZip(buffer) {
    return withLock(async () => {
      if (!Buffer.isBuffer(buffer) || buffer.length < 64) throw new Error('请选择由 Figma「设计规范」导出的 zip 压缩包。');
      if (buffer.length > 500 * 1024 * 1024) throw new Error('规范包过大（上限 500 MB），请减少导出画板后重试。');
      const files = readZip(buffer);
      let specEntry = files.get('design-spec.json');
      if (!specEntry) {
        for (const [name, content] of files) if (name.endsWith('/design-spec.json')) { specEntry = content; break; }
      }
      if (!specEntry) throw new Error('压缩包里没有 design-spec.json，请用 Figma 的「设计规范」导出。');
      if (specEntry.length > 128 * 1024 * 1024) throw new Error('design-spec.json 过大。');
      let spec;
      try { spec = JSON.parse(specEntry.toString('utf8')); } catch { throw new Error('design-spec.json 不是有效的 JSON。'); }
      if (!String(spec?.meta?.schema || '').startsWith('design-spec/')) throw new Error('不是工作台支持的设计规范包（缺少 design-spec 标识）。');
      const rawScreens = (Array.isArray(spec.screens) ? spec.screens : [])
        .filter(screen => screen && typeof screen === 'object' && Number(screen.width) > 0 && Number(screen.height) > 0);
      if (!rawScreens.length) throw new Error('规范包里没有可还原的画板。');
      if (rawScreens.length > 200) throw new Error('规范包画板过多（上限 200 个），请减少导出范围。');

      const iconFiles = new Set(), imageFiles = new Set();
      const collect = node => {
        if (!node || typeof node !== 'object') return;
        if (node.iconFile) iconFiles.add(String(node.iconFile));
        for (const fill of Array.isArray(node.fills) ? node.fills : []) if (fill?.imageFile) imageFiles.add(String(fill.imageFile));
        for (const child of Array.isArray(node.children) ? node.children : []) collect(child);
      };
      for (const screen of rawScreens) {
        for (const fill of Array.isArray(screen.fills) ? screen.fills : []) if (fill?.imageFile) imageFiles.add(String(fill.imageFile));
        collect(screen);
      }

      await mkdir(root, { recursive: true });
      const tmp = join(root, 'active.tmp-' + randomUUID());
      await mkdir(join(tmp, 'images'), { recursive: true });
      await mkdir(join(tmp, 'icons'), { recursive: true });
      const notes = [];
      const index = { images: {}, icons: {} };
      try {
        // 图片素材：只落盘被画板引用的位图。
        let imageBytes = 0, imageSeq = 0, missingImages = 0, unsupportedImages = 0;
        for (const file of imageFiles) {
          const bufferData = safeRelative(file) ? files.get(file) : null;
          if (!bufferData) { missingImages++; continue; }
          const ext = file.split('.').pop().toLowerCase();
          const mime = MIME[ext];
          if (!mime) { unsupportedImages++; continue; }
          if (bufferData.length > 80 * 1024 * 1024 || imageBytes + bufferData.length > 400 * 1024 * 1024) { notes.push('部分图片素材过大，已跳过：' + file); continue; }
          const stored = `images/${imageSeq++}.${ext === 'jpeg' ? 'jpg' : ext}`;
          await writeFile(join(tmp, stored), bufferData);
          imageBytes += bufferData.length;
          index.images[file] = { stored, mime };
        }
        if (missingImages) notes.push(`规范包里缺少 ${missingImages} 张引用的图片素材。`);
        if (unsupportedImages) notes.push(`${unsupportedImages} 张图片格式不支持（只支持 PNG/JPEG/WebP），对应图片会显示灰底占位。`);

        // Bake each crop into its own PNG so previews and exported APKs use identical pixels.
        const crops=[];
        function collectCrops(node){
          for(const fill of node.fills||[]){
            if(fill.scaleMode!=='CROP'||!fill.imageTransform||!fill.imageFile)continue;
            const matrix=fill.imageTransform;
            if(!Array.isArray(matrix)||matrix.length!==2||!matrix.every(row=>Array.isArray(row)&&row.length===3&&row.every(Number.isFinite)))throw new Error('图片裁切矩阵无效：'+node.name);
            const entry=index.images[fill.imageFile];
            if(!entry)continue;
            crops.push({file:'crop-'+crops.length,src:'data:'+entry.mime+';base64,'+files.get(fill.imageFile).toString('base64'),
              crop:matrix,width:Number(node.width)||1,height:Number(node.height)||1,fill,node});
          }
          for(const child of node.children||[])collectCrops(child);
        }
        rawScreens.forEach(collectCrops);
        if(crops.length){
          const {result,failure}=await rasterizeIcons(crops,chrome);
          if(failure)throw new Error('图片裁切处理失败：'+failure);
          for(const crop of crops){
            const converted=result.get(crop.file);
            if(!converted)throw new Error('图片裁切处理失败：'+crop.node.name);
            const stored='images/'+crop.file+'.png';
            await writeFile(join(tmp,stored),converted.png);
            index.images[stored]={stored,mime:'image/png'};
            crop.fill.originalImageFile=crop.fill.imageFile;
            crop.fill.imageFile=stored;
            crop.fill.scaleMode='FIT';
            crop.fill.cropBaked=true;
          }
        }

        // 图标素材：SVG → PNG。
        const svgIcons = [];
        for (const file of iconFiles) {
          const bufferData = safeRelative(file) ? files.get(file) : null;
          if (!bufferData) { notes.push('缺少图标素材：' + file); continue; }
          if (bufferData.length > 4 * 1024 * 1024) { notes.push('图标过大已跳过：' + file); continue; }
          svgIcons.push({ file, svg: bufferData.toString('utf8') });
        }
        const { result: rasterized, failure } = svgIcons.length ? await rasterizeIcons(svgIcons, chrome) : { result: new Map(), failure: '' };
        if (failure) notes.push(failure + '，对应图标会显示灰底占位。');
        let iconSeq = 0, failedIcons = 0;
        for (const item of svgIcons) {
          const converted = rasterized.get(item.file);
          if (!converted) { failedIcons++; continue; }
          const stored = `icons/${iconSeq++}.png`;
          await writeFile(join(tmp, stored), converted.png);
          index.icons[item.file] = { stored, width: converted.width, height: converted.height };
        }
        if (failedIcons) notes.push(`${failedIcons} 个 SVG 图标转 PNG 失败，对应图标会显示灰底占位。`);

        await writeFile(join(tmp, 'spec.json'), JSON.stringify(spec));
        await writeFile(join(tmp, 'assets-index.json'), JSON.stringify(index));
        const meta = {
          id: randomUUID(),
          name: String(spec.meta?.file?.name || '设计规范').slice(0, 60),
          exportedAt: String(spec.meta?.exportedAt || ''),
          schema: String(spec.meta?.schema || ''),
          importedAt: new Date().toISOString(),
          screenCount: rawScreens.length,
          screens: rawScreens.map(screen => ({
            id: String(screen.id || ''),
            name: String(screen.name || '画板').slice(0, 80),
            width: Math.round(Number(screen.width) || 0),
            height: Math.round(Number(screen.height) || 0),
            page: String(screen.page || ''),
            pageId:screen.source?.pageId||screen.pageId||'',fileKey:screen.source?.fileKey||spec.meta?.file?.key||'',
            nodes: effectiveNodeCount(screen),
          })),
          stats: {
            images: Object.keys(index.images).length,
            icons: Object.keys(index.icons).length,
            iconTotal: iconFiles.size,
          },
          warnings: notes,
        };
        await writeFile(join(tmp, 'meta.json'), JSON.stringify(meta));
        // 原子替换：把旧 active 重命名成带时间戳的归档目录（不递归删除，避免触发批量删除保护）；
        // 归档目录不参与匹配，仅作历史留存，可在磁盘紧张时手工清理。
        if (existsSync(activeDir)) {
          const archive = join(root, 'active.old-' + Date.now().toString(36));
          await rename(activeDir, archive);
        }
        await rename(tmp, activeDir);
        state = { meta, spec, index, dir: activeDir };
        return publicMeta(meta);
      } catch (error) {
        await rm(tmp, { recursive: true, force: true }).catch(() => {});
        throw error;
      }
    });
  }

  async function assetsForScreen(screen, active) {
    const assetMap = {};
    const iconSet = new Set(), imageSet = new Set();
    const collect = node => {
      if (!node || typeof node !== 'object') return;
      if (node.iconFile) iconSet.add(String(node.iconFile));
      for (const fill of Array.isArray(node.fills) ? node.fills : []) if (fill?.imageFile) imageSet.add(String(fill.imageFile));
      for (const child of Array.isArray(node.children) ? node.children : []) collect(child);
    };
    for (const fill of Array.isArray(screen.fills) ? screen.fills : []) if (fill?.imageFile) imageSet.add(String(fill.imageFile));
    collect(screen);
    for (const file of imageSet) {
      const entry = active.index.images?.[file];
      if (!entry) continue;
      try {
        const bytes = await readFile(join(active.dir, entry.stored));
        assetMap[file] = `data:${entry.mime};base64,${bytes.toString('base64')}`;
      } catch {}
    }
    for (const file of iconSet) {
      const entry = active.index.icons?.[file];
      if (!entry) continue;
      try {
        const bytes = await readFile(join(active.dir, entry.stored));
        assetMap[file] = { src: `data:image/png;base64,${bytes.toString('base64')}`, width: entry.width, height: entry.height };
      } catch {}
    }
    return assetMap;
  }

  // 页面名命中规范画板时返回可直接合并的原生页面数据；未命中返回 null，继续走原来的 Figma / AI 流程。
  async function nativeForPage(pageName, source = {}) {
    const active = await loadActive();
    if (!active) return null;
    const screen = matchDesignSpecScreen(active.spec, pageName, source);
    if (!screen) return null;
    const assets = await assetsForScreen(screen, active);
    const native = designSpecNative(active.spec, screen, assets, { idPrefix: 'ds-' });
    return {
      ...native,
      matchedName: String(screen.name || ''),
      spec: {
        id: active.meta.id,
        name: active.meta.name,
        exportedAt: active.meta.exportedAt,
        screenId: String(screen.id || ''),
        screenName: String(screen.name || ''),
        pageId:screen.source?.pageId||screen.pageId||'',fileKey:screen.source?.fileKey||active.spec.meta?.file?.key||'',
      },
    };
  }

  async function status() {
    const active = await loadActive();
    return active ? { present: true, ...publicMeta(active.meta) } : { present: false };
  }

  async function clear() {
    return withLock(async () => {
      // 用重命名归档代替递归删除，避免触发批量删除保护；归档目录不参与匹配。
      if (existsSync(activeDir)) {
        const archive = join(root, 'active.cleared-' + Date.now().toString(36));
        await rename(activeDir, archive);
      }
      state = null;
      return { present: false };
    });
  }

  return { importZip, nativeForPage, status, clear, matchDesignSpecScreen };
}
