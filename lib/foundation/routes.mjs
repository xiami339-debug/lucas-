// 地基模式 · 本地接口
//
// 作用：让编辑器能把「公司给的 Android 工程」当成画布来装修。
// 只做四件事：识别工程、列出页面、读出真实节点、把改动写回真实代码。
// 不接管工作台原有的项目存储，也不改原有任何路由。

import fs from 'node:fs';
import path from 'node:path';
import { analyzeProject, openPage, setProp, applyEdit, getAdapter, listAdapters, findNode } from '../parser/index.mjs';
import { readText } from '../parser/fs-utils.mjs';

const maxBody = 4 * 1024 * 1024;

// 工程扫描有 IO 开销，按目录 + 修改时间缓存 20 秒
const cache = new Map();

function cacheKey(dir, adapter) {
  let stamp = 0;
  try {
    stamp = fs.statSync(dir).mtimeMs;
  } catch {
    stamp = 0;
  }
  return dir + '|' + (adapter || 'auto') + '|' + stamp;
}

function resolveDir(input) {
  const raw = String(input || '').trim();
  if (!raw) throw new Error('请先选择一个工程目录。');
  const expanded = raw.startsWith('~') ? path.join(process.env.HOME || '', raw.slice(1)) : raw;
  const dir = path.resolve(expanded);
  let st;
  try {
    st = fs.statSync(dir);
  } catch {
    throw new Error('这个目录不存在：' + dir);
  }
  if (!st.isDirectory()) throw new Error('这不是一个文件夹：' + dir);
  return dir;
}

function analysis(dir, adapter) {
  const key = cacheKey(dir, adapter);
  const hit = cache.get(key);
  if (hit) return hit;
  const result = analyzeProject(dir, adapter ? { adapter } : {});
  if (result.ok) cache.set(key, result);
  return result;
}

function requireAnalysis(dir, adapter) {
  const result = analysis(dir, adapter);
  if (!result.ok) throw new Error(result.error);
  return result;
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBody) {
        reject(new Error('请求过大'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('请求内容不是合法 JSON'));
      }
    });
    request.on('error', reject);
  });
}

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

// 把节点树精简成前端够用的形状（去掉 spans 之外的大字段，保留可写属性清单）
function slim(node, writable) {
  const props = {};
  for (const [k, v] of Object.entries(node.props || {})) props[k] = v;
  const canWrite = {};
  for (const p of writable) canWrite[p] = Boolean(node.spans && node.spans[p]);
  return {
    id: node.id,
    type: node.type,
    name: node.name,
    text: node.text,
    props,
    writable: canWrite,
    line: node.source ? node.source.line : 0,
    children: (node.children || []).map((c) => slim(c, writable)),
  };
}

function flat(root, writable) {
  const rows = [];
  const visit = (node, depth) => {
    const canWrite = {};
    for (const p of writable) canWrite[p] = Boolean(node.spans && node.spans[p]);
    rows.push({
      id: node.id,
      type: node.type,
      name: node.name,
      text: node.text,
      depth,
      line: node.source ? node.source.line : 0,
      hasChildren: (node.children || []).length > 0,
      writable: canWrite,
    });
    for (const c of node.children || []) visit(c, depth + 1);
  };
  visit(root, 0);
  return rows;
}

function snippetOf(file, line, radius = 2) {
  const src = readText(file);
  const lines = src.split('\n');
  const from = Math.max(0, line - 1 - radius);
  const to = Math.min(lines.length, line + radius);
  return {
    file,
    line,
    lines: lines.slice(from, to).map((text, i) => ({ no: from + i + 1, text: text.slice(0, 240) })),
  };
}

