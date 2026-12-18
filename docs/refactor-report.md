# 安卓开发工作台改造报告（本机版）

范围：`lucas-src` 本机工作台与安卓原生编排服务。未发布网站、未推送 GitHub。本机 8267 已用新代码重启。

## 一、分阶段结果

### 阶段 1：PRD → 开发计划 → 逐项执行

**问题证据（改造前）**
- 工作台生成 PRD 时只保存标题/页面/操作/预期；`prdItemsForNative` 虽然透传字段，但上游没有控件、业务规则、数据结构、依赖、实现方式、验收步骤。
- `development-plan` 生成后只写入 `doc.developmentPlan` 并展示，前端没有任何执行入口；改文档只靠整份保存。
- 验收只有整份文档 hash，任何修改都会让全部记录失效。

**修改内容**
- `lib/prd.mjs`
  - PRD 条目保留结构化字段：`control`、`businessRules[]`、`dataKeys[]`、`nodeIds[]`、`implementation`、`dependencies[]`、`acceptance {method, steps[]}`；兼容只有四个旧字段的条目。
  - 新增 `requirementFingerprint()`：按 PRD 正文、条目规则和该条关联节点（无 `nodeIds` 时取整页）计算指纹。
  - `prdAcceptance()` 逐条比对指纹：只让受影响需求失效，并在报告里给出 `staleRecord`；记录包含 `mode/device/steps/result/revision/at/fingerprint`。
  - `prdReviewResults()` 支持 `unverified/passed/auto-passed/failed/missing`；人工通过或失败必须填写实测记录；`auto-passed` 必须由自动验收写入。
  - `buildPrdPrompt` 要求 AI 尽量补齐上述结构化字段。
- `server.mjs`：PRD 生成任务的结构化输出 schema 与字段映射同步更新。
- `lib/plan-executor.mjs`（新增）
  - `normalizePlanTasks`：校验任务与 PRD 一一对应、不重复、不遗漏；带 `blocker` 的任务直接为 `blocked`。
  - `createPlanRun` / `nextRunnableIndex` / `planSummary`：`idle/running/paused/stopped/completed/failed` 状态机与游标。
  - `applyTaskPatch`：单项任务只允许修改该需求关联页面及 `task.nodeIds` 内控件；支持 `setAction / removeAction / setText / setProps`（属性白名单，禁止 `src`、`children` 等）和 `setDataValue / setDataList`；假业务提示、空操作、与原内容相同的操作都抛 `blocked`，不算成功；失败不修改原文档。
- `android-native.mjs` + `server.mjs`
  - `runPlanTaskAI`：调用当前文本引擎生成单条任务补丁（仅返回 `ops/summary/blocker`），在隔离临时目录执行。
  - 新增接口：`GET/POST /plan`、`POST /plan/start|pause|resume|stop|retry`。
  - 执行循环：每项前落盘 `running` 状态；成功前自动把旧文档写入版本历史，保存检查点并推进游标；暂停在当前项完成后生效；停止会 abort 当前项并保留已完成检查点，被中止项回到 `pending`；失败项停止并置 `failed`；阻塞项标记后继续后续项。
  - 计划运行期间拒绝 `PATCH/PUT /document`、导出 APK、恢复版本。
- `android-studio.html`
  - 重写开发计划面板：显示状态、完成/阻塞/失败/跳过计数；支持「生成 PRD 开发计划 → 开始执行 / 暂停 / 继续执行 / 停止 / 继续执行剩余项 / 补齐后重试此项」；每项显示实现方式、验收方法、依赖、状态说明、结果、检查点与尝试次数。
  - 轮询同步服务器计划状态与文档变化；计划驱动的内容变化不进入撤销栈，也不弹「另一个窗口修改」提示。
  - 运行期间锁定编辑、撤销、导出、检查点等按钮。
  - 进入安卓开发仍只打开「开始生成」弹窗，不自动生成；生成计划后也不自动执行，必须点「开始执行」。
- `index.html`
  - PRD 条目编辑器新增「开发与验收字段（选填）」：控件、业务规则、数据结构、实现方式、依赖、验收方式、验收条件。
  - PRD 阅读器展示这些字段；原有 AI 生成字段在编辑时保留。
