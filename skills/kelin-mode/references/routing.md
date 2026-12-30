# kelin-mode 阶段路由

SessionStart 会把这份路由注入会话。用户不需要点名 skill；按任务信号选，不要等用户说“用 kelin-*”。

## 阶段 → 默认 skill

| 阶段 | 默认调用 | 什么时候加/跳过 |
| --- | --- | --- |
| intake | `kelin-agents`（AGENTS.md 缺失/超长，含去散文/no-prose 规则转检查清理）、`kelin-mode init` | 高风险/动数据先停 |
| map | `legacy`/`audit` 用 `kelin-map` 建 `feature-map.json`；`feature`/`fix` 的 `scope.md` 可选（影响面并入 `plan.md`） | `feature`/`fix` 可用 `mode.mjs advance --to design` 连进；单文件小修走 `light` 跳过 |
| design | `kelin-plan`（目标契约、影响面、跨模块双候选设计草图）；产品类加 `kelin-product`；有性能目标加 `kelin-benchmark` 预算 | 每份计划按 `kelin-delegate` 的 `plan-review` 独立复审，非阻塞建议放行 |
| build | `kelin-correctness`（红-绿-重构、边界矩阵与根因定位）；修 bug 加 `kelin-guard`；高风险改动先 `kelin-safety` 冻结范围 | 不并行跑构建和测试 |
| verify | `kelin-verify`；项目有 `.agents/skills/verify-*`（或宿主目录 `verify-*`）时优先 `kelin-verify-app` 生成的本地 skill；有性能数字加 `kelin-benchmark`；`light` 在 `verify → done` 自动跑 `preflight.mjs --strict-gates --no-review` | 任何一条失败回 build（`dev/health.mjs` 仅限 `kelin-stack` 本仓自检） |
| review | `kelin-review`（门禁扫描 + 对抗审查）；必要时按 `roles/reviewer.md` 起独立只读子代理；输出 `.kelin/review-gate.json` 并跑 `review-check --write --render`（兼容旧 `.kelin/review.md`） | P0/P1 清零才前进 |
| refine | `kelin-refine`（含注释审查）；文档对齐用 `kelin-neat`，规则文档去散文/no-prose 转检查用 `kelin-agents` | diff <20 行可跳过 |
| ship | `kelin-brief` 写交付摘要；`kelin-ship` 跑 preflight（强制评审 CURRENT）；`kelin-watch` 盯 CI | 部署必须等人点头 |
| reflect | `kelin-reflect`（含长任务可选决策日志 `log.mjs` / `decision-check.mjs`） | 没有新结论就直说 |

## 自动激活规则

- 每个会话 SessionStart 注入版本、当前 mode/phase、本阶段配套 skill（`activeSkills`）、项目接入状态、本地 verify skill、冻结状态和安全钩子。
- 有 `.kelin/state.json` 且未到 `done` 就续跑；若上一轮已 `done`，再次 `init` 会自动归档到 `.kelin/history/`。
- **有界多步推进**：`mode.mjs advance --to design`（仅 `feature`/`fix` 经无门禁 `intake → map → design`）与 `reflect` 阶段的 `advance --to done` 均逐阶段跑 `inspect()` 并写历史；所有带门禁阶段（`design`/`build`/`verify`/`review`/`refine`/`ship`、`legacy`/`audit` 的 `map` 及轻量剧本阶段）均禁止用 `--to` 跳过。
- 说“kelin mode setup”或首次接入仓库时，先预览 `setup --root .`，确认后再 `--apply`（可选 `--with-verify-app` / `--with-precommit`）。
- 说“kelin mode”或任意任务描述时，先跑 `route --task "<需求>" --root .` 自动判定 9 条剧本路线（5 条工程主轨道 `feature`/`fix`/`legacy`/`audit`/`light` + 4 条轻量剧本 `investigate`/`prototype`/`resume`/`babysit`）、是否只读（`readOnly`）、是否需要 `kelin-grill` 先问透、以及条件 companion（`kelin-product`/`kelin-ui`/`kelin-deepsearch`/`kelin-multirepo`/`kelin-benchmark`）。四条轻量剧本细则见 [playbooks.md](playbooks.md)。
- **只读硬护栏**：凡明确要求只读（“只读/只看/别改代码/不改文件/read-only/without modifying”）且非全仓 `audit` 的任务，一律路由到 `investigate`（`readOnly: true`），不串联 `setup` 写入，绝不送进开发建分支流程。
- 本地 `verify-*` skill 只在验证阶段执行；会话开始不自动起服务。
- 不要每轮重复声明 kelin-stack 规则；按本表选 skill。

