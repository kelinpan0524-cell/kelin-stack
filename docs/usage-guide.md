# Kelin Stack 架构与实战使用指南

> 离线交互版见 [Archify 交互说明页](./index.html)（含可缩放原生图、节点搜索与源码行号悬停预览；仓库启用 GitHub Pages 的 `/docs` 目录后可直接在线访问）。全量命令清单见 [Skill 索引](./skills.md)，五宿主细则见 [跨宿主支持矩阵](./support-matrix.md)。

这份指南回答三个高频问题：**Kelin Stack 内部怎么运转**、**每次开对话系统如何分流**，以及**36 个技能分别在什么场合出场**。

---

## 一、五层运行架构

Kelin Stack 不是堆叠提示词，而是把「规划复审、实跑验收、独立审查、交接续跑」拆成五层可核验结构，所有关键回执落在项目 `.kelin/` 目录并绑定 Git 工作树指纹。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/readme/arch-overview-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="../assets/readme/arch-overview-light.svg">
    <img src="../assets/readme/arch-overview-light.svg" width="100%" alt="Kelin Stack 五层运行架构图">
  </picture>
</p>

| 分层 | 核心组成 | 解决什么问题 |
| --- | --- | --- |
| 宿主接入层 | Codex、Antigravity、Hermes、WorkBuddy、ZCode | 统一工作流状态，换会话或切换编程助手都能接着做 |
| 运行时钩子层 | `SessionStart` 与 `PreToolUse` / `pre_tool_call` | 开场仅注入 3 行动态状态；写码前自动校验计划门禁与安全冻结 |
| 编排与技能层 | 4 个常驻核心入口 + 32 个静音专职技能 | 避免 36 个技能挤爆开场上下文，进入对应阶段再按路径加载 |
| 状态与配置层 | 仓库 `.kelin/` 状态库 + 本机 `~/.kelin/delegate.json` | 落盘状态机、计划/验收/自审指纹回执；个人分工仅留本机不入仓 |
| 独立复审层 | 外部只读 Codex 或全新只读子代理 | 落实写审分离，禁止同一助手自写自签 |

### 两个相互独立的运行时开关

- **工作流写门禁（`KELIN_WORKFLOW_GATE`，默认 `on`）**：在写文件或打补丁前检查 `.kelin/plan.md`、`plan-gate.json` 及 `light` 单文件低风险边界，未过门禁直接拦截改码。
- **高危安全与目录冻结（`KELIN_SAFETY`，默认 `off`）**：写入 `echo strict > ~/.kelin/safety.mode` 后开启，负责拦 `rm -rf /`、强推默认分支以及 `.kelin/freeze.json` 范围外写入（详见 [kelin-safety](../skills/kelin-safety/SKILL.md)）。

---

## 二、每次对话如何自动分流（9 条剧本 + setup）

你不需要背诵底层命令。直接用自然语言提出需求，`kelin-mode` 的 `route` 逻辑会按「接入检查 → 只读护栏 → 单文件轻改 → 短平快协同 → 完整工程轨道」的顺序自动定轨。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/readme/dialog-routing-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="../assets/readme/dialog-routing-light.svg">
    <img src="../assets/readme/dialog-routing-light.svg" width="100%" alt="Kelin Stack 每次对话自动分流图">
  </picture>
</p>

