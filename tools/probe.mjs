// 用 Chrome 调试协议打开页面并求值，用来验证前端真实运行状态（headless 下 IndexedDB 会卡住，不能只看截图）
// 用法：node tools/probe.mjs "http://127.0.0.1:8266/" "document.getElementById('engine-global').value"
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [url = 'http://127.0.0.1:8266/', expression = '1+1', shot = ''] = process.argv.slice(2);
const port = 9333 + Math.floor(Math.random() * 200);
const profile = mkdtempSync(join(tmpdir(), 'vibe-probe-'));
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const child = spawn(chrome, [
  '--headless=new',
  '--no-sandbox',
  '--disable-gpu',
  '--remote-debugging-port=' + port,
  '--user-data-dir=' + profile,
  '--no-first-run',
  '--hide-scrollbars',
  '--window-size=1500,940',
  'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function target() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
      const page = list.find((item) => item.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(250);
  }
  throw new Error('Chrome 调试端口没有就绪');
}

const socketUrl = await target();
const socket = new WebSocket(socketUrl);
let seq = 0;
const pending = new Map();
const consoleLines = [];

socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
    return;
  }
  if (message.method === 'Runtime.consoleAPICalled') {
    consoleLines.push(message.params.args.map((arg) => arg.value ?? arg.description ?? '').join(' '));
  }
  if (message.method === 'Runtime.exceptionThrown') {
    consoleLines.push('异常：' + (message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text || ''));
  }
});

function send(method, params = {}) {
  seq += 1;
  socket.send(JSON.stringify({ id: seq, method, params }));
  return new Promise((resolve, reject) => pending.set(seq, { resolve, reject }));
}

await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve);
  socket.addEventListener('error', reject);
});

await send('Runtime.enable');
await send('Page.enable');
await send('Page.navigate', { url });
await sleep(4000);

const result = await send('Runtime.evaluate', {
  expression,
  awaitPromise: true,
  returnByValue: true,
});

console.log(JSON.stringify(result.result?.value ?? result.result?.description ?? null, null, 2));
if (shot) {
  const image = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(shot, Buffer.from(image.data, 'base64'));
  console.log('截图：' + shot);
}
if (consoleLines.length) console.log('--- 控制台 ---\n' + consoleLines.join('\n'));

socket.close();
child.kill();
process.exit(0);
