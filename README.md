# dsh-research-team 研究小组

DeepSeek Harness 插件：在会话输入框上方固定【预期目标】气泡，并提供一个微信群聊式的「研究小组」面板——用户、主研究员和研究过程中召请的专家子智能体都在同一条对话里发言，**具体的工具调用不进入群聊**。

## 功能

- **每轮必评审（0.5.0）**：投影记录本轮是否已成功召请专家（`progress.reviewed`）；`research_goal conclusion` / `next` 在未评审时会在返回文本中提醒先调用 `expert_review`；每轮结束结算未评审次数（`missedReviewStreak`），主研究员系统提示的动态状态区会持续提醒"本轮尚未召请专家评审 / 已连续 N 轮未召请"。
- **专家新方向自动入账（0.5.0）**：`expert_review` 的 `propose` / `survey` 提示要求专家在回复末尾追加 ```directions JSON 数组代码块；专家返回后宿主自动解析并登记进 `research_direction` 台账、在群聊发出 `direction` 气泡（提出者记为专家），不需要主研究员二次抄录。方向去重改为相似度判断（改写/近义标题不会重复堆积）。
- **实时状态注入（0.5.0）**：主研究员的系统提示在静态指引后追加"研究小组实时状态"（自动生成）：未评审提醒、前沿雷达条数与最近更新时间（超过 24 小时提示刷新）、雷达条目摘要、待决策/已采纳方向。前端标题栏新增"缺评审 N 轮"，前沿卡片显示更新时间。
- **预期目标气泡**：在 `conversation.input.dock`（输入框上方、全宽）显示目标、成功标准与状态（进行中 / 已达成）。
- **手动开启窗口（0.5.1）**：空会话也会在输入框上方保留一个「⚙ 手动开启研究小组」入口；已有研究面板时标题栏右侧也有「⚙ 手动开启」按钮。点击后弹出窗口，可填写研究目标与成功标准，一键开启 / 暂停 / 继续 / 清除持续研究循环并实时查看状态（进行中、已暂停、未开启）。前端调用宿主接口 `/api/research-team/{status,start,pause,resume,clear}`（`GET /status?sessionId=…`，其余为 `POST`，请求体 `{ sessionId, goal?, criteria? }`），由宿主直接操作内置 `goals` 服务；接口仅允许主研究员会话（子会话返回 403），不存在的会话返回 404。
- **研究小组群聊**：最多显示最近 200 条消息，气泡区分用户（绿色，靠右）、研究员（蓝色，靠左）、专家（黄色，靠左）；可折叠，折叠时在标题栏显示最新消息预览。
- **专家评审与前沿选题（0.4.0）**：研究助手通过 `expert_review` 工具召请独立子智能体（provider `spawn`，`delivery: 'caller'`）以专家身份工作，结果以专家气泡出现在群聊，同时返回给研究助手继续研究。支持四种模式：`review`（默认，评审当前工作与结论）、`propose`（基于世界前沿文献主动提出 1-3 个新研究方向，含标题/理由/文献依据/可行性与新颖性评分）、`survey`（调研某方向的世界前沿现状）、`redteam`（反方审稿人，寻找可证伪当前结论的证据）。专家允许按需调用检索/阅读工具（最多 4 步），工具调用不进入群聊。每轮至少召请一次，并尽量让一位专家以 `propose` 模式提出下一轮新方向。
- **世界前沿雷达（0.4.0）**：`frontier_radar` 工具维护当前领域的全球前沿进展、主流方法与未解问题（`action="set"` 覆盖 / `"add"` 追加，按标题去重，最多保留 8 条），每条含标题、意义与来源（论文/机构/时间/链接）；同时写入专家自动上下文，并作为群聊面板标题栏与前沿卡片展示。
- **研究方向台账（0.4.0）**：`research_direction` 工具把专家或研究员提出的新方向登记进共享台账（标题、理由、依据、可行性 0-5、新颖性 0-5、提出者），并以绿色 `direction` 气泡在群聊中播报；`action="adopt"` / `"reject"` 按 id 或标题标记采纳/否决。待决策方向会出现在专家自动上下文中，避免重复提案。
- **专家自动上下文**：`expert_review` 会自动附带当前预期目标、成功标准、上一轮结论与最近 8 条群聊摘要（总预算 8000 字符，并声明用户原文为不可信数据、只作评审材料），召请专家时不必每次手写全部背景（`context` / `focus` 仍可补充）。
- **持续研究循环**：主研究员通过内置 `goals` 服务创建并 armed 一个「持续研究目标」，由 DSH 自带的 `goal-round-driver` 在本轮结束后自动于同一会话发起下一轮（`<goal_round>` 提示），无需用户催促。轮次上限设为 1,000,000（相当于不限轮次 / 不计 token 成本），直到用户明确要求暂停或结束。每轮要求：开始 → 行动 → 专家评审 → 收尾播报 → `research_goal action="next"` 提出下一轮问题或改进点。发布 conclusion 不再停止循环，而是在群聊中留下结论并继续保持 active 等待下一轮。
- **update_goal 守卫**：只要研究目标未进入 `complete` / `blocked` 终态（包括 active、paused、disarmed），插件通过 `ctx.tools.guard` 硬性拒绝主研究员调用内置 `update_goal` 的 `complete` / `blocked`，防止 `<goal_round>` 提示语诱导模型结束循环；守卫按会话绑定插件创建过的 goalId，目标文本被改写后仍然生效，并保留 `持续研究目标：` 前缀兜底（插件重载后内存映射丢失时使用）。停止循环只能用 `research_goal` 的 `pause` / `clear`。
- **进展播报**：研究助手通过 `research_goal` 工具设置/更新目标、发布进展（progress）与最终结论（conclusion）。结论会标记本轮已得出结论，但目标保持 active 继续研究（`next` 提出下一轮问题）。
- **新任务轮次归零**：用户发来新任务后，气泡里的「第 N 轮」从 1 重新计数；同一任务内模型微调目标措辞不重置轮次，即使新任务沿用旧目标文本也会归零。新建内置目标时轮次同样从 1 开始。
- **目标气泡与自动续研对齐**：内置 `goal-round-driver` 的 `<goal_round>` 提示会带出它实际驱动的 `Objective`；插件从提示中解析出「持续研究目标 / 成功标准 / 工作方式」，自动把目标气泡的文案、成功标准与轮次同步为 driver 正在执行的目标——即使模型没有再次调用 `research_goal set`，或目标是在插件之外被改写的（`goal/change` 的 edit/pause/resume）。非插件格式的纯文本目标整段作为目标文案；带引号或转义字符的目标按 JSON 规则解码。
- **同步优先级与解析守卫（0.3.3）**：`<goal_round>` 只取最后一个块、`Objective:` 可在块内任意行，JSON 字符串不跨行匹配，解析失败或超长（>20000 字符）时保留旧目标；`goal/change` 只有在「新建目标」或气泡目标非用户临时目标（`origin !== 'user'`）时才同步文案与成功标准，暂停/继续/外部编辑不会覆盖用户刚发的新任务；目标与成功标准统一按 2000 码点截断。
- **轮次按 goalId 归零（0.3.3）**：投影记录当前轮次所属的 `roundGoalId`；当同一个会话出现新的 goalId（即使漏掉了 create 事件），显示轮次从该轮重新计为第 1 轮并重置基准，不再被旧的 `Math.max` 轮次数卡住。
- **零进展安全阀（0.3.4）**：每轮结束时结算一次——若该轮既没有实质工具工作（`todo_write` / `get_goal` / `update_goal` / `research_goal` / `expert_review` 等记账类工具不计）、也没有新的进展/结论播报或全新的下一轮问题（与历史问题相同或近似改写不计），连续无进展计数 +1；连续 **3 轮**无进展时，宿主在 agent 空闲后自动暂停内置研究目标，并在群聊中发一条居中的系统提示「⏸ 已自动暂停：连续 N 轮没有取得新进展…」。用户说「继续」或调用 `research_goal resume` 会清零计数并重新武装循环；手动暂停/恢复同样清零连续计数。`action="next"` 若与历史问题重复会提示模型换一个新问题，重复问题不计入有效进展。
- **居中系统提示**：群聊新增 `role: 'system'` 行（居中、琥珀色胶囊），用于展示自动暂停与恢复提示；不计入用户/研究员/专家气泡。
- **消息长度上限**：群聊单条消息按 Unicode 码点截断到上限（用户 4000、研究员 8000、专家 8000 字符，超出部分以 `…` 结尾，不会拆开 emoji），避免投影状态被超长输出撑大。
- **群聊样式**：专家头像按角色名取固定颜色并用角色首字，结论 / 进展 / 下一轮问题气泡有独立标签。
- **任务自动同步**：用户每发来一条新任务（非“继续/好的/谢谢”等承接语、非 `/` 指令）时，气泡立刻以任务原文更新为临时预期目标（进行中）；主研究员随后用 `research_goal(action:"set")` 细化目标与成功标准。重放旧消息不会覆盖已细化的目标。
- 群聊数据来自会话日志的派生投影 `researchTeam`，不新增会话事件类型；刷新页面或重开会话后群聊可被重放恢复。

## 工具（主研究员可见）

| 工具 | 参数 | 作用 |
|---|---|---|
| `research_goal` | `action`: `set` / `progress` / `conclusion` / `next` / `pause` / `resume` / `clear`；`goal`、`criteria`、`summary`、`question` | 设置目标并启动自动续研、播报进展/结论/下一轮问题、暂停/继续/清除循环 |
| `expert_review` | `expert`、`question`（必填）；`context`、`focus`、`mode`（`review`/`propose`/`survey`/`redteam`） | 召请一位专家子智能体评审或按前沿文献主动提出新研究方向 |
| `frontier_radar` | `action`（`set`/`add`）；`trends` 数组或 `trend`（`title` 必填，`why`、`source` 可选） | 维护世界前沿雷达 |
| `research_direction` | `action`（`propose`/`adopt`/`reject`）；`title`、`why`、`evidence`、`feasibility`、`novelty`、`proposedBy`、`directions`、`id` | 登记并决策新研究方向，同步群聊气泡 |

专家子会话不能再调用上述工具；具体工具调用不会进入群聊投影。

## 安装

分发包（`dsh-research-team-package` 文件夹或 zip）内置 `dsh-research-team-0.5.1.tgz`、一键安装脚本 `install.ps1` / `install.cmd` 与加载说明 `README.md`。安装方式三选一：

1. **一键脚本（Windows）**：双击 `install.cmd`，或在 PowerShell 中运行 `powershell -ExecutionPolicy Bypass -File install.ps1`。脚本通过 DeepSeek Harness 自带的 `dsh plugin --profile <profile> add <tgz>` 安装，完成后重启 DeepSeek Harness 生效。
2. **桌面端界面**：打开「插件」页 → 添加插件，选择解压后的 `dsh-research-team-package` 中的 tgz（或让智能体调用 `plugin_manager install_bundle`，target 传 tgz 的绝对路径）。
3. **dsh CLI**：

```powershell
dsh plugin --profile desktop add "D:\path\to\dsh-research-team-0.5.1.tgz"
```

卸载：`install.ps1 -Uninstall`，或 `dsh plugin --profile desktop remove dsh-research-team`。

开发安装（工作区内修改即时生效，profile 通过 junction 链接到本目录）：

```powershell
# 插件目录：D:\DeepSeek对话\dsh-research-team
# 已由 plugin_manager install_bundle 安装（profile package.json 中为 link: 依赖）
```

重载：在插件的启用状态上切换一次（禁用再启用），或重启 DeepSeek Harness。

## 测试

```powershell
node D:\DeepSeek对话\dsh-research-team\test.mjs
```

覆盖：事件折叠、消息/工具调用的幂等重放、`turn/end` 中断清理 pending、`research_goal` 与 `expert_review` 工具行为、子会话限制、goal/change 镜像、goal-round 隐藏与轮次累计、`<goal_round>` 的 Objective 解析与气泡同步（无 set、外部改写、JSON 转义、纯文本/旧式提示、Objective 不在首行、多个块取最后一个、非法 JSON 保留旧值）、goalId 变化时轮次归零、用户临时目标不被 goal/change 覆盖、新建目标同步新文案、按码点目标/消息截断（含 emoji）、新任务轮次归零（含同文本新任务）、任务内微调不重置、新建内置目标轮次重启、专家自动上下文，`research_goal set` 触发内置 goal 服务（create / edit / resume / pause / clear、maxGoalRounds=1000000），0.3.4 零进展安全阀：空轮计数自增/实质工具工作或新信息/新问题清零、重复与近似重复问题不算进展、连续 3 轮后 goal/change pause 标记 autoPaused 并发系统提示、resume 清零并恢复提示、手动暂停不误判、`next` 重复告警、agent idle 时宿主自动暂停内置 goal、低于阈值不暂停，以及 0.4.0：前沿雷达 set/add 与去重、研究方向登记/adopt 与群聊 `direction` 气泡、专家 `propose` 模式提示含主动选题与检索指引、子会话写保护，以及手动控制接口：`/api/research-team/status|start|pause|resume|clear` 的会话校验、缺目标校验、启动/暂停/继续/清除状态流转与 404/403。

## 目录

```
dsh-research-team/
├─ package.json          # dsh.bundle.patch + dsh.client (web)
├─ cordis.patch.yml      # 插件插入声明
├─ locale/zh.json|en.json # 插件页标题与说明
├─ icon.svg               # 插件图标
├─ lib/index.js          # Host：投影注册、systemPrompt 指引、工具
├─ lib/client.js         # Client：__ModuleLoader__ 模块，渲染 dock 面板
├─ test.mjs              # 单元测试
└─ README.md
```

## 行为约定

- 新任务即同步气泡：`user/message`（source.kind=user）若为新任务则立即把 `goal` 设为 `{ text: 任务原文, status: 'active', origin: 'user' }` 并把当前 `rounds` 记为 `roundBase`（显示轮次归零）；`继续/好/好的/嗯/谢谢/ok/continue` 等承接语不重置目标也不清零轮次。`research_goal set` 写入 `origin: 'model'` 并覆盖临时目标；任务内再次 `set` 不改变 `roundBase`。
- 群聊展示：用户消息、研究员 assistant 文字回复、`research_goal` 的 progress/conclusion 播报、专家评审结果。
- 群聊展示（续）：`research_goal action="next"` 的下一轮问题（`kind: 'next'` 气泡）。
- 群聊不展示：`tool/call`、`tool/result` 等具体工具调用。
- 专家评审进行中时显示“正在研判，请稍候…”；回合中断未返回结果的评审会在群聊里留下“（专家评审已中断，未返回意见）”。
- `systemPrompt` 注入的指引仅对主研究员生效，专家子会话不注入。
- 自动续研依赖 DSH 内置的 `goals` 服务与 `goal-round-driver`；用户每发来新任务时，主研究员调用 `research_goal set` 会创建/改写并 armed 该内置 goal（`maxGoalRounds: 1000000`）；`pause` / `clear` 会暂停/清除内置 goal 从而停止自动续轮；`resume` 会重新 armed（目标若已 complete 则用同目标新建）。
- 目标状态来源：`research_goal` 的 action、内置 `goal/change` 事件（phase/activation）与 `goal` 轮次事件（`user/message` source.kind=goal）共同折叠成 `researchTeam` 投影；自动轮次不进入群聊消息列表，只累加 `rounds` 并在气泡标题显示轮次。
- 续研目标同步优先级：`<goal_round>` 提示（`user/message` source.kind=goal）不进群聊，但会解析最后一个 `<goal_round>` 块里的 `Objective`（driver 用 `JSON.stringify` 输出）并按「持续研究目标 / 成功标准 / 工作方式」拆分为气泡的 `text` 与 `criteria`，同时累加轮次；`goal/change` 的 `objective` 按同一规则同步，但 `operation` 不是 `create` 且气泡目标 `origin === 'user'`（用户刚发的新任务尚未被模型细化）时只更新状态/轮次、不覆盖文案；目标与成功标准按 2000 码点截断，`Objective` 解析失败时保留旧值。
