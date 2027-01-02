# Changelog

## v0.38.0 - 2027-01-02

- 58866f4 feat: add pluggable T3 Code integration, workflows, and CLI management (#56)
- bf03dfb [Antigravity] feat(deepsearch): upgrade to multi-channel capability discovery, tiered evidence, and broader routing (#55)
# 0.37.0（2027-01-01）

新增 **5 个静音专职技能（全部标注为 static-only、零增加开场常驻上下文）**，并原地增强 `kelin-review` 与 `kelin-plan`（升级至 **36 技能 = 4 常驻核心入口 + 32 静音专职**，4 核心入口描述与常驻名额严格不变）：

- **5 个新增静音专职技能（均设裸 YAML `disable-model-invocation: true` 与 `agents/openai.yaml`）**：
  - `kelin-100x`（第一性原理「许愿式 100 倍优化」只读评审，附公开脱敏参考 `references/example-local-aggregate.md`）：严格只读不动手，先锚定指标与基线、显式区分实测/推算/猜测、逐环第一性原理拷问（敢直接删掉无存在价值的整环）、按 Amdahl 定律找端到端极限并输出「依据 + 收益 + 代价风险 + 1–2 天带量化成功标准的最小验证」。
  - `kelin-reframe`（灵感自 `pstack /reframe` + `/sharpen`）：面向需求模糊场景的深度问题重构与专家视角拔深——从一手材料拆出 2–3 种可能问题定性、给出按实现影响排序的 8–12 个专业术语（强制要求外部链接实际打开核验原文一致否则删去）、2–3 个相邻领域借词与失效边界、4 步专家拔深，并区分先走 `kelin-mode prototype` 抛弃式实验的技术分叉与留给人拍板的偏好决策。
  - `kelin-arena`（灵感自 `pstack /arena` + 双 Agent 隔离竞争）：复杂算法与高代价架构分叉的 6 阶段赛马嫁接流程（Frame/Fan-out/Cross-judge/Pick/Graft/Verify）——量表对候选盲隔离、独立工作树防污染并尊重 24GB 内存预算、跨模型只读裁判按量表盲评、全不达标一律退回绝不矮子里拔将军，选中最佳底座后手工第一性原理消化嫁接 1–2 个亮点并重跑 `kelin-verify`。
  - `kelin-teach`（灵感自 `pstack /teach` + `/how` + `/why`）：只读渐进叠加式子系统与大改讲解——直接给最小完整讲解不考问对方、并行核查「怎么跑」与「为什么这么造」并完整保留记录明写/推断/未答三档置信度、≥3 个移动部件强制用 2–3 步递进叠加小图（严禁上来扔大杂烩总图）、禁用表演式套话与假停顿并过 `kelin-unslop`。
  - `kelin-complexity`（灵感自 `gstack /complexity-killer` + `pstack /no-prose`）：切斯特顿栅栏式复杂度与护栏只读瘦身审计——专门体检 CI 工作流、Git/Agent 钩子、常驻规则文档、门禁脚本与历史配置，严守 `unknown != harmless`、按持续成本/唯一拦住风险（fail-closed 不可逆分层）/四分类裁决（`KEEP`/`NARROW`/`REMOVE`/`UNKNOWN`，慢测试转 `kelin-correctness`）/可回滚四件套输出交人拍板，并融合 `no-prose` 逐条主张编码证真后再删散文，绝不自动改删任何文件。
- **2 项现有技能原地增强（不占新名额）**：
  - `kelin-review`：在「跨模型对抗」段增补**实跑证伪对抗模式**（灵感自 `pstack /interrogate`）——先钉意图、隔离工作树不污染主树、对抗者只靠真实命令与失败输出击穿改动/设计、主裁逐条重跑合并同根因并并列注明发现者、显式报告各对抗者 `Dropped` 数量与淘汰原因。
  - `kelin-plan`：在设计草图与 `# 风险与回滚` 模板增补**事前验尸（Pre-mortem）**——上线或大重构前假设「3 个月后彻底翻车」，倒推最致命 3 个具体死因、触发影响、前置防线与回滚步骤。
- **守门、评估、文档、Archify 与版本同步**：
  - 更新 `skills/kelin-mode/SKILL.md`（32 静音技能 5 分组）、`dev/docs/gen-docs.mjs`（36 技能 5 分组）、`dev/docs/doc-guards.mjs`（guard5 上限调至 36 且 `STALE_COUNT_RE` 拦截旧 `31/27` 计数）、`evals/trigger-evals.json`（5 新技能正样本全覆盖且与 10 负样本零碰撞）、`.hermes-plugin/` 技能计数描述及全套单测/冒烟断言。
  - 更新 `NOTICE`、6 处宿主清单（共 7 个版本字段）至 `0.37.0`；同步更新 `README.md`、`docs/usage-guide.md`、`docs/support-matrix.md`、`docs/skills.md`、`agents-digest/kelin-AGENTS.md`、重新编译 `docs/index.html` 与 `assets/readme/arch-overview-{light,dark}.svg`，并顺手修正 PR #53 遗留的 3 条路由触发示例措辞（`kelin mode setup，先预览`、`全仓审查，只读`、`先写个 10 行最小探针`）。

# 0.36.0（2026-12-31）

将 `kelin-review` 交付审查门禁升级为**双层纯 JSON 架构**（机器门禁 `.kelin/review-gate.json` + 自动渲染人类报告 `.kelin/review.md`，零 Markdown 正则扫描、完整兼容旧 `.kelin/review.md`，保持 **31 技能 = 4 核心入口 + 27 静音专职**）：

- **严格 JSON Schema 与纯 JSON 审查门禁（`skills/kelin-review/schemas/review-gate.schema.json`、`scripts/review-gate.mjs`）**：新增 Draft-07 严格 Schema（全对象 `additionalProperties: false` 且全属性进 `required`，直接兼容 `codex exec --output-schema`）；新增零正则校验器 `validateReviewGate(spec)`（强制校验 `verdict`、`reviewers` 全通过且无重名、`findings` 严重度/正整数行号/唯一 ID、已关闭项必填 `resolution` 闭环依据、`verdict: clean` 不得含 `open` 发现、开放 P0/P1 阻断）与确定性双层渲染器 `renderReviewMarkdown(spec)`。
- **模块化拆分与三方哈希绑定（`scripts/review-legacy.mjs`、`scripts/review-check.mjs`）**：将旧 `.kelin/review.md` 解析隔离至 `review-legacy.mjs`（移除 `0.35.1` 的 YAML `open_p0`/`open_p1` 过渡补丁，保留 `0.35.0` 及以前全部兼容行为与 ESM 复导面）；`review-check.mjs` 新增 `--gate FILE` 与 `--render` 参数，优先发现 `.kelin/review-gate.json`，原子安全渲染 `.kelin/review.md`（拒绝软链与仓外逃逸），在 `.kelin/review.json` 同时绑定 `gateHash`、`reportHash` 与工作树指纹（改动任一层即判 `STALE`）。
- **状态机、打包校验与全链路单测（`skills/kelin-mode/scripts/mode-state.mjs`、`dev/verify-stack/`）**：`mode-state.mjs` 将 `review-gate.json` 纳入 `RUN_ARTIFACTS`、`PHASE_TABLE.review` 与 `validateReviewGate`（支持新 JSON 门禁与旧 `review.md` 平滑兼容）；`installations.mjs` 与 `offline-check.mjs` 纳入 `skills/*/schemas/*.json` 校验，`catalog-tools.mjs` 补齐 `review-gate.mjs` 冒烟断言；新增 `skills/kelin-review/tests/review-gate.test.mjs` 并补齐 `review-check.test.mjs`、`mode.test.mjs` 与 `antigravity-plugin.test.mjs` 端到端回归，同步更新文档并统一 6 处清单（7 个版本字段）至 `0.36.0`。

# 0.35.1（2026-12-31）

在 `kelin-review` 结构化裁决契约中补齐显式阻塞项计数（零自然语言正则猜测、完全兼容旧报告，保持 **31 技能 = 4 核心入口 + 27 静音专职**）：

- **结构化 `open_p0` / `open_p1` 计数与矛盾守门（`skills/kelin-review/scripts/review-check.mjs`）**：扩展 `parseFrontmatter` 解析大小写不敏感的成对裸非负整数 `open_p0` / `open_p1`（拒绝负数、小数、引号字符串、空值、单词、重复键与缺半对，统一 fail-closed 为 `frontmatter-invalid-counts`；`verdict: clean` 配非零计数拒签为 `frontmatter-verdict-count-mismatch`）；当 `open_p0: 0` 且 `open_p1: 0` 时跳过自由正文散文扫描，避免复盘提及上轮已修 P0/P1 误报，同时在剥离代码块与 HTML 注释后的正文中继续强卡显式非零计数（`P0/P1: N`）与未清零的 `## P0`/`## P1` 章节；CLI JSON 与 `.kelin/review.json` 增补 `countSource` 与 `openCounts` 字段，未声明计数时 100% 沿用旧正文扫描逻辑，`kelin-mode advance` 经由 `evaluateReviewReport` 与 `hasUnresolvedHighSeverity` 自动同步生效。
- **文档、单测与版本同步**：更新 `skills/kelin-review/SKILL.md` 输出示例与计数契约说明；在 `skills/kelin-review/tests/review-check.test.mjs` 与 `tests/mode.test.mjs` 补齐正反向及端到端 `mode advance` 回归测试；统一 6 处宿主清单（共 7 个版本字段）至 `0.35.1` 并重跑文档生成与全量门禁。

# 0.35.0（2026-12-30）

聚焦降摩擦与核心提示词瘦身（零降级安全/门禁，保持 **31 技能 = 4 核心入口 + 27 静音专职**）：

- **Codex 按阶段/角色分档推理（`kelin-delegate`）**：在 `0.34.0` 原生 `--effort <LEVEL>` 迁移基础上引入 `defaultCodexEffort(stage, role)` 分档默认——`review` 阶段/角色默认 `xhigh`、`plan-review` 及其他 Codex 阶段/角色默认 `high`（高风险可显式 `--reasoning-effort max`，首轮与 `resume` 续接一致生效），保留 `CLI > 宿主 > 阶段 > 旧角色 > 默认` 优先级并同步单测与 `docs/support-matrix.md`。
- **核心 Skill 瘦身与主路径护栏补强（`kelin-mode` / `kelin-review` / `kelin-ship` / `kelin-plan` / `kelin-grill` / `kelin-correctness`）**：大幅精简 `kelin-mode`、`kelin-review`、`kelin-ship` 重复散文并将 `kelin-plan` 的 `design-red-flags.md`/`candidates.md` 标明按需参考，全部门禁、锚点与唯一命令零损失；补强 `kelin-grill` 外链先核实再引用、`kelin-correctness` 按根因全仓检索同类点位及 `roles/worker.md` 不擅自加码超出开工门槛的额外流程。
- **状态机降摩擦与 `check-plan.mjs` 格式松绑（`kelin-mode` / `kelin-plan`）**：`feature`/`fix` 的 `map` 阶段将 `scope.md` 降为可选（影响面并入 `plan.md`，`legacy`/`audit` 仍强卡 `feature-map.json`）；`mode.mjs advance --to <phase>` 支持白名单无门禁连续推进（`feature`/`fix` `intake → map → design` 及 `reflect → done`，逐阶段跑 `inspect()` 并写历史，严禁跳过任何门禁阶段）；`check-plan.mjs` 兼容英文标题、列表与 Markdown 表格任务拆解，同时严守语义校验、嵌套父任务保留、依赖环/未知依赖检测与反引号命令完整性；`mode-setup.mjs` 在 `kelin-safety` 休眠（`off`）时输出可复制启用命令提示（不改变默认 `off`）。
- **验证器与版本同步**：更新 `dev/verify-stack/scripts/catalog-tools.mjs` 的 `kelin-mode` 冒烟断言（覆盖 `feature` `advance --to design`、`design` 缺 `plan.md`/`plan-gate.json` 拦截及 `legacy` `feature-map.json` 拦截放行），统一 6 处宿主清单至 `0.35.0` 并重生成索引文档。

# 0.34.0（2026-12-30）

吸收 `poteto/brainmaxxing`（MIT）的高价值自省与体检闭环（保持 **31 技能 = 4 核心入口 + 27 静音专职**），并修复 `kelin-delegate` 默认 Codex 思考档位与弃用参数：

- **历史纠偏挖掘与反思四路分流（`kelin-reflect`）**：新增零依赖 `skills/kelin-reflect/scripts/mine-history.mjs`（支持 Antigravity / Codex / Claude Code、非对称截断、混排与缺 workspace 元数据默认隔离、独占输出目录 + `wx`/`0o600` 防软链逃逸与防旧批次混读、导出前脱敏含空格/分号引号口令）与 `references/history-mining.md`；`SKILL.md` 补「跨任务耐久性测试」与「直接修对应 Skill」路由。
- **技能与记忆定期联合体检（`kelin-neat`）**：新增零依赖 `skills/kelin-neat/scripts/skill-audit.mjs`（frontmatter、description 阈值与常驻/静音字符统计、断链/重复标题/孤立笔记/密钥检查、脱敏单文件快照、`skippedSymlinks` 记录与 `< 3` 早停门）与 `references/meditate.md`。
- **原则与委托增强及署名（`kelin-principles` / `kelin-delegate` / `NOTICE`）**：补充可逆低风险本地改动先做完交复核、迁完调用方立刻删老接口、派工前加载已查清分析与禁带敏感信息，并在 `NOTICE` 登记 `poteto/brainmaxxing`（MIT）。
- **Codex 默认思考档位与参数修复（`kelin-delegate`）**：基于 `codex-cli 0.180.0-alpha.5.1` 实测（`max` 档跑满 9 分钟超时且 `-c model_reasoning_effort` 已弃用），默认 `CODEX_DEFAULT_REASONING_EFFORT` 由 `max` 改为 `high`，参数迁移至原生 `--effort <LEVEL>`（首次与 `resume` 均生效），同步更新 `docs/support-matrix.md` 与单测。
- **验证器冒烟断言（`dev/verify-stack/scripts/catalog-tools.mjs`）**：补充 `mine-history.mjs` 与 `skill-audit.mjs` 3 条冒烟断言（67/67 通过）。

# 0.33.0（2026-12-19）

完成 P1 架构瘦身与结构门禁加固：技能目录由 41 精简至 **31（4 核心入口 + 27 静音专职）**、4 个仓库自维元技能迁入 `dev/`、24 个核心单测迁入根 `tests/`、全部长运行脚本拆分至 ≤500 行、补齐升级清理与 5 项零 LLM 文档防漂移守门（零破坏 `hermes-kelin-lead` 跨仓契约）：

- **4 元技能迁 `dev/` 与 6 组重叠技能合并（41 → 31）**：将 `kelin-verify-stack`、`kelin-health`、`kelin-docs`、`kelin-evals` 迁至 `dev/{verify-stack,health.mjs,docs,evals}`，24 个核心测试迁至根 `tests/`；合并 `kelin-goal` + `kelin-blast-radius` → `kelin-plan`（移除 `design` 阶段 `goal.md` 强卡，保留旧仓归档兼容）、`kelin-tdd` + `kelin-test-audit` → `kelin-correctness`（`test-audit.mjs` 复导 `skills/kelin-review/scripts/source-text.mjs`）、`kelin-loop` 停止谓词折入 `kelin-benchmark`、`kelin-decision-log` 折入 `kelin-reflect`（含独立无 ZCode 公式注入回归测试）；`routing.md` 附旧名→新名重定向表，`evals/trigger-evals.json` 更新为 33 正样本覆盖 31/31 技能 + 10 负样本，`recipes.json` 保留 16 条活跃配方。
- **核心长脚本模块化拆分与门禁保护零降级**：全仓非测试 `.mjs` 均 ≤600 行，拆出 `mode-{state,route,setup}.mjs`、`shell-parse.mjs`、`review-policy.mjs`、`verify-{smoke,publish}.mjs`、`catalog-tools.mjs` 均 ≤480 行并完整重导 25 个既有 ESM 符号；保留 `kelin-delegate` `config --set-role` 向后兼容写入并抽离 `references/agy-jobs.md`；同步扩展 `gate-scan.mjs`（`isOwnGate`）、`workflow.mjs`、`merge-lane.mjs` 覆盖 `dev/` 与全部拆分门禁脚本，`guard-check.mjs` 支持 `find tests skills` 多目录扫描；`kelin-product` 冲突 UI 细则归位至 `kelin-ui/references/design-craft.md`。
- **运行态发布强校验、安装升级清理与 Hermes 根锁定**：新增单源 `skills/kelin-release/scripts/receipt-verify.mjs` 随全部宿主插件与 `--subset kelin-release` 分发，`release.mjs` 直导且缺失 fail-closed，移除静默 `hashTree: null` 降级并严格校验 `.kelin/ci/` 与 `expectedCases`；`install.sh` 复制模式剔除 `tests/` 与 `__pycache__`，全量升级安全清理受管退役目录并对未受管 `kelin-*` 目录仅告警保留；`installations.mjs` 将残留退役目录判为 `drift`；Hermes `kelin_gate(action="health")` 锁定非软链 `stack_root/dev/health.mjs` 且 `root.resolve() == stack_root.resolve()`，安装态或普通业务仓一律返回 `STACK_ONLY`。
- **5 项零 LLM 文档防漂移守门、`eval-protocol.md` 与 `neat-check --agent-prose`**：新建 `dev/docs/doc-guards.mjs` 并接入 `dev/docs/gen-docs.mjs --check`（技能/分组/配方/剧本计数对账、双语法 `#heading` 锚点、反引号仓内路径白名单与参数分词、`.zcode/cli/`/退役名/过期模型扫描、6 处清单 7 版本值与核心描述/预算校验）；新建 7 章节盲测规程 `dev/evals/eval-protocol.md`；`neat-check.mjs` 新增 `docBytes`/`totalBytes` 与 `--agent-prose`；新增 `tests/gen-docs.test.mjs`。

# 0.32.0（2026-12-19）

大幅压低四宿主开场固定上下文、收口角色卡真源、松绑低风险单文件小修并清零本地高危门禁缺陷（零路径搬迁、零破坏 `hermes-kelin-lead` 跨仓契约）：

- **四宿主统一「4 核心常驻 + 37 静音按需」开场瘦身**：仅保留 `kelin-mode`、`kelin-verify`、`kelin-review`、`kelin-ship` 四个核心入口常驻（描述均收紧至 ≤80 字），其余 37 个专职技能统一写入裸 YAML 布尔值 `disable-model-invocation: true`（适配 WorkBuddy Desktop 5.3.14 / CodeBuddy CLI 2.115.0 `app.asar` 类型要求）并配套生成 37 份 `skills/<name>/agents/openai.yaml`（`allow_implicit_invocation: false`，适配 Codex）；新增 `skills/kelin-docs/scripts/sync-openai-yaml.mjs` 接入 CI 与 `offline-check.mjs` 按原始 frontmatter 文本拒绝引号字符串 `"true"`/`'true'` 并核查漂移；精简 `rules/AGENTS.md`（6 行）与 `hooks/session-start.mjs`（Antigravity 仅 3 行动态上下文），在 `kelin-mode/SKILL.md` 列出全部 37 个静音技能按 `"$SKILL_DIR"/../<skill>/SKILL.md` 按需读取指引。
- **角色卡单一真源与安装包瘦身**：角色卡统一收口至 `skills/kelin-mode/roles/{worker,reviewer,verifier}.md`（精简 `worker.md`、去除硬编码模型、补充默认开新子代理与基线旧问题不阻塞、修复 `reviewer.md` 相对链接），删除仓根 `agents/` 与 3 份仓内清单的 `"agents"` 字段；`install.sh` 对 Antigravity 排除顶层 `agents/` 与 `skills/*/tests/` 同时保留 `skills/*/agents/openai.yaml`；`install-workbuddy.mjs` 安装时从 `roles/` 动态生成 `agents/kelin-*.md` 并改写链接；`offline-check.mjs` 与 `installations.mjs` 纳入角色卡与 `openai.yaml` 漂移校验。
- **低风险单文件 `light` 4 阶段闭环与双开关解耦**：`mode.mjs` 与 `workflow.mjs` 将 `light` 压缩为 `intake → build → verify → done`，单文件低风险小改免 `goal.md`/`plan.md`/`plan-gate.json`，一旦触及跨模块/多文件/权限/数据/`isHighRiskPath` 或已有 `plan.md` 即在路由、初始化、写门禁与阶段检查全链路升档拦截，并在 `light` 的 `verify → done` 前自动执行 `preflight.mjs --strict-gates --no-review`；取消 `build.md`/`ship.md`/`reflect.md`/`refine.md` 空壳日记校验，用 `checkAcceptance` 工作树指纹替换 `refine` 的 `mtimeMs` 锁，兼容映射旧 `light` 阶段；跨 `pre-tool-use.mjs`、`session-start.mjs` 与 `.hermes-plugin/` 解耦 `KELIN_SAFETY`（默认 `off`）与 `KELIN_WORKFLOW_GATE`（默认 `on`，非法值 fail-closed 为 `on`）。
- **缺陷清零、`/no-prose` P0 规则与评估补齐**：`kelin-health` 改为扫描全部 `skills/*/tests/*.test.mjs` 且 0 匹配时 fail-closed（退出 1），同时从普通业务仓默认 `verify` 路由移除；`kelin-verify-app` 默认输出改为 `.agents/skills`（保留 `--out`）；清理 `kelin-recall`/`kelin-reflect`/`routing.md` 中 `.zcode` 路径残留；在 `kelin-agents`、`kelin-guard`、`routing.md` 落地 `/no-prose` Step 1–2 四条去散文铁律与单源删双份口径；`evals/trigger-evals.json` 补齐 `kelin-branches`/`kelin-delegate`/`kelin-grill`（41/41 全覆盖）与 10 条 `negativeCases`，扩展 `skill-eval.mjs` 静态校验正负样本并新增 `visibility.test.mjs`。

# 0.31.0（2026-12-17）

- agy 支持后台派工，按任务编号查询进度、取回结果。超时或中断后先核对进程与现有改动，再明确续做。保留同步用法和 Hermes 的开发分工。
- 五个助手共享计划检查。计划变更后，委托、阶段推进、原生编辑钩子和交付预检重新核对复审记录。交付预检也会核对最新验收。小问题照常放行。
- 新增个人安装清单比对，可按主机和助手备份、同步、复核受管安装。市场插件沿用官方升级途径。
- README 增加首次体验、AI 操作步骤、恢复指引。修正 route 指定宿主后对任务文字的识别。

# 0.30.0（2026-12-16）

- 每份计划开工前都需独立 AI 复审，包括轻量改动和修 bug。旧版自己签的回执要重新复审。只有普通建议就继续，计划改动后才重新核对新版。
- 允许每个人分别设置写计划、计划复审、开发、验证、交付审查等阶段的助手、模型、思考强度和等待时间。首次可一次确认，之后可单独修改或重置。保留原有角色偏好。
- Hermes 不用 agy 开发。其他宿主给 agy 开发默认留 60 分钟，检查 30 分钟。识别超时和无效回包，避免把未完成的结果当成功。

# 0.29.0（2026-12-15）

新增 **Hermes 原生插件支持**（纯 Python 3.9+ 标准库适配层，复用全套 `kelin-stack` 脚本，与 Antigravity / WorkBuddy / ZCode / Codex 五宿主并列）：

- **轻量原生插件适配层（`.hermes-plugin/`）**：新增 `plugin.yaml`、`__init__.py`、`kelin_runtime.py`、`kelin_tools.py`、`kelin_hooks.py` 与 `kelin_slash.py`。为防止 41 个编程技能挤爆个人网关日常对话上下文，仅向 `<available_skills>` 常驻注册 4 个高频核心入口（`kelin-mode`、`kelin-verify`、`kelin-review`、`kelin-ship`，描述均 ≤60 字符）；配套注册 4 个确定性工具（`kelin_mode`、`kelin_verify`、`kelin_gate`、`kelin_skill` 按需读取全部 41 个技能与参考手册）和零模型消耗的 `/kelin` 状态速览命令，工具名与 `hermes-kelin-lead` 完全隔离可共存。
- **两道运行时硬挂钩（`pre_tool_call` + `pre_verify`）**：升级 `hooks/pre-tool-use.mjs` 支持 `--host hermes`、`terminal`（含 `workdir` 子目录重定向校验）与 `patch`（含 V4A 多文件补丁目标提取），在 `pre_tool_call` 中将安全决策映射为 Hermes 原生 `block`/`approve` 且执行异常 fail-closed（默认 `KELIN_SAFETY=off` 零开销直通）；`pre_verify` 钩子利用 `skills/kelin-review/scripts/fingerprint.mjs` 新增的 CLI 入口核对 `.kelin/acceptance.json` 工作树指纹与 `verify.json` `specHash`，仅对已接入 `kelin-stack` 且修改了代码的仓库在缺少匹配 `VERIFIED` 回执时限次提醒。
- **原子安装器、全局 SOUL 接入、版本对齐与全量测试**：新增 `skills/kelin-mode/scripts/install-hermes.mjs` 并接入 `install.sh --host hermes`（尊重 `HERMES_HOME`、`flock` 独占锁 + 内核原子目录交换、拒绝软链与覆盖未知目录、不改写 `config.yaml`，支持 `--dry-run`/`--uninstall`/`--subset`/`--scope project`）；`ensure-workflow.mjs` 新增 `--global hermes`（幂等追加 `kelin-stack` 运用规则至 `${HERMES_HOME:-~/.hermes}/SOUL.md` 并拒写软链）；`mode.mjs`、`prefs.mjs`、`offline-check.mjs`、`release.mjs`、`registry.json`、`kelin-policy.json` 与 `verify-stack.mjs smoke --host hermes` 全面接入 Hermes，六处清单版本统一升至 `0.29.0`，新增 `skills/kelin-verify-stack/tests/hermes-plugin.test.mjs` 回归测试并更新文档。

# 0.28.2（2026-12-14）

将 `kelin-delegate` 调用 Codex CLI 的默认模型与思考深度升级为 **`gpt-6.3-astra` + `max`（最高思考）**：

- **全角色默认升级与可覆写（`delegate.mjs`）**：`buildCodexArgs()` 对 `review` / `critique` / `diagnose` / `implement` 全角色及 `resume` 续接默认传递 `-m gpt-6.3-astra` 与 `-c model_reasoning_effort="max"`；`sandboxFor()` 收口为纯沙箱参数（`-s read-only` / `-s workspace-write`）；新增 `--model` 与 `--reasoning-effort` 临时覆写参数（仅 `codex` runner 可用，带格式防注入校验），并在 `--dry-run` 与正式回包 JSON 中回显实际 `model` 与 `reasoning_effort`。
- **测试与文档对齐**：更新 [skills/kelin-delegate/tests/delegate.test.mjs](skills/kelin-delegate/tests/delegate.test.mjs)、[skills/kelin-delegate/SKILL.md](skills/kelin-delegate/SKILL.md) 与 [docs/support-matrix.md](docs/support-matrix.md)（补充 `codex-cli 0.177.4` 首轮及跨模型 `resume` 覆写实测结论）。

# 0.28.1（2026-12-07）

放宽 `kelin-deepsearch` 纯只读轻量搜索子代理并发上限至最多 **8 个**，与重型工程子代理预算分轨管理：

- **预算脚本分轨（`budget.mjs`）**：导出 `computeBudget()` 并新增 `maxSearchAgents` 字段——正常负载下纯只读搜索子代理上限为 **8**，内存/负载偏紧自动降档为 **4**，极度吃紧回落为 **0**；工程写码类 `maxAgents`（0–2）保持不变；同步更新 `mode.mjs` 预算体检提示与 `catalog.mjs` 范围断言。
- **深调与主控规则对齐**：更新 [skills/kelin-deepsearch/SKILL.md](skills/kelin-deepsearch/SKILL.md)、[skills/kelin-mode/SKILL.md](skills/kelin-mode/SKILL.md)、[skills/kelin-mode/references/routing.md](skills/kelin-mode/references/routing.md) 与 [README.md](README.md)——宽主题拆题上限扩展至 3–8 个不重叠子问题、只读搜索并发改按 `maxSearchAgents`（最多 8 个）执行，同时保留“单浏览器实例、不改文件/不跑构建测试、禁止嵌套子代理”底线；补齐 `mode.test.mjs` 三档边界与 CLI 输出测试。

# 0.28.0（2026-12-07）

吸收 `google-gemini/demolab`（Apache-2.0）前端工艺与多代理深调设计原则，完成 `kelin-ui` 建审一体升级、新增 `kelin-deepsearch`（总计 **41 skills + 3 agents + 19 live 配方**）：

- **`kelin-ui` 建审一体与 `impeccable` 防冲突**：新增 [skills/kelin-ui/references/design-craft.md](skills/kelin-ui/references/design-craft.md)（首屏场景分流、禁用千篇一律的 `50/50` Hero + 底部数字条、戒掉默认米黄赤陶/深灰霓虹紫皮肤、全站 `<= 2` 字体与正文 3 档字号铁律、禁用眉标/装饰胶囊/卡片套卡片/伪编号/`transition: all`，以及桌面首屏+下滚中下部+`390x844` 手机屏实看清单）；在 [skills/kelin-ui/SKILL.md](skills/kelin-ui/SKILL.md) 确立三层优先级栈与 `impeccable` 全场景路由（`init`/`document`/`shape`/`new-work`/`extract`/`critique`/`audit`/`polish`/`harden`/`onboard`/`distill`/`bolder`/`quieter`/`typeset`/`layout`/`colorize`/`animate`/`clarify`/`adapt`/`optimize`/`live`/`generate`），拉齐行宽、等宽字体与动效属性口径并复用 `impeccable hooks` 结果不重复检查。
- **新增 `kelin-deepsearch` 并接入只读路由**：新增 [skills/kelin-deepsearch/SKILL.md](skills/kelin-deepsearch/SKILL.md)（先摸全貌再拆 3–5 个不重叠子问题、严格服从 `budget.mjs` 实时子代理额度与单浏览器实例护栏、每路 8–12 步预算止损、一手信源与绝对日期、防掉队拖死、2 句顶层结论 + 必列 `未解决/存疑` 章节）；更新 `kelin-mode/scripts/mode.mjs`（不改变原写入意图词表，仅在只读 `investigate` 剧本内对深度调研/横评/技术选型/竞品对比挂载 `kelin-deepsearch`，页面改动与复合开发任务仍走开发流），同步更新 `kelin-plan`、`playbooks.md`、`routing.md` 与 `mode.test.mjs`。
- **索引、评估、配方与归属对齐**：`gen-docs.mjs` 更新生成 [docs/skills.md](docs/skills.md) 与 [agents-digest/kelin-AGENTS.md](agents-digest/kelin-AGENTS.md)（41 skills，1,094 bytes），补充 `evals/trigger-evals.json` 触发用例与 `recipes.json` 第 19 条回读配方，并在 [NOTICE](NOTICE) 与 [README.md](README.md) 登记 `demolab` 与 `impeccable` 归属。

# 0.27.0（2026-12-07）

新增 **WorkBuddy 原生完全体插件支持**（底层 CodeBuddy 引擎，40 skills + 3 agents + 2 hooks，与 Antigravity / ZCode / Codex 同级）：

- **WorkBuddy 清单与市场配置**：新增 `.codebuddy-plugin/plugin.json` 与 `.codebuddy-plugin/marketplace.json`，四份插件清单（`.antigravity-plugin` / `.codebuddy-plugin` / `.zcode-plugin` / `.claude-plugin`）统一升至 `0.27.0`，且 `release.mjs` 同步更新市场清单版本字段。
- **WorkBuddy 钩子与 Node 定位器**：新增 `hooks/workbuddy-hooks.json`（原生 `command` 类型，使用 `${CODEBUDDY_PLUGIN_ROOT}`）与可执行脚本 `hooks/run-node.sh`（按 `WORKBUDDY_EXTRA_PATHS` → `~/.workbuddy/binaries/node/versions/*` → `PATH` / 常见路径依次查找，解决桌面版 WorkBuddy 无登录壳 PATH 找不到 Node 的问题）；升级 `hooks/session-start.mjs` 与 `hooks/pre-tool-use.mjs` 原生识别 `--host workbuddy`、`CODEBUDDY_PLUGIN_ROOT` / `CODEBUDDY_PROJECT_DIR` / `CODEBUDDY_WORKSPACE_ROOT`、`.workbuddy/skills` 验证技能发现以及 `NotebookEdit`（`notebook_path`）/ `create_file` / `replace_string_in_file` / `multi_replace_string_in_file` 写工具别名。
- **一键完全体安装与卸载**：新增 `skills/kelin-mode/scripts/install-workbuddy.mjs` 并接入 `install.sh --host workbuddy`——用户级默认通过 `flock` 独占锁与原子目录交换将干净副本安装至 `~/.workbuddy/plugins/marketplaces/kelin-stack-market/plugins/kelin-stack/`（将 `hooks/workbuddy-hooks.json` 落为 `hooks/hooks.json`、规范化 3 个子代理 frontmatter、排除 `.git` 与 ZCode/Antigravity 钩子），全程不改写 WorkBuddy 私有配置文件（`known_marketplaces.json` / `settings.json`），首次在客户端添加本地市场目录并启用即可；拒绝符号链接目录/清单与未知目录覆盖；支持 `--dry-run`、`--uninstall`、`--subset` 与 `--scope project`（`.workbuddy/skills`）。
- **全套门禁、冒烟与文档对齐**：`mode.mjs`、`prefs.mjs`、`offline-check.mjs`、`catalog.mjs`、`registry.json`、`neat-check.mjs`、`release.mjs`、`kelin-policy.json` 与 `verify-stack.mjs smoke --host workbuddy` 全部纳入 WorkBuddy；新增 `skills/kelin-verify-stack/tests/workbuddy-plugin.test.mjs` 回归测试，并更新 `README.md`、`AGENTS.md`、`docs/support-matrix.md`。

# 0.26.1（2026-12-07）

补齐 `kelin-plan` 规划期的按需线上调研规则，减少技术选型与第三方集成时依赖过时记忆或重复造轮子：

- **`kelin-plan` 按需线上调研**：在「摸清现状（只读）」步骤与技能描述中明确触发条件——仅当涉及新技术选型、第三方库/接口集成或准备自建通用能力时，先联网查最新官方文档、成熟开源方案与已知坑点（注明来源与日期）并写入 `# 现状` 与方案对比；仅改自家已有业务代码则直接跳过；同步在反模式中补齐「靠旧记忆硬写、不查最新文档也不跑探针」的警示。

# 0.26.0（2026-11-28）

吸收 `pstack` 场景剧本路由、开场问题校准与 PR 易审化实践（不膨胀技能数量，全部收口进现有核心技能与脚本门禁）：

- **`kelin-mode` 九条剧本路由与只读硬护栏**：在原有 5 条工程主轨道（`feature`/`fix`/`legacy`/`audit`/`light`）外新增 4 条轻量场景剧本——`investigate`（只读调研/讲原理，`intake → investigate → done`）、`prototype`（抛弃式原型/10 行真探针，`intake → prototype → done`）、`resume`（跨会话续做与安全暂停交接，`intake → handoff → done`，若已有活跃 `.kelin/state.json` 仍保留原轨道不覆盖）、`babysit`（PR 值守/修 CI/分支清理，`intake → babysit → done`）；`routeTask` 返回新增 `playbook` 与 `readOnly` 字段，明确要求只读（即便提及报错/重构/修改方式）一律强制进 `investigate`（或全仓 `audit`），不串联 `setup` 写入，绝不误送开发建分支流程；新增 [skills/kelin-mode/references/playbooks.md](skills/kelin-mode/references/playbooks.md) 写明四条轻剧本步骤，并将新产物与 `changed-features.json` 纳入 `done` 后自动归档清单。
- **`SessionStart` 单真源同步**：`hooks/session-start.mjs` 直接从 `mode.mjs` 导出 `PHASES_BY_MODE` 派生 `VALID_MODES`，消除模式集合重复定义，原生识别四条新剧本状态与配套技能。
- **`kelin-grill` 开场三步校准**：在首轮拷问前融入 `pstack` 的 `in-your-own-words` / `reframe` / `sharpen` 思路——先大白话复述意图、再给模糊描述定名纠偏、最后拔高客观验收标尺并将可实验选择分流到 `kelin-mode prototype`。
- **`kelin-ship` PR 易审化清单**：吸收 `make-pr-easy-to-review`，明确按依赖顺序分层提交、改写历史前后校验 `HEAD^{tree}` 一致、在 PR 正文开头给出审查 TL;DR 与文件阅读顺序。
- **回归测试补齐**：`mode.test.mjs` 新增 4 条新剧本端到端状态机流转、归档与「明确只读不得误入开发流」回归矩阵；`session-start.test.mjs` 新增新剧本状态注入测试。

# 0.25.0（2026-11-25）

验证闭环补缺（第二批，分支 `feat/verify-loop-hardening`）：

- **破坏性变化：`skipped:true` 必须带合规 `skipReason`（第一批，提交 914eb98 的行为收紧说明）**：旧规格里 `skipped:true` 缺 `skipReason`、或原因不合规（要求非空、≤160 字符、可打印 ASCII、不含反引号和尖括号）的 verify.json，`run-acceptance.mjs` 现在会在**执行任何命令之前**以退出码 2 失败（0.24.0 及之前会静默跳过并当通过处理）。迁移办法：给每个 `skipped:true` 的检查补一条写明阻塞原因与最近可达路径的 `skipReason` 字段。
- **验证闭环四缺口（第一批，提交 914eb98）**：补齐 verify 实例新鲜度校验（过期实例不再当有效证据）、改动路径消费（verify 结果按本次改动路径分类执行）、skipReason 显性化（跳过的检查必须带原因，不静默当作通过）与失败回退路径（验证失败时回退到可复核的基线动作），让验证闭环的四类绕过口全部变成机器可拦。
- **合并门前机器核对远端 CI 与 HEAD（本批，kelin-ship）**：`merge-lane.mjs` 新增 `--pr <N>`（**不传 `--pr` 时普通分流的输出与退出码不变**；`--help` 文本新增 `--pr N` 属于文本变化）：依次核对工作区干净（`dirty`）、PR 非 draft（`draft`）、PR head SHA 与本地 HEAD 一致（`mismatch`，输出两个 SHA）、该 head 的检查全绿（`fail` / `pending` / `none`，`gh` 调用失败为 `error` 且不当成通过），核心逻辑抽成可导入纯函数 `evaluatePrCi`，理由字段全部按仓规限为可打印 ASCII 且 ≤160 字符；`kelin-ship/SKILL.md` 把自动合并门第 1 条与证据绑定段的执行方式绑定到 `merge-lane.mjs --pr <N>` 命令输出，`ci.status` 非 `pass` 一律不许合并，`--match-head-commit <SHA>` 锁定要求保留。
- **值守分类看日志证据、等待有上限（本批，kelin-watch）**：`watch.mjs` 失败分类改为证据优先级「日志 > 名字 > unknown」——对能定位到 Actions run/job 的失败 check 拉取失败日志尾部（≤8000 字符）判类（代码/环境/网络/权限），名字正则降级为无日志时的兜底且每个失败项带 `source`（`log`/`name`/`none`）与 `note`；无日志且名字无信号时给 `unknown` 并提示人看一眼，不许无证据当 code 开修；`total === 0` 结论改 `no-checks`（退出 2）不再报 pass；补齐文档已承诺的 `--interval <秒>` / `--max <次数>` 有限轮询（只在 pending 时继续、到上限带 pending 返回、只打印状态变化），分类与轮询抽成可导入纯函数并新增 `skills/kelin-watch/tests/watch.test.mjs`。
- **假绿修复轮：机器门禁证据收紧（本批终审 7 条，同一分支追加）**：
  - `merge-lane.mjs --pr`：工作区查询失败不再当干净——`git status` 显式带 `--untracked-files=normal`（命令行参数覆盖用户 `status.showUntrackedFiles` 配置），`git status` 或 `git rev-parse HEAD` 退出非 0 时 `ci.status=error`、`ok:false`；远端证据必须完整——`isDraft` 必须是显式布尔（缺失即 `error`），rollup 按 GitHub 两种检查类型分别判定（CheckRun 要求 `status=COMPLETED` 且 `conclusion=SUCCESS`，StatusContext 要求 `state=SUCCESS`），识别不了的形状归 `unknown` 不通过，且必须至少有一条明确成功——只有 SKIPPED/NEUTRAL 的 rollup 归 `none` 不通过，有成功项时其余跳过项才可放过。
  - `watch.mjs`：判定以 `bucket` 为准（`fail`/`cancel` 失败、`pending` 等待、`pass` 通过、`skipping` 中性），`state` 与 `bucket` 矛盾或 bucket 缺失/无法识别归 `unknown`（退出 2 交人看，不报 pass），修复 `state=ERROR`/`state=EXPECTED` 被报成 pass 的假绿；识别 gh 的真实「no checks reported on the '<branch>' branch」失败响应为 `no-checks`（退出 2），其他 gh 失败仍按通用错误退出 2。
  - `map-check.mjs --changed-from`：先 `git rev-parse --verify <ref>^{commit}` 解析成 SHA，失败退出 2 并提示是否误传了文件路径（此前传路径会算成「无需验证」的假绿）；取路径改用 `git diff --name-only --no-renames -z <sha> --`，重命名场景旧路径（含 owner 归属）与新路径同时计入，旧 owner 的验证项不再消失。
  - `map-check.mjs` 新增 `--verify <path>`（默认 `.kelin/verify.json`，文件不存在则跳过）：比对 `matched` 的 feature 集合与 verify.json `checks[].feature` 声明集合，缺项输出 `missing` 数组并退出 1；`run-acceptance.mjs` 允许并透传 `check.feature`（可选字符串，1-64 位可打印 ASCII，不含反引号和尖括号），裁决语义不变；`kelin-mode` 路由规定 verify 阶段必须跑 `map-check.mjs <map> --changed-from <base> --verify .kelin/verify.json`，退出非 0 不得 advance，无法覆盖的 feature 用 `skipReason` 申报（仍判 INCONCLUSIVE）。

# 0.24.0（2026-11-23）

系统吸收上游 `pstack` / `open-pstack` / `noodle` 防审查钻牛角尖机制，补齐审查契约、噪音分诊与合并门分层（PR #29 / #30 / #31）：
- **仓库级 `REVIEW.md` 审查契约与基线安全注入（PR #29）**：新增通用模板 `skills/kelin-mode/templates/REVIEW.md` 与本仓 `REVIEW.md`（纳入 `verify-stack` `registry.json`）；`mode.mjs setup` 支持 `--with-review-policy` 预览与幂等生成并将路径安全校验前置到首次写入前；`delegate.mjs` 在 `role=review` 首轮自动读取并追加基线分支权威 `REVIEW.md`（防止待审分支篡改审查口径，提供 `--allow-worktree-review-policy` / `--no-review-policy` 及仓外符号链接拦截）。
- **按体量建议限额与怀疑式噪音分诊表（PR #30）**：新增 `skills/kelin-review/references/noise-triage.md`（修复 / 证据驳回 / 交人拍板三分法与 6 条内置低风险噪音模式，保留 `gate-scan` 门禁放宽交人拍板优先）；`kelin-review/SKILL.md` 与 `agents/kelin-reviewer.md` 补齐小改每维 ≤1 条（总计 ≤3 条）、大改每维 ≤4 条的非阻断上限与“无实质问题直接输出 `CLEAN`”规则。
- **自动合并门快/严车道与机器分流脚本（PR #31）**：新增只读分流脚本 `skills/kelin-ship/scripts/merge-lane.mjs` 及测试 `skills/kelin-ship/tests/merge-lane.test.mjs`，统一从仓根按文件数（≤2）、改动行数（<50）、高危路径表、二进制 diff、未追踪文件与 `gate-scan` 联动结果输出 `fast | strict | none`；`kelin-ship/SKILL.md` 同步拆分为快车道（低风险小改 CI 绿 + 本地自验即可合并、深度审查事后 fix-forward）与严车道（强阻塞跨模型审查与 `CURRENT` 回执），守住部署与依赖机器人两条红线。

# 0.23.1（2026-11-23）

`review-check` 签章与 `kelin-mode` 流程门禁统一升级为「结构化裁决 + 正文松绑」并补齐防钻牛角尖规则：
- **结构化封面优先，正文彻底松绑**：`review-check.mjs` 新增并导出 `evaluateReviewReport`，优先读取报告顶部 YAML frontmatter 的 `verdict: clean | findings | failed`（及可选 `reviewers` / `failed_reviewers` 状态）；正文只需非空且无未闭环 P0/P1，正文中英文或代码块引用失败示例均不再误伤。
- **末尾裁决兼容与边界封堵**：无封面报告改为仅认剥除 HTML 注释后的末尾有效行 `CLEAN` / `FINDINGS`（堵死隐藏注释藏词与正文中间示例代码混充）；失败声明检测改跑在剥除代码块和注释后的正文上并忽略英文大小写（修 `Review Failure:` 漏拦与代码块引用误伤）。
- **单真源统一门禁与委托结构化提取**：`kelin-mode/scripts/mode.mjs` 删除独立旧正则，在 `review` / `ship` 阶段统一复用 `evaluateReviewReport`，消除签章与推进打架及旧回执绕过；`kelin-delegate/scripts/delegate.mjs` 在长输出截断前从完整原文提取 `verdict`（`CLEAN` / `FINDINGS` / `MISSING`）随 JSON 返回。
- **防审查钻牛角尖底线**：`kelin-review/SKILL.md` 与 `agents/kelin-reviewer.md` 吸收 `pstack` / `open-pstack` 经验，明确「可达 ≠ 有后果（实际使用面原则）」「怀疑式分诊（修复/驳回/交人拍板，禁止逢评必改）」与「拆前提止损（同一前提连修两轮不过即换结构方案）」。

# 0.23.0（2026-11-23）

对照 poteto/noodle 对抗审查模式补齐委托审查硬约束与自动合并门（SKILL.md 文本 + delegate.mjs 截断保留头尾 + 版本号）：

- **审查者硬约束（kelin-review）**：对抗审查者必须跑在对面模型的 CLI 上（Claude 系代理显式走 `kelin-delegate --runner codex --role review` 的 codex exec 只读沙箱；Codex 系代理显式走 `claude -p --permission-mode plan` 只读，不支持该模式或无法保证只读时按审查失败处理，不得以禁部分工具充当只读），均不经 delegate 路由且通用角色路由只能作为对抗审查之外的补充视角、不能充当必需审查者，指定入口不可用按审查失败处理，禁止用运行在自家模型上的子代理或内部委托机制充当独立审查者、不把本家模型输出计为独立审查。
- **审查失败显性化（kelin-review / kelin-delegate）**：审查者输出缺失、为空、超时或异常退出 = 显性失败，必须点名写进审查结论，禁止静默当作"无发现"；委托命令必须显式带 `--timeout`，超时给出退出码或日志尾部等可诊断信息；审查报告末行必须是机器可读裁决（无发现 `CLEAN`、有发现 `FINDINGS`，从返回 JSON 的 `response` 字段读取），末行缺失按审查失败处理；全部必需审查者返回合法末行裁决且主裁完成裁决才允许签回执，存在未消解审查失败时禁止签 `CURRENT`、禁止合并，首轮放行同此前提；`review-check --write` 无审查报告或报告为空/无逐条发现与裁决记录时拒绝签章（须 `--review FILE` 或 `.kelin/review.md`），无报告哈希的 stamp-only 旧回执一律不判 `CURRENT`；delegate.mjs 长 `response` 截断改为保留头尾（仅超 14000 字符才前 12000 + 末 2000 拼接加省略标记，避免头尾重叠），末行裁决不再被截掉。
- **Lead Judgment 与意图先行（kelin-review）**：按固定顺序处理外来发现——去重 → 逐条回读取证并明判接受 / 驳回加一句理由（证据不足在裁决中说明理由后剔除）→ 筛出行动项，回读剔除环节同样只许记录驳回理由后剔除，点名误报、过度引申、把风格当实质三类典型问题；审查开始先一句话写明改动意图，只挑战是否达成意图、不挑战意图本身，意图与发现一起进结论；意图先行不豁免 gate-scan 与安全检查。
- **体量分档与自动合并门（kelin-review / kelin-ship）**：审查档位叠加体量维度（< 50 行且 ≤ 2 个文件轻量核验、≥ 50 行或 ≥ 3 个文件独立深审、> 200 行或 ≥ 5 个文件独立深审 + 全量对抗审查），与风险档位取更严者、同时命中多档按最高档执行，体量档绑定首轮完整 diff、后续按增量复验；kelin-ship 新增自动合并门：部署检查前置（触发部署的仓库须有明确部署授权），六条全满足才可合并（CI 全绿且用例只增不减、review 回执 CURRENT 且 P0/P1 = 0、PR 写明回滚方式、非依赖机器人 PR、gate-scan 无未解释放宽、不碰生产配置/密钥/迁移高危区），证据采集前工作树须干净且 HEAD == 远端 PR head SHA，审查回执、CI 与 gate-scan 须绑定同一远端 head SHA 并用 `gh pr merge --squash --match-head-commit`（按仓库策略选 merge/rebase/squash）锁定；Dependabot 大版本 PR 直接关与"合并即部署"仓库部署确认两条红线优先于本门通用兜底。

# 0.22.0（2026-11-21）

全面对齐上游 `pstack` / `open-pstack` 工程强约束，并落地 `kelin-mode` 零门槛自动化：

- **可信证据与发布门禁绑定**：`kelin-verify/run-acceptance` 支持 `--root` 与多维哈希（`specHash` / `worktreeFingerprint` / `requiredIds` / 三值 `verdict`）；`kelin-audit` 强制覆盖声明表（校验状态列与已审计数）并接入 `audit` 只读状态机轨道；`kelin-verify-stack` 与 `kelin-release` 绑定 `gitHead`、`treeHash`、干净工作区校验、`verificationLevel` 与 `--require-live`；`kelin-benchmark` 与 `kelin-decision-log`（需至少一条实质决策记录，单独 `start` 标记会拒绝）封堵零工作量定向结论与无决策日志通过。
- **门禁静态扫描补盲（`kelin-review` / `kelin-ship`）**：新增注释通道 `extractComments()`，精准捕获注释里的 `RH-13`、`try/catch {}` 跨行吞异常、整文件删除测例/快照、C 转义路径与无关快照篡改，同步修正字符串字面量与更严格超时收紧的误报；`preflight --strict-gates` 强制拦截。
- **计划门禁与 Guard 棘轮机制**：`kelin-plan` 升级 `check-plan.mjs`（依赖环检测、单任务 `- verify:` 与 `planHash`）与 `plan-gate.mjs`（双镜头审查与决策哈希绑定）；`kelin-guard` 新增 `arch` 架构防线、`enforcedIn` 机制检查、例外到期校验与 `ratchet-check.mjs --strict-shrink` 只减不增计数棘轮；`kelin-refine` 等补齐注释审改分离与溯源规则。
- **项目验证与跨宿主冒烟验证**：`kelin-verify-app` 保留 HTTP 方法、`limit` 提至 30、生成稳定 ID 与现有测试框架探测，并支持 `--write --sync` 增量同步不覆盖手改；`kelin-verify-stack` 支持多用例 `(feature, caseId)` 回执校验，并新增离线零 token `smoke --host antigravity|codex`。
- **`kelin-mode` 零门槛丝滑接入**：`mode.mjs` 新增只读预览 `setup`（`--apply` 接入 `AGENTS.md`、`.gitignore`、`kelin-policy.json` 及可选 `--with-verify-app`/`--with-precommit`）与 `route` 自动路由（按任务判定模式、companion skills、`needsGrill` 与续跑检测）；`init --task` 自动选模式并在上一轮 `done` 后自动归档到 `.kelin/history/`；`SessionStart` 同步注入配套技能与未接入提示。

# 0.21.0（2026-11-20）

- **验收 CLI 升级（吸收 `cli-for-agent` / `verify-this`）**：`skills/kelin-verify/scripts/run-acceptance.mjs` 新增 `--help`/`-h`（带示例）、纯 stdout `--json`（可直接重定向给 `kelin-mode` 的 `acceptance.json`）、执行前整份规格校验（缺参/重复 id/小数或越界 `timeoutMs`/含 NUL 字符/未知参数立即退出 2 且零副作用，兼容旧 `"5000"` 与 `0`）、进程组超时终止（`SIGTERM` → 宽限 `SIGKILL`）与大输出防截断；`kelin-mode/scripts/mode.mjs` 在 `refine` 阶段补齐 `acceptance.json` 的 `ok:true` 校验；新增单元测试 `verify-acceptance.test.mjs`。
- **验证方法论与项目验证维护（吸收 `pstack` / `control-cli`）**：`kelin-verify` 补齐最小可重跑验证脚本、预声明三值裁决（`VERIFIED`/`NOT VERIFIED`/`INCONCLUSIVE`）与 dry-run 副作用核查；`kelin-verify-app` 修正不再用 `--force` 覆盖手工旅程，加入三类失败分流（地图漂移/驱动缺口/产品真坏）、旅程失败后重跑体检/重置状态、新断言“先见其失败”与 `references/cli-harness.md`（`tmux`/PTY 确定性等待与清理隔离）；`generate.mjs` 补 `--help` 与严格参数校验。
- **代码即注释与工程底线升级（吸收 `no-comments` / `deslop` / `correct`）**：`kelin-refine` 合并重复注释段落为「代码即注释」（五类严格白名单、自家怪行为=重构目标、`shortcut:` 临时债务、约束注释溯源编码后删、抑制注解 diff 核定、清理内部信任边界多余 `try/catch`）；`kelin-guard` 新增 0 级「架构消除」并强调结构防住后删文档规则；`kelin-correctness` 补行为测试第二刀与修复须有运行时证据；`kelin-principles` 与 `kelin-plan` 精炼补入先减后加、边界纪律与低成本实测原型；更新 `NOTICE` 与 `registry.json`。

# 0.20.0（2026-11-20）

- **Antigravity 原生插件**：新增 `.antigravity-plugin/plugin.json`、根目录 `hooks.json`、`rules/AGENTS.md`、`assets/logo.svg`，三份插件清单统一升至 `0.20.0`，ZCode / Antigravity 共用全部 40 skills、3 agents 与 2 个钩子脚本。
- **双宿主钩子适配**：`hooks/session-start.mjs` 与 `hooks/pre-tool-use.mjs` 支持 `--host antigravity` 及自动识别；`SessionStart` 按 AGY `injectSteps` 格式注入并兼容空工作区；`PreToolUse` 支持 `run_command`/`write_file`/`edit_file` 等工具，放行用 `{"decision":"ask"}` 交回宿主默认权限，高危用 `force_ask`，灾难与越界冻结用 `deny`。
- **安装器升级**：`install.sh --host antigravity --scope user` 默认安装干净原生插件包到 `~/.gemini/config/plugins/kelin-stack`（排除 `.git` 与 ZCode 专用 `hooks/hooks.json`，通过 `agy plugin validate --strict` 零警告）；`--subset` 修正为装入 `~/.gemini/config/skills/`。
- **门禁与 neat 对齐**：`offline-check`、`verify-stack`、`registry.json`、`neat-check`、`release.mjs`、`kelin-policy.json` 纳入 `.antigravity-plugin/plugin.json` 与 `hooks.json`；新增双宿主钩子与安装器单元测试；同步 README、AGENTS.md、support-matrix 与 kelin-safety 文档。

# 0.19.0（2026-11-18）

- **新 skill**：`kelin-grill`（拷问）——移植 Matt Pocock 的 grilling（`mattpocock/skills`，MIT，32.7 万 star，2026-11-18 版）。设计树 + 轮次：每轮问完整个前沿、每题给推荐答案、事实自己查、决定交给人，前沿问空才算收。定位在 `kelin-plan` 之前，专治“还没想清楚就开写”。补了它与 plan/product/goal/architect/review 的分工、反模式与下游衔接。
- gen-docs 分组加入 `kelin-grill`；README 命令数 39 → 40。

# 0.18.0（2026-11-18）

跨宿主大版本：ZCode / Codex / Antigravity 三宿主可用（能力边界见 docs/support-matrix.md）。

- **安装**：`install.sh` 支持 codex/antigravity 项目级（共用 `.agents/skills/`）与用户级、`--subset` 子集、幂等与安全卸载（只删清单内自有条目）。
- **自定位**：全部 SKILL.md 脚本调用改 `$SKILL_DIR` 占位符；drift-check 升级为查 66 处引用并拦截仓库根相对调用。
- **新 skill**：`kelin-delegate`（三 runner 委托、四角色记忆、读类强制只读沙箱、codex/agy 会话续接）；`kelin-branches`（分支看板：合入五分类、三分组、只报不动）。
- **方法论吸收（oil-dev-skills）**：根因排查手册进 correctness；执行快规则（测试控频）进 tdd/verify；plan 增加"本期不做"+好差对照（check-plan 强制）；guard/agents 严进常删；review 回读剔除；worker 禁自行提交；AGENTS 骨架加开发约定节；全部 skill 补下游衔接表。
- **精简**：kelin-architect 并入 kelin-plan 设计草图节（触发词重叠修复）；触发词全量审计零重叠。
- **行为 eval**：evals/fixtures 三 case（generate→install→delegate→grade 全链路），首轮实测两过一 3/4。
- **个人偏好**：`~/.kelin/preferences.md`（四层优先级，host 覆盖回退共享）。
- **安全钩子改为 opt-in**：`KELIN_SAFETY` off（默认）/relaxed/strict 三档；修复 `sh -c` 引号与 `git -C` 包装绕过（附回归测试）。
- CI 补 drift-check 与全量测试文件。
- **遗留清理（同日）**：gate-scan 新增 CircleCI/Buildkite/Azure/Bitbucket 识别（含测试）；委托审查输出契约强制逐条 `file:line`（review+delegate 双侧）；fixture 判分器结构化断言 + `--selftest` 关键词堆砌负例；run-fixture 退出码纳入 delegate 成败；吸收 oil-explore 快速探索档进 kelin-map、审查风险分层档进 kelin-review；明确与 oil-delegate 共装分工规则。


## v0.17.0 - 2026-11-11

- SessionStart 自动激活：每个会话注入 kelin-mode 入口、当前 mode/phase、本地 verify-* skill 和安全钩子状态，用户不需要每次点名 skill。
- `kelin-health` 修复单元测试命令：显式传测试文件列表，不再在 Node 26 下报找不到模块。
- `kelin-review/gate-scan` 默认基准改为 `origin/main`（回退本地 main/master 或 HEAD），提交后仍能扫描；测试文件先剥离字符串/注释，减少夹具误报。
- `kelin-ship/preflight` 强制评审指纹：`.kelin/review.json` 存在时只接受 `CURRENT`；支持 `--require-review` 和 `--no-review`。
- `kelin-mode` 增加阶段路由：design/verify/review/ship 分别接入 benchmark、safety、verify-app、health、brief、review 指纹。
- `kelin-safety` 补绕过：引号根路径、`find -delete`、`xargs rm`、`git push +main`/`--mirror`、冻结状态下的 Bash 重定向写文件。
- `kelin-evals` 增加五步编辑阶梯和四层落点；`skill-bill` 默认对比 `origin/main`，支持 `--base`。
- `kelin-docs` 文档覆盖率、`kelin-audit` 覆盖声明、`kelin-verify-app` 生成器等沿用 0.16.0。

## v0.16.0 - 2026-11-11

- 新增 `kelin-benchmark`、`kelin-brief`、`kelin-safety`、`kelin-verify-app`、`kelin-test-audit`、`kelin-health`。
- `kelin-review` 增加门禁完整性扫描和评审指纹；`kelin-ship` 只接受 CURRENT。
- `kelin-audit` 增加覆盖声明；`kelin-architect` 增加双候选；`kelin-decision-log` 增加证据指针校验。
- `kelin-evals` 增加体量账单和引用漂移；`kelin-ci` 增加按改动裁剪；`kelin-docs` 增加文档覆盖率。
- 新增 `kelin-worker` 代理；`kelin-refine` 增加注释审查；`kelin-principles` 增加六条工程原则。
