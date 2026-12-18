// 安卓工作台性能基准：在同一工程上测量输入响应、切页、保存耗时与内存。
// 用法：VIBE_TEST_URL=http://127.0.0.1:8291 node tools/bench-workbench.cjs <projectId> [out.json]
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '/Applications/ChatGPT.app/Contents/Resources/cua_node/lib/node_modules/playwright-core');
const fs = require('node:fs');
const base = process.env.VIBE_TEST_URL || 'http://127.0.0.1:8267';
const projectId = process.argv[2];
const outPath = process.argv[3];
if (!projectId) { console.error('usage: bench-workbench.cjs <projectId> [out.json]'); process.exit(2); }
const now = () => Number(process.hrtime.bigint()) / 1e6;
const median = list => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1100 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => {
      window.__benchRequests = [];
      const original = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const method = (init && init.method) || 'GET';
        const url = typeof input === 'string' ? input : input.url;
        if (method !== 'GET' && /\/android\/api\/projects\//.test(url)) {
          const body = typeof init.body === 'string' ? init.body.length : 0;
          const record = { method, url: url.replace(/^https?:\/\/[^/]+/, ''), bytes: body, start: performance.now(), end: 0 };
          window.__benchRequests.push(record);
          const response = await original(input, init);
          record.end = performance.now();
          return response;
        }
        return original(input, init);
      };
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const heap = async () => {
      const { metrics } = await cdp.send('Performance.getMetrics');
      const value = metrics.find(m => m.name === 'JSHeapUsedSize')?.value || 0;
      return Math.round(value / 1024 / 1024 * 10) / 10;
    };
    await page.goto(base + '/android?project=' + encodeURIComponent(projectId), { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof doc !== 'undefined' && doc && doc.pages && doc.pages.length > 0, null, { timeout: 60000 });
    await page.waitForTimeout(1200);
    const meta = await page.evaluate(() => ({
      pages: doc.pages.length,
      nodes: doc.pages.reduce((sum, pg) => { let c = 0; const walk = n => { c++; (n.children || []).forEach(walk); }; walk(pg.root); return sum + c; }, 0),
      docBytes: JSON.stringify(doc).length,
    }));
    const heapLoaded = await heap();

    // 输入响应：在属性面板文字内容里连续输入 6 个字符，统计同步响应 + 下一帧 + 保存请求。
    const textNodeId = await page.evaluate(() => {
      const found = layers().find(x => x.node.type === 'Text');
      if (found) select(found.node.id);
      return found ? found.node.id : null;
    });
    if (!textNodeId) throw new Error('没有可编辑的文字节点');
    await page.waitForTimeout(300);
    const inputSync = [], frameTimes = [];
    for (let i = 0; i < 6; i++) {
      const result = await page.evaluate(async (i) => {
        const area = document.querySelector('#fields textarea[data-key="text"]');
        const t0 = performance.now();
        area.value = area.value + '测';
        area.dispatchEvent(new Event('input', { bubbles: true }));
        const sync = performance.now() - t0;
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        return { sync, frame: performance.now() - t0 };
      }, i);
      inputSync.push(result.sync); frameTimes.push(result.frame);
      await page.waitForTimeout(220);
    }
    await page.waitForTimeout(900);
    const afterEdit = await page.evaluate(() => {
      const reqs = window.__benchRequests.splice(0);
      return {
        requests: reqs.map(r => ({ method: r.method, bytes: r.bytes, ms: Math.round((r.end - r.start) * 10) / 10 })),
        undoBytes: undo.reduce((n, s) => n + (typeof s === 'string' ? s.length : JSON.stringify(s).length), 0),
        undoCount: undo.length,
      };
    });
    const heapAfterEdits = await heap();

    // 切页：切到第二页并等待渲染与保存请求结束。
    const targetPage = await page.evaluate(() => doc.pages[1] ? doc.pages[1].id : null);
    if (targetPage) {
      const switchMs = await page.evaluate(async (target) => {
        const t0 = performance.now();
        const button = document.querySelector('#pages [data-page="' + CSS.escape(target) + '"]');
        if (button) button.click(); else switchNativePage(target, false);
        while (doc.activePage !== target) await new Promise(r => setTimeout(r, 10));
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        return performance.now() - t0;
      }, targetPage);
      await page.waitForTimeout(900);
      const switchSave = await page.evaluate(() => window.__benchRequests.splice(0).map(r => ({ method: r.method, bytes: r.bytes, ms: Math.round((r.end - r.start) * 10) / 10 })));
      var pageSwitch = { targetPage, switchMs: Math.round(switchMs * 10) / 10, requests: switchSave };
    }
    const heapAfterSwitch = await heap();
    await cdp.send('Performance.disable');
    const result = {
      at: new Date().toISOString(),
      base,
      projectId,
      meta,
      heapMB: { loaded: heapLoaded, afterEdits: heapAfterEdits, afterSwitch: heapAfterSwitch },
      input: {
        syncMsMedian: Math.round(median(inputSync) * 10) / 10,
        syncMs: inputSync.map(v => Math.round(v * 10) / 10),
        frameMsMedian: Math.round(median(frameTimes) * 10) / 10,
        frameMs: frameTimes.map(v => Math.round(v * 10) / 10),
        requestsAfter6Edits: afterEdit.requests,
        undoCount: afterEdit.undoCount,
        undoBytes: afterEdit.undoBytes,
      },
      pageSwitch,
      errors,
    };
    if (outPath) fs.writeFileSync(outPath, JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