export function createFoundationRoutes({ session }) {
  return {
    // 返回 true 表示这个请求已经被地基模式接管
    async handle(request, response, url) {
      if (!url.pathname.startsWith('/fd/')) return false;

      const method = request.method || 'GET';
      const route = url.pathname.slice(4);

      if (method === 'GET' && route === 'adapters') {
        json(response, 200, { adapters: listAdapters() });
        return true;
      }

      if (method !== 'POST') {
        json(response, 405, { error: '只接受 POST' });
        return true;
      }

      if (request.headers['x-workbench-session'] !== session) {
        json(response, 403, { error: '工作台已重启，请刷新页面。' });
        return true;
      }

      try {
        const body = await readBody(request);
        const dir = resolveDir(body.dir);
        const adapter = body.adapter ? String(body.adapter) : null;

        if (route === 'open') {
          const result = analysis(dir, adapter);
          if (!result.ok) {
            json(response, 200, { ok: false, error: result.error, dir, scores: result.scores });
            return true;
          }
          const impl = getAdapter(result.adapter);
          json(response, 200, {
            ok: true,
            dir,
            adapter: result.adapter,
            label: result.label,
            detectedBy: result.detectedBy,
            scores: result.scores,
            pages: result.pages,
            stats: result.stats,
            capabilities: impl.capabilities,
            packageName: guessPackage(dir),
          });
          return true;
        }

        if (route === 'page') {
          const result = requireAnalysis(dir, adapter);
          const impl = getAdapter(result.adapter);
          const pageId = body.page ? String(body.page) : null;
          const session2 = openPage(dir, pageId, { adapter: result.adapter });
          const writable = impl.capabilities.write || [];
          json(response, 200, {
            ok: true,
            adapter: result.adapter,
            label: result.label,
            capabilities: impl.capabilities,
            page: {
              id: session2.page.id,
              name: session2.page.name,
              file: session2.page.file,
              rel: session2.page.rel || session2.page.file,
              entry: Boolean(session2.page.entry),
            },
            nodeCount: session2.nodeCount,
            layers: flat(session2.root, writable),
            tree: slim(session2.root, writable),
          });
          return true;
        }

        if (route === 'set') {
          const result = requireAnalysis(dir, adapter);
          const nodeId = String(body.nodeId || '');
          const prop = String(body.prop || '');
          const value = body.value;
          const computed = setProp({ dir, pageId: body.page || null, nodeId, prop, value, adapter: result.adapter });
          const done = applyEdit(dir, computed.edit, { backup: true });
          json(response, 200, {
            ok: true,
            changed: done.changed,
            file: done.file,
            backup: done.backup,
            nodeId,
            prop,
            from: computed.edit.from,
            to: computed.edit.replacement,
            preview: computed.edit.preview,
            reason: done.reason || null,
          });
          return true;
        }

        if (route === 'source') {
          const result = requireAnalysis(dir, adapter);
          const session2 = openPage(dir, body.page ? String(body.page) : null, { adapter: result.adapter });
          const node = findNode(session2.root, String(body.nodeId || ''));
          if (!node) throw new Error('找不到这个元素');
          const data = snippetOf(node.source.file, node.source.line, Number(body.radius || 3));
          json(response, 200, {
            ok: true,
            ...data,
            rel: path.relative(dir, node.source.file),
            nodeId: node.id,
            type: node.type,
          });
          return true;
        }

        json(response, 404, { error: '没有这个接口：' + route });
        return true;
      } catch (error) {
        json(response, 200, { ok: false, error: error.message || String(error) });
        return true;
      }
    },
  };
}

function guessPackage(dir) {
  try {
    const probe = path.join(dir, 'app', 'build.gradle.kts');
    const alt = path.join(dir, 'app', 'build.gradle');
    const file = fs.existsSync(probe) ? probe : fs.existsSync(alt) ? alt : null;
    if (!file) return null;
    const src = fs.readFileSync(file, 'utf8');
    const m = /applicationId\s*=?\s*["']([^"']+)["']/.exec(src) || /namespace\s*=?\s*["']([^"']+)["']/.exec(src);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}
