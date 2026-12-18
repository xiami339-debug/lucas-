import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Wait for the real JavaScript promise through CDP. --dump-dom and a virtual
// time budget can finish while Image.decode() is still waiting on real work.
export async function evaluateInChrome(bin, expression, { timeout = 180000 } = {}) {
  const profile = await mkdtemp(join(tmpdir(), 'vibe-raster-chrome-'));
  const child = spawn(bin, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
    '--no-default-browser-check', '--remote-debugging-pipe',
    '--user-data-dir=' + profile, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const pending = new Map();
  let seq = 0, buffer = '', failure = null, timer;
  const fail = error => {
    failure = error;
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  };
  const closed = new Promise(resolve => child.once('close', resolve));
  child.on('error', fail);
  child.once('exit', (code, signal) => fail(new Error('图片转换浏览器已退出：' + (signal || code))));
  child.stdio[3].on('error', fail);
  child.stdio[4].on('error', fail);
  child.stdio[4].setEncoding('utf8');
  child.stdio[4].on('data', chunk => {
    buffer += chunk;
    if (buffer.length > 200 * 1024 * 1024) return fail(new Error('图片转换结果超过限制'));
    let end;
    while ((end = buffer.indexOf('\0')) !== -1) {
      const frame = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      if (!frame) continue;
      let message;
      try { message = JSON.parse(frame); } catch (error) { fail(error); return; }
      const entry = pending.get(message.id);
      if (!entry) continue;
      pending.delete(message.id);
      if (message.error) entry.reject(new Error(message.error.message));
      else entry.resolve(message.result);
    }
  });
  function send(method, params = {}, sessionId) {
    if (failure) return Promise.reject(failure);
    return new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
  }
  try {
    timer = setTimeout(() => fail(new Error('图片转换超时，请减少画板后重试')), timeout);
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result?.value;
  } finally {
    clearTimeout(timer);
    child.kill();
    const force = setTimeout(() => child.kill('SIGKILL'), 2000);
    await closed;
    clearTimeout(force);
    await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