| 对话场合与示例说法 | 命中剧本 | 运行特征与安全边界 |
| --- | --- | --- |
| 新仓库接入：「kelin mode setup，先预览」 | `setup` | 默认只读体检，经你确认后再带 `--apply` 写入 |
| 查代码原理或排错：「只读查一下为什么报 500，别动代码」 | `investigate` | 强制只读护栏，输出文件行号证据，不改业务文件也不建分支 |
| 全仓体检：「全仓审查，只读，查安全、正确性和测试缺口」 | `audit` | 只读体检，先生成 `feature-map.json`，再输出分级报告与覆盖声明 |
| 单文件微调：「改一个按钮文案，低风险小修」 | `light` | 4 阶段快轨（免计划），仍跑验收与交付预检；扩到多文件或高危路径自动升档 |
| 做新功能：「给报价单加上批量导出和角色权限校验」 | `feature` | 完整 10 阶段门禁；需求含糊时自动挂载 `kelin-grill` 先问透 |
| 修 Bug 回归：「修复导出漏掉最后一行并补上防再犯检查」 | `fix` | 完整 10 阶段门禁；先复现写测试，修完配套 `kelin-guard` |
| 改老项目：「重构老订单逻辑，不能弄坏旧接口」 | `legacy` | 完整 10 阶段切片模式；先建可重复基线、功能地图与特征测试，一次动一缝 |
| 试水做探针：「先写个 10 行最小探针测一下这个新钩子通不通」 | `prototype` | 隔离草稿区抛弃式实验，拿真实观察定方向后再进 `feature` |
| 隔天续做或停手：「我们做到哪了，接着上次继续」 | `resume` | 读 `.kelin/state.json` 或重建现场，跳过已完成步骤；暂停时生成交接单 |
| 盯 PR 与清分支：「盯着这个 PR，CI 挂了帮我查原因」 | `babysit` | 区分四类 CI 失败、逐条核对评审评论、只报可删分支清单不擅自删 |

> 纯概念问答、头脑风暴或与代码仓无关的日常闲聊，不会强行拉进 `kelin-mode`。

---

## 三、完整工程轨道（feature / fix / legacy）10 阶段闭环

仅 `feature`、`fix` 与 `legacy` 三条主轨道启用完整 10 阶段；其余剧本按需裁剪为 3 到 5 个阶段。每跨过一道门禁关口，`mode.mjs advance` 都会核验对应 JSON 回执与 Git 工作树指纹，改动代码后旧回执立即作废。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/readme/ten-stage-loop-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="../assets/readme/ten-stage-loop-light.svg">
    <img src="../assets/readme/ten-stage-loop-light.svg" width="100%" alt="完整工程轨道 10 阶段与门禁回退闭环图">
  </picture>
</p>

1. **接单与摸排（`intake` → `map`）**：对齐仓库 `AGENTS.md` 与风险红线；`feature`/`fix` 可用 `advance --to design` 连进，`legacy` 必须先落 `feature-map.json`。
2. **计划与独立复审（`design`）**：先写 `.kelin/plan.md`，再交由独立只读审查者产出 `plan-gate.json`。仅剩 P2/P3 记录即放行；计划只要改过就重审新版。
3. **测试先行实现（`build`）**：遵循 `kelin-correctness` 红-绿-重构小步修改；修 Bug 同步补 `kelin-guard`；高风险场景可先用 `kelin-safety` 冻结允许写入的目录。
4. **实跑验收取证（`verify`）**：先写 `verify.json`，实跑拿到 `acceptance.json`（三值裁决仅 `VERIFIED` 放行，跳过必需项判 `INCONCLUSIVE`）。任何一条失败必须 `rewind` 回 `build`。
5. **门禁扫描与对抗自审（`review`）**：先跑 `gate-scan.mjs` 检查测试/CI/配置有无无依据放宽，再输出 `.kelin/review-gate.json` 并用 `review-check.mjs --write --render` 绑定指纹。常态 2 轮、收敛最多 4 轮，P0/P1 清零放行。
6. **精炼、交付与复盘（`refine` → `ship` → `reflect` → `done`）**：diff 较大时删冗余并对齐文档；`ship` 跑 `preflight.mjs` 拦截默认分支、表格数据、密钥和过期回执，并按快/严车道开 PR；复盘沉淀后推进到 `done`，下次 `init` 自动归档至 `.kelin/history/`。

---

## 四、36 个技能分场合速查