- `tests/ai-page-bind.test.mjs`：更新为「本地/ AI 的假业务提示均转为阻塞项」的新策略。

**验证结果**
- `tests/plan-flow.test.mjs`（新增 6 个测试）覆盖：计划完整性校验、阻塞任务、跨页/跨控件修改拒绝、素材属性拒绝、假提示/空操作阻塞、文档增量操作、逐条验收失效、自动通过限制、动作分级。
- `node --test tests/*.test.mjs`：**160 通过，0 失败**。
- Playwright 端到端（隔离副本 + 桩任务引擎，不触碰真实项目数据）：
  - 新建 4 条需求的任务：第 1 项完成后暂停（done 1 / pending 3）→ 继续 → 停止（done 仍为 1）→ 继续剩余项 → 完成（done 2 / blocked 2）。
  - 文案任务写入文档；跳转任务写入 `navigate` 动作；「假提示」任务被拒绝写入，支付按钮没有被写 `toast`。
  - 阻塞项单项重试后 `attempts` 递增，已完成任务和正文保持。
  - 刷新页面后计划状态、任务数、文档修改均保留。

**剩余限制**
- 未在真实 Codex / DeepSeek 引擎上跑完整条 `runPlanTaskAI` 链路（本机端到端使用隔离桩）；首次接入真实引擎时建议先在小项目跑 1–2 条任务确认返回的 `ops`。
- 需求未填 `nodeIds` 时，任务允许改该页面任意节点（整页范围）；工作台暂未提供节点选择器，`nodeIds` 主要来自 AI 或接口。
- 旧文档里的 `doc.developmentPlan` 不再被读取，需要重新点「生成 PRD 开发计划」。

---

### 阶段 2：清理假交互，区分「外观 / 动作 / 业务 / 验证」

**问题证据**
- 自动规则会给遥控按键生成 `已发送：xx键`、给设置行生成 `xx即将上线，敬请期待` 的 toast；合并 AI 结果时也会把这类 toast 写成动作。
- 「补齐交互」按钮给没有动作的按钮填 `已点击` toast。
- 功能审计只看有没有动作，未区分假业务提示；没有阻塞项列表。

**修改内容**
- `lib/interaction-rules.mjs`：遥控按键、信息行改为 `blocked` 记录（含原因），不再生成假 toast。
- `lib/feature-plan.mjs`
  - `isFakeBusinessToast / isFakeBusinessAction / actionTier`：假业务提示只算外观，算 `appearance`，不算 `action-bound`。
  - `analyzeFeaturesLocal` 携带 `blocked`；`mergeFeaturePlan` 把来自规则或 AI 的假业务 toast 都转成阻塞项，不写入绑定。
  - `applyFeaturePlan` 保存 `blocked`；审计新增 `no-fake-business` 检查、`blockers` 与 `tiers {appearanceRestored, actionBound, actionTotal, businessImplemented, verified}`。
- `android-studio.html`
  - 属性面板可直接配置点击动作（跳转、返回、仅信息提示、计数、开关、数值步进、循环切换、数据补丁），无需去 Figma 做交互；提示文案像业务成功时给出警告。
  - 交付检查卡展示阻塞项列表与四级状态（外观已还原 / 动作已绑定 x/y / 业务已实现 / 验证通过）。
  - 「补齐交互」改为「补齐明确跳转」：只填能确定目标页面或返回的跳转，其余按钮保持未设置并提示需要真实动作，不再写 `已点击`。

**验证结果**
- `tests/feature-plan.test.mjs`、`tests/interaction-rules.test.mjs`、`tests/quality-gate.test.mjs`、`tests/ai-page-bind.test.mjs`、`tests/plan-flow.test.mjs` 全部通过。
- 端到端中「假提示」计划任务返回 `toast: 支付成功`，被 `applyTaskPatch` 判为 `blocked`，按钮保持无动作。

