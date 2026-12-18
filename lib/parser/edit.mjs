// 写回：把一次属性修改落成文件改动（带备份）
import fs from 'node:fs';
import path from 'node:path';

function backupDir(root) {
  const dir = path.join(root, '.vibe-backup');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function previewEdit(src, edit) {
  const start = Math.max(0, Math.min(edit.start, src.length));
  const end = Math.max(start, Math.min(edit.end, src.length));
  const before = src.slice(start, end);
  const after = src.slice(0, start) + edit.replacement + src.slice(end);
  const lineStart = src.lastIndexOf('\n', start) + 1;
  const lineEnd = src.indexOf('\n', start);
  const line = src.slice(lineStart, lineEnd < 0 ? src.length : lineEnd);
  return {
    before,
    after: after.slice(lineStart, lineStart + (lineEnd < 0 ? line.length : lineEnd - lineStart) + (edit.replacement.length - before.length)),
    line: line.trim(),
  };
}

export function applyEdit(root, edit, options = {}) {
  const src = fs.readFileSync(edit.file, 'utf8');
  const { before } = previewEdit(src, edit);
  if (before === edit.replacement) {
    return { changed: false, file: edit.file, reason: '值没有变化' };
  }
  let backup = null;
  if (options.backup !== false) {
    const dir = backupDir(root);
    const base = path.basename(edit.file);
    backup = path.join(dir, `${base}.${Date.now()}.bak`);
    fs.writeFileSync(backup, src, 'utf8');
  }
  const next = src.slice(0, edit.start) + edit.replacement + src.slice(edit.end);
  fs.writeFileSync(edit.file, next, 'utf8');
  return {
    changed: true,
    file: edit.file,
    backup,
    replaced: before,
    with: edit.replacement,
  };
}
