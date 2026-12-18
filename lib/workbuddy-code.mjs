import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { extname } from 'node:path';

export async function invokeWorkBuddyCode({
  binary, configDir, cwd, prompt, schema, image, model, timeout, signal, onControl, onModel, onReady,
}) {
  const shape = schema ? JSON.parse(await readFile(schema, 'utf8')) : null;
  const format = shape ? '\n\nReturn a single JSON object matching this schema: ' + JSON.stringify(shape) : '';
  const input = [{ type: 'text', text: prompt + format }];
  if (image) {
    const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }[extname(image)];
    if (!mime) throw new Error('WorkBuddy Code 不支持这张参考图的格式。');
    input.push({ type: 'image', source: { type: 'base64', media_type: mime, data: (await readFile(image)).toString('base64') } });
  }
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json',
    '--tools', '', '--strict-mcp-config', '--no-session-persistence',
    '--setting-sources', '', '--permission-mode', 'dontAsk', '--max-turns', '3'];
  if (model) args.push('--model', model);
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
      CODEBUDDY_CONFIG_DIR: configDir, DISABLE_AUTOUPDATER: '1' };
    const child = spawn(binary, args, { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const output = createInterface({ input: child.stdout });
    let result, assistantText = '', remaining = timeout, deadline, timer, timedOut = false, settled = false;
    const kill = command => {
      if (!child.pid) return;
      try { process.kill(-child.pid, command); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
    };
    const arm = () => {
      deadline = Date.now() + remaining;
      timer = setTimeout(() => { timedOut = true; kill('SIGKILL'); }, remaining);
    };
    const abort = () => { clearTimeout(timer); kill('SIGKILL'); };
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      output.close();
      signal.removeEventListener('abort', abort);
      fn(value);
    };
    const loginError = () => new Error('WorkBuddy Code 需要登录。请双击「连接 WorkBuddy Code.command」，登录后重试。');
    const authPattern = /authentication required|\/login|unauthorized|未登录|登录后/i;
    onControl({
      pause() { clearTimeout(timer); remaining = Math.max(0, deadline - Date.now()); kill('SIGSTOP'); },
      resume() { kill('SIGCONT'); arm(); },
    });
    signal.addEventListener('abort', abort, { once: true });
    arm();
    child.stdin.on('error', () => {});
    child.stderr.resume();
    child.on('error', () => finish(reject, new Error('无法启动 WorkBuddy Code CLI。请检查本机安装。')));
    output.on('line', line => {
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event.type === 'system' && event.subtype === 'init') onReady();
      if (event.type === 'assistant') {
        assistantText = (Array.isArray(event.message?.content) ? event.message.content : [])
          .filter(block => block.type === 'text').map(block => block.text).join('\n') || assistantText;
        if (/^\s*Authentication required\.\s*Please use \/login/i.test(assistantText)&&event.message?.usage?.output_tokens===0) {
          finish(reject, loginError());kill('SIGKILL');return;
        }
        if (typeof event.message?.model === 'string' && !['default-model', '<synthetic>'].includes(event.message.model)) {
          onModel(event.message.model);
        }
      }
      if (event.type === 'result') result = event;
    });
    child.on('close', code => {
      if (signal.aborted) return finish(reject, signal.reason);
      if (timedOut) return finish(reject, new Error('WorkBuddy Code 任务超时。'));
      if (code !== 0 || !result || result.is_error || result.subtype !== 'success') {
        const hint = [assistantText, ...[].concat(result?.errors || [])].join(' ');
        return finish(reject, new Error(authPattern.test(hint)
          ? loginError().message
          : 'WorkBuddy Code 未成功返回结果。请检查账号、额度和模型。'));
      }
      try {
        const raw = result.structured_output ?? result.result ?? assistantText;
        const value = typeof raw === 'string'
          ? JSON.parse(raw.trim().replace(/^\x60\x60\x60(?:json)?\s*/i, '').replace(/\s*\x60\x60\x60$/, '')) : raw;
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('需要对象');
        if (shape?.required?.some(key => !Object.hasOwn(value,key))) throw new Error('缺少必填字段');
        for (const [key, property] of Object.entries(shape?.properties||{})) {
          if (Object.hasOwn(value,key) && property.type==='string' && typeof value[key]!=='string') throw new Error('字段类型不符');
        }
        finish(resolve, JSON.stringify(value));
      } catch {
        finish(reject, new Error('WorkBuddy Code 未返回工作台需要的 JSON，已有页面已保留。'));
      }
    });
    child.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content: input } }) + '\n');
  });
}
