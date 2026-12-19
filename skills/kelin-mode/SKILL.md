---
name: kelin-mode
description: 工程总入口与自动编排：用“kelin mode setup”接入仓库，用“kelin mode”按九条剧本自动路由、推进门禁并按需读专职技能。
---

# kelin-mode

> 命令里的 `$SKILL_DIR` 指本 Skill 所在目录的绝对路径，执行前先替换成实际路径。

目标：**新手只要说一句“kelin mode setup”或“用 kelin mode 做 X”，agent 自动选路、导入配套 skill 并按门禁推进。**

安装后默认仅常驻 4 个核心入口（`kelin-mode` / `kelin-verify` / `kelin-review` / `kelin-ship`），其余 37 个专职技能设为静音以压低开场上下文。路由、阶段 `activeSkills` 或用户点名用到专职技能时，按 `"$SKILL_DIR"/../<skill>/SKILL.md` 直接读取对应技能文件（Hermes 用 `kelin_skill` 工具），完整阶段与判定明细见 [references/routing.md](references/routing.md)。

按需读取的 37 个静音专职技能（路径均为 `"$SKILL_DIR"/../<skill>/SKILL.md`）：
- **规划**：`kelin-goal`、`kelin-product`、`kelin-grill`、`kelin-plan`、`kelin-deepsearch`、`kelin-blast-radius`、`kelin-map`、`kelin-legacy`、`kelin-multirepo`、`kelin-ci`
- **执行**：`kelin-tdd`、`kelin-correctness`、`kelin-loop`、`kelin-refine`、`kelin-guard`、`kelin-safety`、`kelin-test-audit`
- **交付**：`kelin-delegate`、`kelin-audit`、`kelin-ui`、`kelin-unslop`、`kelin-brief`、`kelin-release`、`kelin-watch`、`kelin-decision-log`
- **上下文**：`kelin-recall`、`kelin-branches`、`kelin-agents`、`kelin-neat`、`kelin-reflect`、`kelin-principles`
- **验证与维护**：`kelin-evals`、`kelin-docs`、`kelin-verify-stack`、`kelin-verify-app`、`kelin-benchmark`、`kelin-health`

## 零门槛自动入口（kelin mode / setup / route）

| 你说什么 | 自动做什么 | 命令 |
| --- | --- | --- |
| “kelin mode setup”（首次接入/体检） | 先只读预览环境检查项（`AGENTS.md`、`.gitignore`、`kelin-policy.json`、`REVIEW.md`、`verify-*`、`pre-commit`、内存/安全/委托），确认后加 `--apply` 写入 | `node "$SKILL_DIR"/scripts/mode.mjs setup --root . [--host antigravity\|codex\|zcode\|workbuddy\|hermes] [--apply] [--with-verify-app] [--with-precommit] [--with-review-policy]` |
| “用 kelin mode 做 `<任务>`”（不懂选模式） | 自动检查是否需要 setup / 续跑、按 9 条剧本分流（`setup`/`audit`/`investigate`/`babysit`/`prototype`/`resume`/`legacy`/`fix`/`light`/`feature`）、标明 `readOnly`、判定是否先 `kelin-grill` 问清，并返回首阶段配套 `companionSkills` | `node "$SKILL_DIR"/scripts/mode.mjs route --task "<需求>" --root .` |
| 直接按任务开跑 | 若上一轮已到 `done`，再次 `init` 自动归档到 `.kelin/history/`；`init`/`status`/`advance` 会直接带出当前阶段 `activeSkills` 与人话摘要 | `node "$SKILL_DIR"/scripts/mode.mjs init --task "<需求>" --root .` |

## 什么时候用，什么时候别用

用：需求能进入实现/审查/修复/老项目改造，或第一次把仓库接入 kelin-stack。
别用：纯概念问答、直接动生产数据、或未确认的对外发布。

## 不知道做什么？先读这张表

