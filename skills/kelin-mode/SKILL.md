---
name: kelin-mode
description: 工程总入口与自动编排：用“kelin mode setup”接入仓库，用“kelin mode”按九条剧本自动路由、推进门禁并按需读专职技能。
---

# kelin-mode

> `$SKILL_DIR` 为本 Skill 目录绝对路径，执行前替换。

常驻 4 核心入口（`kelin-mode`/`kelin-verify`/`kelin-review`/`kelin-ship`），32 专职技能静音；按需以 `"$SKILL_DIR"/../<skill>/SKILL.md` 读取（Hermes 用 `kelin_skill`）：
- 规划：`kelin-product`/`kelin-grill`/`kelin-reframe`/`kelin-plan`/`kelin-deepsearch`/`kelin-map`/`kelin-legacy`/`kelin-multirepo`/`kelin-ci`
- 执行：`kelin-correctness`/`kelin-refine`/`kelin-guard`/`kelin-safety`
- 交付：`kelin-delegate`/`kelin-arena`/`kelin-audit`/`kelin-100x`/`kelin-complexity`/`kelin-ui`/`kelin-unslop`/`kelin-brief`/`kelin-release`/`kelin-watch`
- 上下文：`kelin-recall`/`kelin-teach`/`kelin-branches`/`kelin-agents`/`kelin-neat`/`kelin-reflect`/`kelin-principles`
- 验证：`kelin-verify-app`/`kelin-benchmark`

阶段表、门禁产物、三档决策与旧名重定向见 [references/routing.md](references/routing.md)；轻剧本细则见 [references/playbooks.md](references/playbooks.md)。

## 命令与状态机

状态存 `.kelin/state.json`，**严禁手改绕过门禁**；`done` 后再次 `init` 自动归档至 `.kelin/history/`：

```sh
node "$SKILL_DIR"/scripts/mode.mjs setup --root . [--host antigravity|codex|zcode|workbuddy|hermes] [--apply] [--with-verify-app] [--with-precommit] [--with-review-policy]
node "$SKILL_DIR"/scripts/mode.mjs route --task "<需求>" --root .
node "$SKILL_DIR"/scripts/mode.mjs init --task "<需求>" --root .
node "$SKILL_DIR"/scripts/mode.mjs status --root .
node "$SKILL_DIR"/scripts/mode.mjs advance --root .
```

- `setup` 默认只读预览，确认后 `--apply`；`route` 负责硬护栏（只读/`audit`/`setup`）与常见 9 条剧本分流（`light`/`feature`/`fix`/`legacy`/`audit` + `investigate`/`prototype`/`resume`/`babysit`），遇到易歧义的多子句复合需求请直接传 `init --mode <模式>` 显式定轨；`init --task` 遇 `setup` 仅返回预览（`initialized: false`）不落盘。
- 别用于纯概念问答、直接动生产数据或未确认对外发布。

## 只读护栏与风险升档

- **只读硬护栏**：明确要求只读（“只读/只看/别改代码/read-only”）且非全仓 `audit` 的任务，一律路由 `investigate`（`readOnly: true`），不改代码、不建分支、不跑 `setup --apply`。
- **风险升档**：`light` 仅限单文件低风险小修（4 阶段，`verify → done` 自动跑 `preflight.mjs --strict-gates --no-review`）；扩至多文件、碰高危路径/数据/权限/对外接口或已有 `.kelin/plan.md` 须升档 `feature`/复审。需求模糊先 `kelin-grill`，高风险先停，verify 失败必回 build。

## 阶段分工、策略与偏好

- `route`/`init`/`status`/`advance` 返回 `assignment`（设计含 `planReview`）；首次 `askStagePreferences: true` 按 [kelin-delegate](../kelin-delegate/SKILL.md) 预览并一次询问，同意才保存。
- 新开/恢复会话先查 `mode.mjs status` 与 `delegate.mjs status`；未结束后台写任务暂缓推进与交付。外部阶段跑 `delegate.mjs run --stage <阶段>`，主助手验证、落盘并推进；遇 `stageError` 先修配置禁猜执行器；宿主不明传 `--host`（Hermes 开发不派 agy，手动调传 `--host hermes`）。
- 根目录 `kelin-policy.json`（无则守默认不扩权）校验：`node "$SKILL_DIR"/scripts/policy-check.mjs kelin-policy.json`；偏好 `node "$SKILL_DIR"/scripts/prefs.mjs get kelin-mode --host zcode` 永不覆盖安全约束。

## 24GB 内存预算与多代理

```sh
node "$SKILL_DIR"/scripts/budget.mjs
```

- 工程子代理上限 `maxAgents`（0 单干 / 1 单子代理 / 2 最多 1 写 1 读）；纯只读轻量搜索（`kelin-deepsearch`，不含浏览器/构建/测试）按 `maxSearchAgents` 放宽至最多 **8 个**；禁嵌套子代理。
- 窄任务开全新独立子代理，按 [roles/worker.md](roles/worker.md) 约束边界（审查/验证按 [roles/reviewer.md](roles/reviewer.md)、[roles/verifier.md](roles/verifier.md)）。
- 不并行跑构建测试，不同时开浏览器与构建；读文件先定位再读区间（<=400 行）；Node 配 `NODE_OPTIONS=--max-old-space-size=2048`。

## 自治边界与停止条件

- **正确性**：进 build 守 `kelin-correctness`；静态默认 0 tokens，小改走 `light`。
- **自治边界**：只读/改码/跑测/本地提交/开 PR 可自动；**部署、删数据/分支、force push、发版、发消息、花钱、改权限、动生产配置**必须先问。
- **停止条件**：审查二审不收敛或满 4 轮仍阻塞、单脚本超 500–600 行未收住、连两轮无进展、触发先问项、需求二义性 → 立即停并用大白话说明卡点。
- **反模式**：跳 map、verify 未过进 review、手改 `state.json`、工程超 2 重型子代理、把能编译当写对、ship 顺手部署。
