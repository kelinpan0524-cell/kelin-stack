---
name: kelin-delegate
description: 把边界清楚的单次任务委托给外部 CLI（codex、antigravity、zcode 无头），带回结构化结果并能续接追问；可按个人、宿主和阶段设置助手、模型、思考强度与时限，按角色记忆交给谁（review 审查、critique 挑刺、diagnose 会诊、implement 实现），读类角色强制只读沙箱。用户说“交给 codex 审”“让另一个模型看看”“双模型会诊”“委托实现”时使用。
disable-model-invocation: true
---

> 命令里的 `$SKILL_DIR` 指本 Skill 所在目录的绝对路径，执行前先替换成实际路径。

# 委托

一次委托一个边界清楚的任务。任务文本会发给所选 CLI 的模型服务商并可能产生费用——**密钥、凭据、客户数据不进提示词**。**外部 agent 的自报结果不是证据**：调用方负责检查工作区有没有越界改动、跑真实验证。

## 第一次怎么问，以后怎么改

在开始任务前看 `kelin-mode` 的 `askStagePreferences`，单独使用时运行下方 `show`。为 true 时先展示本机可用助手和建议分工，用一句话询问是否采用、修改或暂用默认。举例，“计划复审和交付审查交给 Codex，其余我来做。按这个分工保存吗？” 按实际预览提问，别重复问每个环节。用户确认后先改指定项，再执行 `accept`。未同意保存就不写入，同一任务不反复问。之后用户随时能说“只把复审改成高思考”“看看我的分工”“恢复开发默认设置”。复盘发现问题时给调整建议，经同意再保存。

```sh
node "$SKILL_DIR"/scripts/delegate.mjs onboard --scan
node "$SKILL_DIR"/scripts/stages.mjs show
node "$SKILL_DIR"/scripts/stages.mjs set plan-review --runner codex --model gpt-6.3-astra --reasoning-effort max
node "$SKILL_DIR"/scripts/stages.mjs set build --runner antigravity --timeout 3600
node "$SKILL_DIR"/scripts/stages.mjs accept
node "$SKILL_DIR"/scripts/stages.mjs set review --host workbuddy --runner codex --reasoning-effort high
node "$SKILL_DIR"/scripts/stages.mjs reset review --host workbuddy
```

- 每个人的分工只存自己电脑的 `~/.kelin/delegate.json`。不加 `--host` 修改通用分工，加上它只改指定宿主（codex、antigravity、hermes、workbuddy、zcode）。`show` 展示使用中的选择。当次明确指定优先，其次是宿主单独设置、个人通用设置、原有对应角色和默认值。切换助手会清空旧助手的专用参数。重置某一项不影响其他阶段。不要把个人设置写进项目或复制给别人。
- `show` 列出全部阶段。`design` 写计划，`plan-review` 独立复审计划，`review` 审交付。计划复审和交付审查默认 Codex，保留旧的 critique、review、implement 分工。新用户其余环节默认由当前助手处理。可选 `host`、`codex`、`antigravity`，仅可写阶段还能选 `zcode`。Hermes 开发不派给 agy，统一由 Hermes 接回。Hermes 里手动调用命令要带 `--host hermes`。
- 每次开工或续做先读当前 `assignment` 和 `planReview`，按 `delegate.mjs run --stage <阶段> --workspace "$PWD" --prompt "任务和边界"` 派工，必要时显式带 `--host`。先用 `--dry-run` 核对参数。外部只读任务由主助手核实回包、写入产物，验证与发布授权照常检查。选择当前助手复审时，须开独立只读子代理，作者不自签。
- Codex 和 agy 支持模型与思考强度，按所选模型实际支持的档位设置。当前助手沿用自身模型。阶段分工不授予外发敏感资料、花钱、写生产或发布的权限。

## 四个角色

| 角色 | 用途 | 权限 |
| --- | --- | --- |
| `review` | 独立代码审查 | 只读（codex `-s read-only`；agy 无头默认拒写） |
| `critique` | 动手前的方案挑刺 | 只读 |
| `diagnose` | 疑难会诊，可配双路各出一份 | 只读 |
| `implement` | 按已确认方案实现 | 可写（codex workspace-write；agy accept-edits） |