| 你看到的情况 | 该做什么 | 不该做什么 |
| --- | --- | --- |
| 刚装好插件、第一次开仓库 | `mode.mjs setup --root .`（看清清单再 `--apply`） | 不要盲目手写规则或跳过检查 |
| 单文件低风险小修（未碰权限/数据/高危路径） | `kelin-mode light`（4 阶段，免写计划）或直接改 + `kelin-verify` | 扩到多文件/高危路径或已有 `plan.md` 须升 `feature` / 复审 |
| 2-5 个文件、需求清楚 | `kelin-plan` + `kelin-tdd` + `kelin-verify` | 复审一位即可 |
| 跨模块、动数据、对外接口 | `kelin-mode feature` | 不要跳过 map |
| 需求模糊 / 只给十几个字 | `kelin-grill` 先问透 + `kelin-goal` 写契约 | 不要边猜边写代码 |
| 同一问题反复失败 | `kelin-loop`（设上限） | 不要无限重试 |
| 只想知道哪里有问题 / 查原理不改代码 | `audit`（全仓体检）或 `investigate`（只读调研） | 不要改代码或建分支 |
| 做抛弃式原型 / 续做暂停 / 盯 PR | `prototype` / `resume` / `babysit`（见 [playbooks.md](references/playbooks.md)） | 不要硬套十阶段或绕过门禁 |
| 老仓库、迁移或跨仓 | `kelin-mode legacy`（多仓加 `kelin-multirepo`） | 不要两个仓同时改或大爆炸重写 |
| 前端界面 / AI 味文案 | 配套 `kelin-ui` / `kelin-unslop` | 不要只看代码或套话互换 |

plan / refine / verify 三档与子代理分工细节见 [references/routing.md](references/routing.md)。

## 九条剧本（5 主轨道 + 4 轻剧本）

| 剧本 | 适用 | 主链路 |
| --- | --- | --- |
| `light` | 仅单文件低风险小修 | intake → build → verify（含自动 `preflight`）→ done（扩围/高危升 `feature`） |
| `feature` | 加功能、改行为 | intake → map → design（跨模块含草图）→ build → verify → review → refine → ship → reflect → done |
| `fix` | 修 bug、回归 | intake → map → design → build（`tdd` + `guard`）→ verify → review → refine → ship → reflect → done |
| `legacy` | 老仓库改造、迁移 | intake → map（`feature-map.json`）→ design → build（切片）→ verify → review → refine → ship → reflect → done |
| `audit` | 只审不改（全仓体检） | intake → map（`feature-map.json`）→ audit（含覆盖声明）→ reflect → done |
| `investigate` | 只读查原理/比方案 | intake → investigate（`investigation.md`，只读）→ done |
| `prototype` | 抛弃式原型/真探针 | intake → prototype（`prototype.md`）→ done |
| `resume` | 续做 / 安全暂停交接 | intake → handoff（`handoff.md`）→ done |
| `babysit` | PR 值守/盯 CI/清分支 | intake → babysit（`babysit.md`）→ done |

模式由 `route` 在 intake 自动判定；轻剧本细则见 [references/playbooks.md](references/playbooks.md)。

## 状态机

状态存在 `.kelin/state.json`，每阶段退出条件是一组产物与脚本门禁，缺一项就不能 `advance`：

| 阶段 | 产物 | 配套校验脚本 |
| --- | --- | --- |
| intake | `.kelin/state.json` | `setup` / `route` / `agents-check` |
| map | `scope.md` 或 `feature-map.json` | `map-check.mjs` |
| audit | `audit.md`（仅 `audit` 模式） | `audit-check.mjs` |
| design | `goal.md` + `plan.md` + `plan-gate.json` | `goal-check`、`check-plan`、`plan-gate` |
| build | 代码与测试改动（不强制空壳 `build.md`） | 单测 / `guard-check` / `ratchet-check` |
| verify | `verify.json` + `acceptance.json`（`VERIFIED` + 指纹） | `run-acceptance.mjs` / `verify-*`（`light` 同步自动 `preflight`） |
| review | `review.md` | `gate-scan.mjs` + `review-check.mjs` |
| refine | 精简后的工作树（改码须重跑 `verify` 刷新指纹） | `run-acceptance.mjs` / `neat-check.mjs` |
| ship | 已检工作树与 PR 说明（不强制空壳 `ship.md`） | `neat-check.mjs` + `preflight.mjs` |
| reflect | 沉淀结论或关键决策（不强制空壳 `reflect.md`） | `decision-check.mjs` |

用脚本推进，**不要手改 `state.json` 绕过门禁**：

```sh
node "$SKILL_DIR"/scripts/mode.mjs route --task "你的需求" --root .
node "$SKILL_DIR"/scripts/mode.mjs init --task "你的需求" --root .
node "$SKILL_DIR"/scripts/mode.mjs status --root .
node "$SKILL_DIR"/scripts/mode.mjs advance --root .
```

## 按个人分工执行

`route`、`init`、`status`、`advance` 提示当前环节的 `assignment`，设计阶段还给出 `planReview`。首次看到 `askStagePreferences: true`，按 [kelin-delegate](../kelin-delegate/SKILL.md) 预览分工并一次询问，得到同意才保存。用户可随时查看、调整或重置某个阶段。

每次新开或恢复会话先查 `mode.mjs status` 和 `delegate.mjs status`。长时间运行的 agy 任务使用 [后台派工](../kelin-delegate/SKILL.md)，先查原任务再续做。未结束的写任务会暂缓推进和交付。

