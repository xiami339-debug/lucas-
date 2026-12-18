import fs from 'node:fs';
import path from 'node:path';

const SKIP_DIRS = new Set([
  'build', '.git', '.gradle', 'node_modules', '.idea', 'out', '.vibe-backup',
  '.cxx', 'intermediates', 'generated', 'Pods', '.dart_tool',
]);

export function walkFiles(dir, filter, out = [], base = dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') && entry.name !== '.') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkFiles(full, filter, out, base);
    } else if (entry.isFile() && filter(full)) {
      out.push({ abs: full, rel: path.relative(base, full) });
    }
  }
  return out;
}

export function findFiles(dir, extensions) {
  const exts = extensions.map((e) => e.toLowerCase());
  return walkFiles(dir, (f) => exts.some((e) => f.toLowerCase().endsWith(e)));
}

export function readText(file) {
  return fs.readFileSync(file, 'utf8');
}

export function exists(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

// 从 Android 工程里找 res 目录（兼容 app/src/main/res 与模块化工程）
export function findResDir(dir) {
  const candidates = [
    path.join(dir, 'app', 'src', 'main', 'res'),
    path.join(dir, 'src', 'main', 'res'),
    path.join(dir, 'res'),
  ];
  for (const c of candidates) if (exists(c)) return c;
  const hits = walkFiles(dir, (f) => /[\\/]res[\\/]values[\\/][^\\/]+\.xml$/i.test(f));
  if (hits.length) {
    const idx = hits[0].abs.indexOf(`${path.sep}res${path.sep}`);
    return hits[0].abs.slice(0, idx + 4);
  }
  return null;
}

export function findLayoutDir(resDir) {
  if (!resDir) return null;
  const layout = path.join(resDir, 'layout');
  return exists(layout) ? layout : null;
}
