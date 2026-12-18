// 交接通道：工作台把生成任务写成文件，等外部（WorkBuddy 里的 AI）执行并把结果写回。
//
// 为什么这样设计：WorkBuddy 的模型额度在服务端，本机不暴露接口，工作台没法直接调用。
// 但工作台需要的本质只是「一段符合 schema 的 JSON」，由谁算出来并不重要。
// 于是把这一步拆成文件交接：
//   1. 工作台写 <id>.task.json（含完整 prompt 与期望结构）
//   2. 外部执行者读它、算出结果、写 <id>.result.json（{ text: "..." }）
//   3. 工作台轮询到结果，继续原来的流程
// 对上层完全透明：textModel() 拿到的还是一段 JSON 字符串。

import fs from 'node:fs';
import path from 'node:path';

const INDEX_NAME = '待执行.md';

export function createHandoff({ root, timeoutMs = 1800000, intervalMs = 1200 }) {
  fs.mkdirSync(root, { recursive: true });

  const taskPath = (id) => path.join(root, `${id}.task.json`);
  const resultPath = (id) => path.join(root, `${id}.result.json`);

  function readTask(id) {
    try {
      return JSON.parse(fs.readFileSync(taskPath(id), 'utf8'));
    } catch {
      return null;
    }
  }

  function listPending() {
    let files = [];
    try {
      files = fs.readdirSync(root).filter((f) => f.endsWith('.task.json'));
    } catch {
      return [];
    }
    return files
      .map((f) => {
        try {
          return JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
        } catch {
          return null;
        }
      })
      .filter((t) => t && t.status === 'pending' && (t.pausedAt || !(t.expiresAt <= Date.now())))
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  function summarize(prompt) {
    return String(prompt || '')
      .replace(/\s+/g, ' ')
      .slice(0, 160);
  }

  function writeIndex() {
    const pending = listPending();
    const lines = [
      '# 等待执行的任务',
      '',
      `共 ${pending.length} 个。每个任务在对应的 .task.json 里，包含完整 prompt 与期望的 JSON 结构。`,
      '完成后把结果写到同名的 .result.json，内容是 `{ "text": "<符合 schema 的 JSON 字符串>" }`。',
      '',
    ];
    if (!pending.length) lines.push('（暂无）');
    for (const task of pending) {
      lines.push(
        `## ${task.id} · ${task.kind} · ${new Date(task.createdAt).toLocaleString('zh-CN')}${task.pausedAt?' · 工作台已暂停':''}`,
        '',
        '```',
        summarize(task.prompt),
        '```',
        '',
        `文件：${taskPath(task.id)}`,
        '',
      );
    }
    try {
      fs.writeFileSync(path.join(root, INDEX_NAME), lines.join('\n'), 'utf8');
    } catch {}
  }

  function create({ id, kind, prompt, schema, meta, timeout = timeoutMs }) {
    const createdAt = Date.now();
    const task = {
      id,
      kind,
      status: 'pending',
      createdAt,
      expiresAt: createdAt + timeout,
      schema: schema || null,
      meta: meta || {},
      prompt,
    };
    fs.writeFileSync(taskPath(id), JSON.stringify(task, null, 2), 'utf8');
    fs.writeFileSync(
      path.join(root, `${id}.md`),
      [
        `# 交接任务 ${id}`,
        '',
        `- 类型：${kind}`,
        `- 创建：${new Date(task.createdAt).toLocaleString('zh-CN')}`,
        `- 期望输出：${schema ? '严格符合下方 schema 的 JSON 对象' : 'JSON 对象'}`,
        '',
        '## 期望结构',
        '',
        '```json',
        JSON.stringify(schema || {}, null, 2),
        '```',
        '',
        '## 提示词',
        '',
        '```text',
        prompt,
        '```',
        '',
      ].join('\n'),
      'utf8',
    );
    writeIndex();
    return task;
  }

  function setStatus(id, status) {
    const task = readTask(id);
    if (task?.status !== 'pending') return;
    task.status = status;
    delete task.pausedAt;
    if (status === 'done') task.doneAt = Date.now();
    fs.writeFileSync(taskPath(id), JSON.stringify(task, null, 2), 'utf8');
    writeIndex();
  }

  function complete(id, text) {
    const task = readTask(id);
    if (!task) throw new Error(`没有这个任务：${id}`);
    if (task.status === 'cancelled' || task.status === 'expired' ||
        (task.status === 'pending' && !task.pausedAt && task.expiresAt <= Date.now())) {
      throw new Error('任务已停止或超时，请重新发起。');
    }
    if (typeof text !== 'string' || !text.trim()) throw new Error('结果内容为空');
    fs.writeFileSync(resultPath(id), JSON.stringify({ id, text, doneAt: Date.now() }, null, 2), 'utf8');
    setStatus(id, 'done');
    return readTask(id);
  }

  // 轮询等待结果；被取消或超时都会 reject
  function wait(id, { timeout = timeoutMs, signal, onWait, onControl } = {}) {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      let deadline = Math.min(started + timeout, readTask(id)?.expiresAt ?? Infinity);
      let pausedAt = null, pausedTotal = 0;
      let timer = null;
      let settled = false;

      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearInterval(timer);
        signal?.removeEventListener?.('abort', onAbort);
        fn(value);
      };

      const stop = (status, message) => {
        try {
          setStatus(id, status);
          finish(reject, new Error(message));
        } catch (error) {
          finish(reject, error);
        }
      };
      const onAbort = () => stop('cancelled', '任务已停止。交接任务文件仍保留。');
      if (signal?.aborted) return onAbort();
      signal?.addEventListener?.('abort', onAbort, { once: true });

      function updatePause(pauseTime, extension=0) {
        const task = readTask(id);
        if (task?.status !== 'pending') return;
        if (pauseTime) task.pausedAt = pauseTime;
        else delete task.pausedAt;
        if (Number.isFinite(task.expiresAt)) task.expiresAt += extension;
        fs.writeFileSync(taskPath(id), JSON.stringify(task, null, 2), 'utf8');
        writeIndex();
      }
      onControl?.({
        pause() {
          if (settled || pausedAt) return;
          const now = Date.now();
          updatePause(now);
          pausedAt = now;
        },
        resume() {
          if (settled || !pausedAt) return;
          const elapsed = Date.now() - pausedAt;
          updatePause(null, elapsed);
          pausedAt = null;
          pausedTotal += elapsed;
          deadline += elapsed;
        },
      });

      const check = () => {
        if (settled || pausedAt) return;
        if (fs.existsSync(resultPath(id))) {
          try {
            const raw = JSON.parse(fs.readFileSync(resultPath(id), 'utf8'));
            if (typeof raw.text !== 'string' || !raw.text.trim()) throw new Error('结果内容为空');
            setStatus(id, 'done');
            return finish(resolve, raw.text);
          } catch (error) {
            return finish(reject, new Error('交接结果读不出来：' + error.message));
          }
        }
        if (Date.now() >= deadline) {
          return stop('expired', '交接任务等待超时。任务文件仍保留，可以重新发起。');
        }
        onWait?.(Math.round((Date.now() - started - pausedTotal) / 1000));
      };

      check();
      if (!settled) timer = setInterval(check, intervalMs);
    });
  }

  writeIndex();
  return { root, create, complete, wait, listPending, writeIndex, readTask, taskPath, resultPath };
}