角色交给谁存在 `~/.kelin/delegate.json`（与 `~/.kelin/preferences.md` 分工：前者保存角色和阶段分工，后者是通用偏好）。用户说“以后 review 都交给 codex”时保存：

```sh
node "$SKILL_DIR"/scripts/delegate.mjs config --set-role review=codex
node "$SKILL_DIR"/scripts/delegate.mjs config --set-role "diagnose=codex,antigravity"
node "$SKILL_DIR"/scripts/delegate.mjs config --set-role critique=host
```

## 跑

```sh
node "$SKILL_DIR"/scripts/delegate.mjs run --role review --workspace "<项目绝对路径>" --timeout 600 --prompt "<目标、边界、完成标准与真实验证命令>"
node "$SKILL_DIR"/scripts/delegate.mjs onboard --scan   # 看本机装了哪些 CLI
```

- 输出固定 JSON：`status / runner / session_id / resumable / workspace_dirty_after / response`（`role=review` 额外返回从完整未截断输出提取的 `verdict: CLEAN | FINDINGS | MISSING`；`runner=codex` 额外回显实际使用的 `model` 与 `reasoning_effort`）；
- `codex` runner 全部角色（含 `resume` 续接）默认显式传递 `-m gpt-6.3-astra` 与 `-c model_reasoning_effort="max"`；需要临时覆写时传 `--model <模型>` / `--reasoning-effort <档位>`，agy 对应 `--model` 和 `--effort`；
- `review` 和 `critique` 都要求只拦已证实的 P0/P1，仅有 P2/P3 立即放行。首轮调用时，若存在仓库审查契约 `REVIEW.md`，`delegate.mjs` 自动将其附在提示词末尾以减少假想边界争论：Git 仓库默认只读取基线分支（`origin/main`/`main` 或 `--review-policy-ref`）中的权威版本，防止待审分支篡改自己的审查口径；需显式使用工作区未合入版本时加 `--allow-worktree-review-policy`；续接会话（`--session`）不重复注入，传 `--no-review-policy` 可关闭；
- `NEEDS_ROLE_CHOICE`（退出码 12）：这个角色还没选过，把 candidates 给用户看、问一次再存；
- `USE_HOST`（退出码 13）：由当前助手处理。复审须另开独立只读子代理；
- 读类角色回来后核对 `workspace_dirty_after` 为空（自己落的 `.kelin-delegate-last.md` 除外）；有越界改动按红线处理；
- zcode 无头无法强制只读，读类角色拒绝使用它。

## agy 长任务和恢复

给 agy 派发耗时开发、检查或复审时，优先加 `--background`。已有前台调用继续同步等待。先按 `mode status` 和 `stages.mjs show` 确认当前阶段、分工、工作区和授权。以下示例假设当前目录是目标项目，`SKILL_DIR` 是 kelin-delegate 技能的绝对路径，宿主是 Codex，开发已分给 agy。

```sh
D="$SKILL_DIR/scripts/delegate.mjs"
node "$D" run --stage build --host codex --background --workspace "$PWD" --prompt "只修改已批准的导出逻辑，补最后一行的回归测试"
```

1. `STARTED` 只表示已排入执行。保存 `job`，在同一台机器、同一系统账号和工作区查询。新会话丢了编号可直接列出任务。`RUNNING` 表示监管进程仍在，`updated_ms` 记录最近一次收到进度的时间，长时间思考可能没有新消息。
2. 同一工作区同一轮相同请求返回原任务。确实需要新一轮时，核对旧结果后用不同的 `--key` 区分。同一项目中的前台和后台开发共用写锁。`BUSY` 或 `UNTRACKED` 时先查旧任务，禁止重复派工。`--dry-run` 不启动任务。
3. 只有 `result` 的 `SUCCESS` 和非空响应可进入人工核对。审查还要检查结论和证据。检查实际改动并重新验收，不凭进程退出码或模型自述放行。

