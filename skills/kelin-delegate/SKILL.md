---
name: kelin-delegate
description: 把单次任务委托给外部 CLI（codex/antigravity/zcode），按阶段或角色派工并带回结构化结果，读类只读。说“交给 codex 审”“双模型会诊”时用。
disable-model-invocation: true
---

> 命令里的 `$SKILL_DIR` 指本 Skill 所在目录的绝对路径，执行前先替换成实际路径。

# 委托

一次委托一个边界清楚的任务。任务文本会发给所选 CLI 并可能产生费用——**密钥、凭据、客户数据不进提示词**。**外部自报不是证据**：调用方核对改动并跑真实验证。

## 阶段分工（主入口）

开工前看 `kelin-mode` 的 `askStagePreferences`（或运行 `stages.mjs show`）。为 true 时展示本机可用助手和默认分工，一句话问一次是否采用或调整；确认后再执行 `accept`，未同意不写入，个人设置只存本机 `~/.kelin/delegate.json`。

```sh
node "$SKILL_DIR"/scripts/delegate.mjs onboard --scan
node "$SKILL_DIR"/scripts/stages.mjs show
node "$SKILL_DIR"/scripts/stages.mjs set plan-review --runner codex --model gpt-6.3-astra --reasoning-effort high
node "$SKILL_DIR"/scripts/stages.mjs set build --runner antigravity --timeout 3600
node "$SKILL_DIR"/scripts/stages.mjs accept
node "$SKILL_DIR"/scripts/stages.mjs reset review --host workbuddy
node "$SKILL_DIR"/scripts/stages.mjs backend t3
node "$SKILL_DIR"/scripts/stages.mjs machine set workstation --env-id <env-id> --wake-url https://host.tail.ts.net:10000/__wake
node "$SKILL_DIR"/scripts/stages.mjs machine list
```

- 优先级：当次参数 > `--host <codex|antigravity|hermes|workbuddy|zcode>` 宿主设置 > 通用阶段设置 > 旧角色设置 > 默认值（`plan-review`/`review` 默认 Codex，其余由当前助手处理）。
- 切换助手会清空旧助手专用参数；可写阶段还可选 `zcode`，读类角色禁止 `zcode`；Hermes 手动调用带 `--host hermes`（涉敏业务仓开发不派给 agy）；当前助手自审须另开独立只读子代理。
- **可选 T3 Code 联动**：可写 `implement` 阶段（`build`/`refine`/`prototype`）可加 `--backend t3`（支持 `codex`/`antigravity`/`hermes`/`pi`，经 `t3 thread start/send --wait --json -` 同步执行并自动跳过 `settings.json` 的 `hiddenModels`，不支持 `--background`），并可配 `--machine <名>` 读取 `~/.kelin/delegate.json` 的 `machines` 映射与私有网 `wakeUrl`（未配置、远端 `environmentId` 或唤醒失败一律 fail-closed，绝不静默回退本机）；可用 `stages.mjs backend [show|cli|t3|reset] [--host HOST]` 切换全局或宿主默认后端，用 `stages.mjs machine <list|set|remove>` 全命令行管理主机映射；所有只读角色（`review`/`critique`/`diagnose`，含 `--session` 与 `--dry-run`）强制拦截 `--backend t3`，继续使用 CLI 只读沙箱。T3 工作流模板与隔离 Antigravity 插件可由 `./install.sh --host t3code --scope user` 按需装卸。
- 派工主命令：`node "$SKILL_DIR"/scripts/delegate.mjs run --stage <阶段> --workspace "$PWD" --prompt "<任务与边界>"`（先 `--dry-run` 核对）。

## 角色与向后兼容

| 角色 | 用途 | 权限 |
| --- | --- | --- |
| `review` | 独立代码审查 | 只读（codex `-s read-only`；agy `--mode plan`） |
| `critique` | 动手前方案挑刺 | 只读 |
| `diagnose` | 疑难会诊，可配双路各出一份 | 只读 |
| `implement` | 按已确认方案实现 | 可写（codex `workspace-write`；agy `accept-edits`） |

工作流阶段优先用 `stages.mjs set`；按角色调用 `--role` 与 `config --set-role` 继续向后兼容写入（含 `diagnose` 多执行器）：

```sh
node "$SKILL_DIR"/scripts/delegate.mjs config --set-role review=codex
node "$SKILL_DIR"/scripts/delegate.mjs config --set-role "diagnose=codex,antigravity"
node "$SKILL_DIR"/scripts/delegate.mjs run --role review --workspace "<绝对路径>" --timeout 600 --prompt "<任务与验收>"
```

## 运行契约与会话续接

```sh
node "$SKILL_DIR"/scripts/delegate.mjs run --role review --workspace "<原路径>" --timeout 600 --session <session_id> --prompt "<仅发新信息>"
```

- 返回固定 JSON：`status / runner / session_id / resumable / workspace_dirty_after / response`；`review` 从未截断原文末行提取 `verdict: CLEAN | FINDINGS | MISSING`（末行缺失按审查失败处理，严禁当无发现）。
- `codex` 默认传 `-m gpt-6.3-astra` 与 `--effort <LEVEL>`（首轮与 `resume` 续接一致）：`review` 阶段/角色默认 `xhigh`，`plan-review` 及其他 Codex 阶段/角色默认 `high`；可在 `~/.kelin/delegate.json` 持久化调整，或用 `--model` / `--reasoning-effort` 临时覆写（高风险/复杂任务可显式升档 `--reasoning-effort max`；agy 对应 `--model` / `--effort`）。
- 首轮 `review`/`critique` 自动注入仓库基线分支的 `REVIEW.md`（防待审分支改口径；未合入版本加 `--allow-worktree-review-policy`，跳过加 `--no-review-policy`，`--session` 不重复注入）。
- `NEEDS_ROLE_CHOICE`（退出码 12）问一次再存；`USE_HOST`（退出码 13）由当前助手处理。读类回来核对 `workspace_dirty_after` 为空。codex 与 agy 支持 `--session` 续接，zcode 不支持。
- 默认时限：agy 开发 60 分钟、只读 30 分钟，其他 10 分钟（`--timeout <秒>` 覆盖）；超时、报错或空回包均判失败，先查改动与进程再续做。
- agy 耗时任务优先加 `--background`，状态查询、写锁、中断恢复与 `release` 见 [references/agy-jobs.md](references/agy-jobs.md)。

## 提示词五要素与下游衔接

提示词写清目标边界、完成标准、入口、验证与汇报，并前加载已查清分析减少重探，禁带原始密钥、客户数据或私人记忆。`review` 只拦有证据的 P0/P1，末行写 `CLEAN` 或 `FINDINGS`。

| 下一步 | 去哪 |
| --- | --- |
| review 返回 Must Fix | 逐条回读代码确认成立（`kelin-review`），交回实现方修 |
| critique 指出事实错误 | 修订方案后回 `kelin-plan` |
| implement 完成 | `kelin-verify` 亲跑验收 + `kelin-review` 自审 |
| 同一根因连修两轮无进展 | 停下带证据交人拍板（需续查转 `kelin-correctness`） |