日常开场只常驻 4 个入口（下表标 ★），其余 32 个静音按需加载。多数时候不用手动点名，遇到特定痛点直接叫出对应名字即可。

### 1. 想清楚：开工前、调研与建基线（10 个）

| 技能 | 触发方式 | 典型使用场合 |
| --- | --- | --- |
| ★ `kelin-mode` | 常驻入口 | 跨文件开发、修 Bug、接入仓库的总入口与状态机 |
| `kelin-grill` | 自动挂载或点名 | 想法模糊、边界没想清时只问不答，按设计树逐层问透 |
| `kelin-reframe` | 点名 | 外行话说不清需求时，拆问题定性、给专业术语与相邻领域借词并拔深重写提示词 |
| `kelin-product` | 涉及产品需求自动挂载 | 含用户角色、权限审批、导入导出、后台表单时先定产品底线 |
| `kelin-plan` | `design` 阶段自动加载 | 改超过 2 个文件、动数据或接口前出方案、做事前验尸（Pre-mortem）并过独立复审 |
| `kelin-deepsearch` | 多源横评或广域调研时挂载/点名 | 技术选型、竞品/口碑、行业趋势、论文与全景背调，动态探测多渠道分轨核验并带引用 |
| `kelin-map` | `legacy`/`audit` 必需 | 建立「代码路径 ↔ 业务功能 ↔ 验证方式」的 `feature-map.json` |
| `kelin-legacy` | 改老仓自动触发或点名 | 接手老代码、迁移或大重构时先立基线与特征测试，一次动一缝 |
| `kelin-multirepo` | 跨仓改造时挂载或点名 | 改动跨多个仓库或共享数据库时先定数据所有权，API 优先 |
| `kelin-ci` | `setup` 或点名 | 给业务仓库一键补齐 CI、PR 模板与本地 pre-commit 检查 |

### 2. 做扎实与验证自己：编码、验收、防再犯与性能（7 个）

| 技能 | 触发方式 | 典型使用场合 |
| --- | --- | --- |
| ★ `kelin-verify` | 常驻入口 | 改完代码验证或喊「跑个验收」，先写断言再实跑交指纹回执 |
| `kelin-correctness` | `build` 阶段自动加载 | 写核心逻辑与定位根因，守红-绿-重构、边界矩阵与水测试体检 |
| `kelin-refine` | `refine` 阶段按需加载 | 验收后改动超过 100 行或抽象过重时按必要性删多余代码 |
| `kelin-guard` | `fix` 阶段自动加载或点名 | 修完真实 Bug 或同类错出现两次后，升级为类型/检查/棘轮防再犯 |
| `kelin-safety` | 按需启用或点名 | 需防误删高危命令，或用 `freeze.mjs` 锁定只许改指定目录 |
| `kelin-verify-app` | 点名或 `setup` 选项 | 为当前业务仓生成项目专属的 `verify-*` 本地端到端验收技能 |
| `kelin-benchmark` | 涉性能目标时挂载或点名 | 排查慢查询或报性能数字，至少交替跑 5 轮报中位数并设停止上限 |

### 3. 交出去：自审、赛马、评审、界面与发布（12 个）