**剩余限制**
- 手动在属性面板给按钮选「仅信息提示」并填写类似「支付成功」的文案，目前允许保存，但会被交付审计标记为不通过并阻塞交付导出；如需要可在保存时直接拒绝。
- 功能面板的模拟器验收 / 交互回放仍依赖本机模拟器运行时，本轮没有重跑真实模拟器验收。

---

### 阶段 3：性能（同一大工程前后对比）

工程：36 页 / 2340 节点，含大图素材，基准数据来自隔离副本。修改前 `docs/perf-baseline.json`，修改后 `docs/perf-after.json`。测量方式：无头 Chrome（Playwright CDP `Performance.getMetrics`），在同一位置连续编辑 6 次文字。

| 指标 | 修改前 | 修改后 | 变化 |
|---|---:|---:|---:|
| 6 次编辑的保存请求体总量 | 2,953,881 B（6 次整份 PUT，每次约 492 KB） | 672 B（6 次 PATCH，109–115 B/次） | 约 −99.98% |
| 连续编辑后 JS 堆 | 26.2 MB | 8.0 MB | 约 −69% |
| 切页后 JS 堆 | 26.5 MB | 8.3 MB | 约 −69% |
| 6 次编辑后的撤销栈 | 2,953,719 B（6 份 JSON 快照） | 738 B（操作级前后值） | 约 −99.98% |
| 输入同步中位数 | 6.8 ms | 5.7 ms | −1.1 ms |
| 输入后双帧中位耗时 | 13.8 ms | 13.5 ms | 基本持平 |
| 切换页面耗时 | 28.5 ms | 19.7 ms | −8.8 ms |
| 单次保存请求耗时 | 113–137 ms（PUT） | 129–242 ms（PATCH） | 服务端仍需整文件落盘，见剩余限制 |

**修改内容**
- `lib/doc-patch.mjs`（新增）：`applyDocumentOps` 增量应用 `setActivePage / setMeta / setNodeProp / deleteNodeProp / setNodeText / setNodeName / setNodeAction`，服务端统一 `validateDocument`，禁止通过属性改 `src` 素材。
- `android-native.mjs`：`PATCH /document` 校验 `baseRevision` 后应用增量并返回新 revision；整份 PUT 保留为兜底。
- `android-studio.html`
  - 属性面板、文字、图层名、动作编辑改为记录局部前后值并排队增量操作；`flush()` 只发送 PATCH；PATCH 失败才回退整份 PUT。
  - 修复了实时预览计时器在 PATCH 进行中触发时误走整份保存的问题（曾在基准里造成额外 492 KB PUT）。
  - 撤销栈改存操作级 `{before, after}`，撤销/重做时只发送反向 op；旧字符串快照仍兼容。
  - 图层列表按 200 个一批渲染，带「显示更多图层」，切页重置批次。
- `tools/bench-workbench.cjs`（新增）：可重复运行的基准脚本，撤销字节统计兼容对象条目。

**剩余限制**
- `PATCH` 服务端耗时约 130–240 ms，主要是 `persist()` 仍同步重写整个 `project.json`；下一步可把计划/历史等元数据与文档分开存储或异步落盘。
- 结构类编辑（添加/删除/复制/移动节点、替换图片、应用功能计划、模板还原等）仍走 `mutate()` 的整份保存与整份撤销快照；只优化了高频的属性/文字/动作编辑路径。
- 服务端单次 PATCH 最多 300 个 op，超长连续编辑在 180 ms 合并窗口内基本不会触发。

---

### 阶段 4：预览、验收与交付

**问题证据**
- 验收弹窗只有 `已通过 / 未实现 / 未验证` 三态，没有失败态与记录详情；自动验收结果无法与人工区分。
- 导出按钮只显示「生成 APK」，未在导出前汇总未完成项。
- 本地预览文案未说明浏览器预览不能作为原生业务验收依据。

