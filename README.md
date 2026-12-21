# dsh-research-team 研究小组

DeepSeek Harness 插件：在会话输入框上方固定【预期目标】气泡，并提供一个微信群聊式的「研究小组」面板——用户、主研究员和研究过程中召请的专家子智能体都在同一条对话里发言，**具体的工具调用不进入群聊**。

## 功能

- **预期目标气泡**：在 `conversation.input.dock`（输入框上方、全宽）显示目标、成功标准与状态（进行中 / 已达成）。
- **研究小组群聊**：最多显示最近 200 条消息，气泡区分用户（绿色，靠右）、研究员（蓝色，靠左）、专家（黄色，靠左）；可折叠，折叠时在标题栏显示最新消息预览。
- **专家评审**：研究助手通过 `expert_review` 工具召请独立子智能体（provider `spawn`，`delivery: 'caller'`）以专家身份评审当前工作，评审结果以专家气泡出现在群聊，同时返回给研究助手继续研究。
- **持续研究循环**：主研究员通过内置 `goals` 服务创建并 armed 一个「持续研究目标」，由 DSH 自带的 `goal-round-driver` 在本轮结束后自动于同一会话发起下一轮（`<goal_round>` 提示），无需用户催促。轮次上限设为 1,000,000（相当于不限轮次 / 不计 token 成本），直到用户明确要求暂停或结束。每轮要求：开始 → 行动 → 专家评审 → 收尾播报 → `research_goal action="next"` 提出下一轮问题或改进点。发布 conclusion 不再停止循环，而是在群聊中留下结论并继续保持 active 等待下一轮。
- **进展播报**：研究助手通过 `research_goal` 工具设置/更新目标、发布进展（progress）与最终结论（conclusion）。结论会标记本轮已得出结论，但目标保持 active 继续研究（`next` 提出下一轮问题）。
- **任务自动同步**：用户每发来一条新任务（非“继续/好的/谢谢”等承接语、非 `/` 指令）时，气泡立刻以任务原文更新为临时预期目标（进行中）；主研究员随后用 `research_goal(action:"set")` 细化目标与成功标准。重放旧消息不会覆盖已细化的目标。
- 群聊数据来自会话日志的派生投影 `researchTeam`，不新增会话事件类型；刷新页面或重开会话后群聊可被重放恢复。

## 工具（主研究员可见）

| 工具 | 参数 | 作用 |
|---|---|---|
| `research_goal` | `action`: `set` / `progress` / `conclusion` / `next` / `pause` / `resume` / `clear`；`goal`、`criteria`、`summary`、`question` | 设置目标并启动自动续研、播报进展/结论/下一轮问题、暂停/继续/清除循环 |
| `expert_review` | `expert`、`question`（必填）；`context`、`focus` | 召请一位专家子智能体评审并返回文字意见 |

专家子会话不能再调用这两个工具；具体工具调用不会进入群聊投影。

## 安装

分发包（`dsh-research-team-package` 文件夹或 zip）内置 `dsh-research-team-0.2.0.tgz`、一键安装脚本 `install.ps1` / `install.cmd` 与加载说明 `README.md`。安装方式三选一：

1. **一键脚本（Windows）**：双击 `install.cmd`，或在 PowerShell 中运行 `powershell -ExecutionPolicy Bypass -File install.ps1`。脚本通过 DeepSeek Harness 自带的 `dsh plugin --profile <profile> add <tgz>` 安装，完成后重启 DeepSeek Harness 生效。
2. **桌面端界面**：打开「插件」页 → 添加插件，选择解压后的 `dsh-research-team-package` 中的 tgz（或让智能体调用 `plugin_manager install_bundle`，target 传 tgz 的绝对路径）。
3. **dsh CLI**：

```powershell
dsh plugin --profile desktop add "D:\path\to\dsh-research-team-0.2.0.tgz"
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

覆盖：事件折叠、消息/工具调用的幂等重放、`turn/end` 中断清理 pending、`research_goal` 与 `expert_review` 工具行为、子会话限制、goal/change 镜像、goal-round 隐藏与轮次累计，以及 `research_goal set` 触发内置 goal 服务（create / edit / resume / pause / clear、maxGoalRounds=1000000）。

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

- 新任务即同步气泡：`user/message`（source.kind=user）若为新任务则立即把 `goal` 设为 `{ text: 任务原文, status: 'active', origin: 'user' }`；`继续/好/好的/嗯/谢谢/ok/continue` 等承接语不重置目标。`research_goal set` 写入 `origin: 'model'` 并覆盖临时目标。
- 群聊展示：用户消息、研究员 assistant 文字回复、`research_goal` 的 progress/conclusion 播报、专家评审结果。
- 群聊展示（续）：`research_goal action="next"` 的下一轮问题（`kind: 'next'` 气泡）。
- 群聊不展示：`tool/call`、`tool/result` 等具体工具调用。
- 专家评审进行中时显示“正在研判，请稍候…”；回合中断未返回结果的评审会在群聊里留下“（专家评审已中断，未返回意见）”。
- `systemPrompt` 注入的指引仅对主研究员生效，专家子会话不注入。
- 自动续研依赖 DSH 内置的 `goals` 服务与 `goal-round-driver`；用户每发来新任务时，主研究员调用 `research_goal set` 会创建/改写并 armed 该内置 goal（`maxGoalRounds: 1000000`）；`pause` / `clear` 会暂停/清除内置 goal 从而停止自动续轮；`resume` 会重新 armed（目标若已 complete 则用同目标新建）。
- 目标状态来源：`research_goal` 的 action、内置 `goal/change` 事件（phase/activation）与 `goal` 轮次事件（`user/message` source.kind=goal）共同折叠成 `researchTeam` 投影；自动轮次不进入群聊消息列表，只累加 `rounds` 并在气泡标题显示轮次。