| 技能 | 触发方式 | 典型使用场合 |
| --- | --- | --- |
| ★ `kelin-review` | 常驻入口 | 交付前自审或喊「审一下有没有坑」，先扫门禁、支持实跑证伪对抗并找可证明 P0/P1 |
| ★ `kelin-ship` | 常驻入口 | 提交、开 PR、判快/严合并车道与跑交付前安检 |
| `kelin-delegate` | 外部阶段自动调用或点名 | 喊「交给 Codex 审」「双模型会诊」或找回中断的后台 `agy` 任务 |
| `kelin-arena` | 点名 | 复杂算法或高代价架构分叉时，隔离工作树并行赛马、跨模型盲评与手工嫁接亮点 |
| `kelin-audit` | `audit` 剧本自动加载 | 只读体检整仓或整包，按严重度出最多 20 条可证明发现与覆盖声明 |
| `kelin-100x` | 点名 | 第一性原理「许愿式 100 倍优化」只读评审，找端到端极限并给 1–2 天最小验证 |
| `kelin-complexity` | 点名 | 切斯特顿栅栏只读瘦身审计 CI/钩子/常驻规则，输出四分类裁决与可回滚配方 |
| `kelin-ui` | 涉前端改动自动挂载 | 动工前定视觉与布局红线，交付时看真实截图做渲染界面审查 |
| `kelin-unslop` | 调研输出或点名 | 给说明、文档和汇报去掉套话、三段式、假对立与 AI 腔 |
| `kelin-brief` | `ship`/交接自动加载或点名 | 进展复杂需人拍板时，用一段人话讲清「现在等你决定什么」 |
| `kelin-release` | 正式发版时点名 | 过发布闸门（CI 绿、验收回执、CHANGELOG）后再升版本与打 tag |
| `kelin-watch` | `babysit`/红 CI 时点名 | 盯 PR 检查状态，把失败分代码、环境、网络、权限四类只报新错 |

### 4. 接得住：跨会话续跑、讲解、规则治理与复盘（7 个）

| 技能 | 触发方式 | 典型使用场合 |
| --- | --- | --- |
| `kelin-recall` | 续做与接手时自动加载 | 隔几天或换助手续跑前，从分支、提交和任务板重建当前现场 |
| `kelin-teach` | 点名 | 只读渐进叠加式讲透陌生子系统或大型改动，保留历史不确定性且禁上来扔总图 |
| `kelin-branches` | `babysit` 或点名 | 盘点本地与远端分支状态，按建议分类展示，只报清单不擅自删除 |
| `kelin-agents` | `intake` 或点名 | 初始化或精简仓库 `AGENTS.md`，把散文式规则转为可执行检查 |
| `kelin-neat` | 收尾自动加载或点名 | 对齐 README、docs、功能地图和代码口径，防止文档各自漂移 |
| `kelin-reflect` | `reflect` 阶段自动加载 | 任务收尾沉淀跨任务稳定结论，长任务按需维护可核查决策日志 |
| `kelin-principles` | 开工前自检或点名 | 复核十条协作底线与六条工程原则，防止方向跑偏 |

---

## 五、个人阶段分工、五宿主协作与止损红线

- **按阶段自由配模型**：首次使用会预览默认分工（`plan-review` 与 `review` 默认独立 Codex，其余由当前宿主处理），确认后写入本机 `~/.kelin/delegate.json`。后续可随时用自然语言单独修改某一阶段或某一宿主的执行器与思考强度（详见 [kelin-delegate](../skills/kelin-delegate/SKILL.md)）。
- **多宿主协同口径**：Antigravity、WorkBuddy、ZCode 与 Hermes 均支持原生运行时拦截钩子；Codex 通过命令脚本强制校验同一套 `.kelin/` 门禁。Hermes 支持按阶段配置把 `build`/`implement` 派发给 `agy`（涉敏业务仓建议留在本机处理，不向外部模型发送凭据或真实业务数据）。
- **五条硬红线与止损**：
  1. 绝不手改 `.kelin/state.json` 绕过门禁；改码后旧验收与审查回执自动失效，必须重验重签。
  2. 审查常态 2 轮、收敛最多 4 轮；同一前提连修 2 轮无进展或单脚本超过 500 行仍未收住，立即停下交人拍板。
  3. 部署、删数据、强推、发版、发外部消息、花钱与改权限一律先获人明确确认；CI 绿不等于允许部署。
  4. 真实业务表格与任何密钥严禁进仓，也严禁带入外部模型委托提示词。
  5. 后台 `agy` 任务中断后，先在原工作区查询 `delegate.mjs status`，确认旧进程停止后再补做剩余工作。