每个阶段先看分工，指定外部助手就用 `delegate.mjs run --stage <阶段>`，主助手亲自验证、落盘并推进。当前助手执行时遵守同样的权限和复审规则。若有 `stageError`，先修正配置，禁止猜测执行器。宿主识别不明时为命令传 `--host`。Hermes 的开发任务不派 agy，手动调用要带 `--host hermes`。

## 策略文件与个人偏好

根目录放 `kelin-policy.json`（`setup --apply` 会自动补默认模板，校验跑 `node "$SKILL_DIR"/scripts/policy-check.mjs kelin-policy.json`），定义 `autonomy.allow/ask`、`paths.writable/forbidden`、`checks.required`、`release`、`budget`。没有该文件时用默认边界，不扩大权限。

个人偏好：`node "$SKILL_DIR"/scripts/prefs.mjs get kelin-mode --host zcode`（按宿主替换，覆盖共享偏好但永不覆盖安全约束）。

## 每个阶段做什么

每阶段 `status`/`advance` 返回的 `activeSkills` 会提示默认调用的配套 skill（全表见 [references/routing.md](references/routing.md)）：

- **intake**：`ensure-workflow.mjs` 幂等检查 `AGENTS.md`，读 `kelin-policy.json` 与 `git status`，确定模式与风险；高风险先停。
- **map**：`kelin-map` 建/更新地图或 `scope.md`，`kelin-blast-radius` 算影响面。
- **design**：`kelin-goal` + `kelin-plan`（先切最小闭环分批上线，外部底座先跑 10 行真探针；跨模块出设计草图）。所有档位先按 `kelin-plan` 做独立复审，只剩 P2/P3 就放行。未获实施授权仍需等确认。
- **build**：`kelin-tdd` 红-绿-重构，修 bug 加 `kelin-guard`；每单元提交加当前宿主前缀。
- **verify**：写 `verify.json`，`run-acceptance.mjs` 产出绑定工作树指纹的 `acceptance.json`；有本地 `verify-*` 时优先执行，`light` 在 `verify → done` 前自动跑 `preflight.mjs --strict-gates --no-review`。任何失败回 build。
- **review**：`kelin-review` 自审 + `gate-scan.mjs`；常态 2 轮、收敛可定点复验（最多 4 轮，二审起只核未关闭项、修复 diff 与直接回归），打转或要决策立刻停下由人拍板。
- **refine**：`kelin-refine` 删多余代码与注释；改动代码后须重跑 verify 刷新工作树指纹。
- **ship**：`kelin-neat` 对齐文档 → `kelin-brief` 摘要 → `kelin-ship` 跑 `preflight` → `kelin-watch` 盯 CI。**部署不在这一步**。
- **done**：只做 `kelin-reflect`；下一需求直接 `init` 会自动归档本轮记录。

## 多代理与内存预算（24GB）

```sh
node "$SKILL_DIR"/scripts/budget.mjs
```

- 工程类子代理以 `maxAgents` 为硬上限（0 单干，1 单子代理，2 最多“1 写 1 读”）；纯只读轻量搜索（`kelin-deepsearch`，不含浏览器/构建/测试）单独按 `maxSearchAgents` 放宽至最多 **8 个**；均禁止嵌套子代理；
- 派发单块窄任务子代理默认开全新独立子代理，按 [roles/worker.md](roles/worker.md) 约束边界与验收（独立审查/验证分别按 [roles/reviewer.md](roles/reviewer.md) 与 [roles/verifier.md](roles/verifier.md)）；
- 不并行跑构建和测试，不并行开浏览器自动化与构建；读文件先定位再读区间（<=400 行）；Node 脚本配 `NODE_OPTIONS=--max-old-space-size=2048`。

## 质量、Token 与边界

- **正确性底线**：进入 build 先看 `kelin-correctness`（先见测试失败再变绿、断言行为、边界值矩阵）。
- **Token 预算**：全链路同一会话内推进；静态默认 0 tokens，live 验证按需抽样，小改动用 `light`。
- **自治边界**：只读/改码/跑测/本地提交/开 PR 可自动做；**部署、删数据/分支、force push、发版、发消息、花钱、改权限、动生产配置**必须先问。
- **停止条件**：审查二审后不收敛或满 4 轮仍阻塞、单插件/脚本超 500-600 行未收住、连续两轮无进展、触发“必须先问”项、需求二义性 -> 立即停并用大白话说明卡点。
- **反模式**：跳过 map 直接改、verify 未过进 review、手改 `state.json`、工程任务开超 2 个重型子代理、把能编译当写对、ship 顺手部署。
