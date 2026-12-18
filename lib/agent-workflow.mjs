import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function workflowInstructions(base, kind) {
  const paths=kind==='prd'
    ? ['writing-plans/SKILL.md']
    : ['verification-before-completion/SKILL.md','impeccable/reference/operate.md','impeccable/reference/adapt.native.md'];
  const instructions=await Promise.all(paths.map(path=>readFile(join(base,'.agents/skills',path),'utf8')));
  return [
    '以下技能用于本次结构化任务。用户已授权本次起草或开发，请将需要澄清的事项放入结果。保持响应 schema，禁止执行文件修改、提交、发布或交互式提问。',
    ...instructions,
    '输出只能覆盖当前任务指定的页面与范围。已定稿的 Figma 和 Lucas 设计规范优先。无法由当前原生运行时支持的能力必须列为待实现。计划、控件存在和提示文字都不能作为功能已通过验收的证据。'
  ].join('\n\n');
}
