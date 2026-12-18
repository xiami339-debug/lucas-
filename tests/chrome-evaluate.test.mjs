import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { evaluateInChrome } from '../lib/chrome-evaluate.mjs';

const chrome = [process.env.VIBE_CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find(path => path && existsSync(path));

test('图片转换：等待异步解码后读取 PNG，保留透明度及原色', { skip: !chrome, timeout: 30000 }, async () => {
  const result = await evaluateInChrome(chrome, `(async()=>{
    await new Promise(resolve=>setTimeout(resolve,150));
    const image=new Image();
    image.src='data:image/svg+xml;base64,'+btoa('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="2"><rect width="2" height="2" fill="#ff0000"/></svg>');
    await image.decode();
    const canvas=document.createElement('canvas');canvas.width=4;canvas.height=2;
    const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);
    return {png:canvas.toDataURL('image/png'),red:[...ctx.getImageData(0,0,1,1).data],transparent:[...ctx.getImageData(3,0,1,1).data]};
  })()`);
  assert.match(result.png, /^data:image\/png;base64,/);
  assert.deepEqual(result.red, [255, 0, 0, 255]);
  assert.equal(result.transparent[3], 0);
});

test('图片转换：异步失败报告原因，挂起任务在超时后退出', { skip: !chrome, timeout: 30000 }, async () => {
  await assert.rejects(evaluateInChrome(chrome, 'Promise.reject(new Error("素材解码失败"))'), /素材解码失败/);
  await assert.rejects(evaluateInChrome(chrome, 'new Promise(()=>{})', { timeout: 2000 }), /图片转换超时/);
});
