# Lucas 开发与交付

维护本工作台时，先读 PRODUCT.md 和 DESIGN.md。
复现错误后应用 .agents/skills/systematic-debugging/SKILL.md。
涉及多文件流程修改时应用 .agents/skills/writing-plans/SKILL.md，使用用户已经批准的任务范围。
完成前应用 .agents/skills/verification-before-completion/SKILL.md。
界面减负读取 .agents/skills/impeccable/SKILL.md 及 reference/distill.md、reference/operate.md。
用户定稿的设计与 Lucas 规范优先。自动引擎不可用时按技能的降级流程，用实际浏览器检查替代。
生成任务在 lib/agent-workflow.mjs 显式读取所需技能。检查每种引擎的结构化输出。
测试使用隔离数据目录。用户工程和手机仅在任务明确授权时更新。
本机修改验证通过后由用户决定发布。