```sh
node "$D" status --workspace "$PWD"
JOB="替换为任务编号"
node "$D" status --workspace "$PWD" --job "$JOB"
node "$D" result --workspace "$PWD" --job "$JOB"
```

`AGY_TIMEOUT` 表示 agy 自身超时，`WATCHDOG_TIMEOUT` 表示外层等待超时，`RUNNER_ERROR` 为执行错误，`INVALID_RESULT` 为缺失或无效回复。`INTERRUPTED` 表示监管进程已中断。先检查已有改动、测试和任务进程。若旧任务仍在运行或无法确认，停止派工。确认已停止后，用新指令描述**剩余工作**，可选择新的等待时限。捕获到会话编号时续接原会话，缺失时用新指令发起新会话。原任务只允许续做一次，后续查询新编号。

```sh
node "$D" resume --workspace "$PWD" --host codex --job "$JOB" --confirm-stopped --prompt "导出逻辑已改好。只补最后一行的回归测试"
```

如果已经人工接手、无需续做或项目已切换流程，确认旧进程全部停止后，可执行 `node "$D" release --workspace "$PWD" --job "$JOB" --confirm-stopped`。它只释放指定旧任务占用的写入位置，保留记录，不启动任务，也不代表通过验收。前台异常退出只可释放，无法用后台接口续接。

后台仅支持 agy 的 `stream-json` 模式。受宿主进程管理影响，不能保证重启后仍运行。个人目录 `~/.kelin/jobs/` 保存任务状态和有限长度的最终回复，不保存原始事件流。模型可能在回复里复述输入，禁止提交或传入凭据、真实业务资料。

## 前台会话续接

```sh
node "$SKILL_DIR"/scripts/delegate.mjs run --role review --workspace "<原路径>" --timeout 600 --session <上次的 session_id> --prompt "<只发新信息，不重复任务>"
```

codex 与 antigravity 都支持续接（实测）；zcode 不支持，`resumable: false` 时开新任务补背景。

## 委托提示词五要素

目标与边界（不该动什么）、完成标准、入口线索（1-4 个已确认文件）、真实验证命令（从仓库配置确认，不写空泛的“跑测试”）、汇报格式（改动文件 / 验证结果 / 未完成项）。

委托 `review` 须写明口径：只拦有可达触发、后果与证据的真实 P0/P1（纯假设与风格归 P2/P3）；常态 2 轮、收敛可定点复验至多 4 轮，复审只带上轮未关闭项、修复 diff 对比范围与验证证据（核对关闭情况及补丁直接回归，禁重扫全仓新挖坑）。

代码审查（`--role review`）的输出契约追加末行裁决：报告最后一行必须是机器可读裁决——无发现写 `CLEAN`、有发现写 `FINDINGS`；末行缺失或为空 = 审查失败，按 `kelin-review` 的"审查失败显性化"处理，禁止解读为"无发现"。`delegate.mjs` 在截断长 `response` 之前即从完整原文末尾提取结构化 `verdict` 字段（`CLEAN` / `FINDINGS` / `MISSING`），同时保留头部与尾部，末行裁决不会被截掉。

每次委托都有时限。agy 开发默认 60 分钟，只读检查 30 分钟，其他外部助手 10 分钟。可按阶段调整，临时用 `--timeout <秒>` 覆盖。上层执行器也要允许这段时间，长任务转后台等待。不要用短轮询时间替代任务时限。

agy 超时、报错、无效回包或空回复都算失败。查看 `timed_out`、退出码和去敏后的错误，先核对实际改动和旧任务是否停止，避免重复执行。只补做未完成部分。审查失败不能签通过回执。

## 下游衔接

| 下一步 | 去哪 |
| --- | --- |
| review 返回 Must Fix | 逐条回读代码确认成立（`kelin-review` 回读剔除），交回实现方修 |
| critique 返回事实错误 | 改进方案后回 `kelin-plan` |
| implement 完成 | `kelin-verify` 亲跑验收 + `kelin-review` 自审，不信自报 |
| 同一根因连续两轮无进展 | 停止返工并带证据报人拍板（需继续查因时转 `kelin-correctness`） |
