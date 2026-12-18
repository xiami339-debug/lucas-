import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export async function workbenchBuildId() {
  const files = ['server.mjs', 'index.html', 'android-studio.html', 'android-native.mjs', 'lib/document-clean.mjs', 'lib/plan-executor.mjs', 'foundation.html', 'lib/prd.mjs', 'lib/workbench-build.mjs'];
  const contents = await Promise.all(files.map(file => readFile(new URL('../'+file, import.meta.url))));
  const hash = createHash('sha256');
  for (const content of contents) hash.update(content).update('\0');
  return hash.digest('hex');
}