## plan / refine / verify 决策规则

- **何时 plan 与 `light` 边界**：跨文件/多文件、跨模块、动数据/权限/审批/鉴权/迁移/对外接口或命中 `isHighRiskPath` 时一律升档 `feature`/`fix`（先 `kelin-plan` + 独立复审，产品类先 `kelin-product`）。仅单文件低风险小改走 4 阶段 `light`（`intake → build → verify → done`，免 `plan.md`/`plan-gate.json`，`verify → done` 自动执行 `preflight.mjs --strict-gates --no-review`）；若实施中扩到多文件/高危路径或工作区已存在 `.kelin/plan.md`，门禁自动拦截并要求升档 `feature` 或补齐独立复审。
- **何时 refine**：`verify` 过后 diff > 100 行，或新增了抽象/依赖/死代码；紧急修复/纯配置/<20 行跳过。
- **verify 三档**：快速（文案/单文件：1 条命令或截图）、标准（`acceptance.json` + 边界矩阵）、严格（钱/权限/迁移/对外接口：标准 + 差分/变异）。
- **verify 覆盖改动路径**：verify 阶段固定跑 `node "$SKILL_DIR"/../kelin-map/scripts/map-check.mjs feature-map.json --changed-from <base> --verify .kelin/verify.json --write`，退出非 0（unmapped、`missing` 非空或显式 `--verify` 文件缺失）不得 advance；`--write` 把命中的 feature 清单落到 `.kelin/changed-features.json`，`mode.mjs advance` 存在该文件时逐项复核 verify.json 的**非 skipped** `checks[].feature` 声明，缺任何一项拒绝推进并报出缺失 feature（没有该文件时行为不变）。无法覆盖的 feature 在 verify.json 对应检查上写 `skipReason` 申报（此时验收判 INCONCLUSIVE，不算通过）；`matched` 里的 verify 是核验要求原文，不是命令。
- **verify 失败回退**：verify 阶段失败即用 `mode.mjs rewind --reason "<失败断言>"` 回 build，不允许失败后直接进 review；
- 修完重跑**同一批断言**，不许只跑新增或改过的检查项；
- 同一根因连续两轮仍失败，启用 `kelin-benchmark` 的停止谓词并质疑前提，不许无上限重试。
- **老仓库模式（`legacy`）**：先跑 `kelin-legacy` 建基线、功能地图、热点与特征测试，再按切片推进，**一次只动一个缝**，禁大爆炸重写与顺手升依赖。

## 何时拆子代理与资源约束

- 拆多路：任务可拆为互不写同一文件的独立子任务、`budget.mjs` 给出 `maxAgents >= 2` 且无需人工分步确认；1-2 文件或会改同一批文件时直接单路完成。
- 工程/编码任务最多 2 个子代理（1 写 1 读），`budget.mjs` 说 1 就只用 1；纯只读轻量搜索（`kelin-deepsearch`）单独按 `maxSearchAgents` 放宽至最多 8 个（单浏览器红线不变）；均不允许嵌套子代理。
- 不并行跑构建和测试；不在同一时刻开浏览器自动化和构建。
- 子代理默认开全新独立实例、只接单块窄任务：通用执行按 [roles/worker.md](../roles/worker.md) 派工（独立评审/验证按 [roles/reviewer.md](../roles/reviewer.md) / [roles/verifier.md](../roles/verifier.md)），先读任务范围与 `kelin-principles`。

## 旧技能名重定向表（v0.33.0）

| 旧技能名 | 新归属入口 |
| --- | --- |
| `kelin-goal` | `kelin-plan`（目标与验收收口） |
| `kelin-blast-radius` | `kelin-plan`（`references/blast-radius.md`） |
| `kelin-tdd` | `kelin-correctness`（红-绿-重构与测试控频） |
| `kelin-test-audit` | `kelin-correctness`（`scripts/test-audit.mjs`） |
| `kelin-loop` | `kelin-benchmark`（迭代停止谓词） |
| `kelin-decision-log` | `kelin-reflect`（`scripts/log.mjs`、`scripts/decision-check.mjs`） |
| `kelin-verify-stack` | `dev/verify-stack/`（仓内维护工具） |
| `kelin-health` | `dev/health.mjs`（仓内自检脚本） |
| `kelin-docs` | `dev/docs/`（仓内文档生成与守门） |
| `kelin-evals` | `dev/evals/`（仓内技能体检与盲测协议） |