**修改内容**
- `android-studio.html`
  - PRD 验收弹窗：状态为 `未验证 / 人工通过 / 自动通过 / 验证失败 / 未实现`；展示结构化需求、上次验收记录（人工/自动、设备、版本、步骤、实际结果）；失效条目显示「记录已因本条需求变化失效，其他需求不受影响」。
  - 每条可填设备/环境、操作步骤（每行一步）、实际结果；保存时一起提交。
  - 顶部统计与未完成项列表（标题 + 状态）；导出时按钮区分为「生成已验收 APK（交付）」/「生成试装 APK（含未完成项）」。
  - 本地预览/普通画布说明加入「仅验证外观，不执行原生业务动作，不能作为验收依据」。
  - 修复了 `applyRemoteDocument` 在计划自动同步时清空撤销栈。
- `android-native.mjs`
  - 导出接口在计划运行时拒绝；`deliveryMode: 'verified'` 要求全部条目为 `passed` 或 `auto-passed` 且未跳过质量检查，否则 409；`trial` 允许未完成项。
  - `POST /prd-acceptance` 保留已存在的合法自动通过记录；人工保存不能伪造 `auto-passed`。
  - 新增 `version` 字段由 revision 派生写入记录；`staleRecord` 标记被失效的旧记录。

**验证结果**
- 端到端：PRD 验收填写设备/步骤/实际结果后保存成功；修改「标题文案」对应节点后，仅该条变为 `unverified` 并带 `staleRecord`，其他条目的通过/失败记录保留；导出弹窗显示「未完成 3 项…」且按钮为「生成试装 APK（含未完成项）」，失效条目显示提示。
- 未实际重新编译 APK / 启动模拟器复验，见剩余限制。

**剩余限制**
- APK 编译、模拟器安装与真实设备验收本轮未重跑；交付模式的服务端判断已加测试/接口验证，但真机差异仍需实际验收。
- 浏览器预览与安卓原生渲染的差异提示只改了文案与验收口径，未改变渲染实现。

---

## 二、修改文件清单

新增：
- `lib/plan-executor.mjs`
- `lib/doc-patch.mjs`
- `tools/bench-workbench.cjs`
- `tests/plan-flow.test.mjs`
- `docs/perf-baseline.json`
- `docs/perf-after.json`
- `docs/refactor-report.md`

修改：
- `android-studio.html`
- `android-native.mjs`
- `server.mjs`
- `index.html`
- `lib/prd.mjs`
- `lib/interaction-rules.mjs`
- `lib/feature-plan.mjs`
- `tests/ai-page-bind.test.mjs`

## 三、本机验证方法

1. 服务已在 `http://127.0.0.1:8267` 用新代码运行；重启后会话令牌会变化，浏览器请刷新页面。
2. 自动测试：在 `lucas-src` 下执行 `node --test tests/*.test.mjs`（160 项）。
3. 性能复测（先在副本上，不动真实项目）：
   - 准备一个带多页/图片的工程副本。
   - 修改前基准脚本用法：`VIBE_TEST_URL=http://127.0.0.1:8267 node tools/bench-workbench.cjs <projectId> out.json`。
   - 对比 `docs/perf-baseline.json` 与 `docs/perf-after.json` 的 `heapMB`、`input.requestsAfter6Edits`、`input.undoBytes`、`pageSwitch.switchMs`。
4. 手工验收建议流程（先用副本工程）：
   - 工作台确认 PRD 并把结构化条目带入安卓开发 →「交互」面板 →「生成 PRD 开发计划」→「开始执行」。
   - 观察任务依次执行；中途点「暂停」「继续执行」「停止」「继续执行剩余项」；对阻塞/失败项展开后点「重试此项」。
   - 修改某条需求关联的文字或动作 → 打开「PRD 验收」，确认只有该条变为需重新验证并显示失效提示。
   - 点「生成 APK」查看未完成项与试装/交付按钮文案；有未完成项时选择试装仍可导出，要求交付模式会被服务端拒绝。

## 四、安全提醒

- 对话里曾出现两个 GitHub 访问令牌，建议尽快到 GitHub 撤销旧令牌；本机服务未写入该令牌。
- 本轮未推送 GitHub、未发布在线站点、未改动真实业务工程数据；基准与端到端验证都在 `/tmp` 隔离副本中进行，桩任务引擎仅存在于临时副本，没有进入 `lucas-src`。
