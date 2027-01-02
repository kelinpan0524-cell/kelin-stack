<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="Kelin Stack · 计划有人复审，任务可以接续，交付有据可查">
</p>

<p align="center">
  <a href="https://github.com/kelinpan0524-cell/kelin-stack/actions/workflows/ci.yml"><img alt="持续集成" src="https://github.com/kelinpan0524-cell/kelin-stack/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/kelinpan0524-cell/kelin-stack/releases/latest"><img alt="最新正式版" src="https://img.shields.io/github/v/release/kelinpan0524-cell/kelin-stack?color=087e8b&amp;label=release"></a>
  <a href="./LICENSE"><img alt="MIT 协议" src="https://img.shields.io/badge/license-MIT-304765"></a>
</p>

<p align="center">
  <a href="#architecture">架构一览</a> · <a href="#install">安装</a> · <a href="#first">第一次使用</a> · <a href="#scenarios">场景与技能速查</a> · <a href="#agents">给 AI 的操作步骤</a> · <a href="#recover">找回任务</a> · <a href="#versions">检查版本</a> · <a href="https://github.com/kelinpan0524-cell/kelin-stack/blob/main/docs/usage-guide.md">使用指南</a> · <a href="./docs/skills.md">技能索引</a>
</p>

# Kelin Stack

给 **Codex、Antigravity、Hermes、ZCode、WorkBuddy** 用的开发流程插件。你可以让一个助手写计划，另一个独立复审，再把开发交给合适的模型。每个项目的进度和验收记录都留在项目里，换助手时能接着做。

> **试试这样说**<br>
> “修复导出时最后一行丢失的问题。先用一份虚构数据复现，让另一位助手检查计划。修好后告诉我哪条测试从失败变成了通过。”

| 你关心的问题 | 助手怎么处理 |
| --- | --- |
| 计划改过，之前的审查还算数吗？ | 按内容核对版本。改过就重审，只有小问题就记下并继续。 |
| 等了很久，能重新开对话吗？ | agy 后台任务先返回编号。新会话用编号查询，确认旧任务停止后再续做。 |
| 测试通过后代码又变了呢？ | 交付时核对代码、测试清单和结果。变更后重新验收。 |

<a id="architecture"></a>
## 架构与工作流一览

所有支持的助手默认只常驻 **4 个核心入口**（`kelin-mode`、`kelin-verify`、`kelin-review`、`kelin-ship`），其余 **32 个专职技能**静音按需加载，不挤占开场上下文；门禁状态与指纹回执落盘在项目 `.kelin/`，个人阶段分工存在本机 `~/.kelin/delegate.json`。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/arch-overview-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="./assets/readme/arch-overview-light.svg">
    <img src="./assets/readme/arch-overview-light.svg" width="100%" alt="Kelin Stack 五层运行架构">
  </picture>
</p>

<details>
<summary><strong>展开查看：每次对话怎么自动分流（9 条剧本与护栏）</strong></summary>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/dialog-routing-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="./assets/readme/dialog-routing-light.svg">
    <img src="./assets/readme/dialog-routing-light.svg" width="100%" alt="每次对话自动分流图">
  </picture>
</p>

</details>

<details>
<summary><strong>展开查看：完整工程轨道（feature / fix / legacy）10 阶段门禁闭环</strong></summary>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/readme/ten-stage-loop-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="./assets/readme/ten-stage-loop-light.svg">
    <img src="./assets/readme/ten-stage-loop-light.svg" width="100%" alt="完整工程轨道 10 阶段与门禁回退闭环">
  </picture>
</p>

</details>

> 想看完整图文讲解与 36 技能分场合清单，打开 [完整使用与场景指南](https://github.com/kelinpan0524-cell/kelin-stack/blob/main/docs/usage-guide.md)；克隆到本地后也可直接双击打开 [Archify 交互说明页（docs/index.html）](https://github.com/kelinpan0524-cell/kelin-stack/blob/main/docs/index.html) 体验可缩放原生图与源码悬停预览。

<a id="install"></a>
## 安装到你使用的助手

建议使用 **Node.js 22 或更新版本、Git、Python 3 和 Bash**。先装好要用的助手。只在需要委托时安装并登录对应的外部工具。

使用 ZCode 市场可直接展开下方的 ZCode 步骤。其他方式先在终端获取源码。已有仓库可直接进入它的目录。

```sh
git clone https://github.com/kelinpan0524-cell/kelin-stack.git
cd kelin-stack
```

<details>
<summary><strong>Codex</strong>　安装到个人技能目录</summary>

```sh
./install.sh --host codex --scope user
```

新开对话，输入“用 kelin-mode 检查当前项目”。只想在单个仓库使用时，改用项目范围安装，先把路径替换为项目根目录。

```sh
./install.sh --host codex --scope project --path /path/to/project
```

</details>

<details>
<summary><strong>Antigravity</strong>　原生插件</summary>

```sh
./install.sh --host antigravity --scope user
agy plugin validate "$HOME/.gemini/config/plugins/kelin-stack" --strict
```

校验通过后，在目标项目开启新会话。需要后台派工时，所用 agy 须支持 `--output-format stream-json`。

</details>

<details>
<summary><strong>Hermes</strong>　原生插件与 /kelin 状态命令</summary>

在要使用的个人配置下运行。设置了 `HERMES_HOME` 时，先确认它指向正确的目录。

```sh
./install.sh --host hermes --scope user
hermes plugins enable kelin-stack
hermes plugins doctor "${HERMES_HOME:-$HOME/.hermes}/plugins/kelin-stack" --ci
```

新会话输入 `/kelin` 查看进度。Hermes 只把四个常用技能放进开场提示，其他技能按需读取。支持按阶段配置把实现任务派给 agy（涉敏业务仓建议留在本机处理）。

</details>

<details>
<summary><strong>ZCode</strong>　插件市场</summary>

```sh
zcode plugins marketplace add kelinpan0524-cell/kelin-stack
zcode plugins install kelin-stack@kelin-stack-market
```

重启 ZCode，输入 `/kelin-mode`。已有市场安装请使用 `zcode plugins update kelin-stack`。

</details>

<details>
<summary><strong>WorkBuddy</strong>　本地插件市场</summary>

```sh
./install.sh --host workbuddy --scope user
```

在 WorkBuddy 插件市场添加本地目录 `~/.workbuddy/plugins/marketplaces/kelin-stack-market`，启用 Kelin Stack 并重开应用。单独安装的技能可以被调用，原生钩子需要启用插件。

</details>

<details>
<summary><strong>T3 Code（可选联动）</strong>　多机工作流模板与隔离 Antigravity 插件</summary>

不需要 T3 Code 时可完全跳过；已安装 T3 Code 时可按需接入，将通用工作流模板装到 `~/.t3/workflows/` 并把 `kelin-stack` 同步进 T3 独立 Antigravity Profile（不改写 `settings.json`，随时可 `--uninstall` 干净移除）：

```sh
./install.sh --host t3code --scope user
```

`kelin-delegate` 在可写实现阶段支持可选 `--backend t3` 与 `--machine`（读取本机 `~/.kelin/delegate.json` 的阶段分工与主机映射）；只读审查与会诊阶段继续走原有 CLI 只读沙箱。

</details>

<details>
<summary>只装部分技能、预览变更或卸载</summary>

以 Codex 为例，`--dry-run` 只预览，去掉它才会安装。安装器会补齐依赖。

```sh
./install.sh --host codex --scope user --subset kelin-mode --dry-run
```

**卸载前**先确认助手和安装范围。下方只预览卸载。确认后去掉 `--dry-run`。市场安装请通过相应市场管理。

```sh
./install.sh --host codex --scope user --uninstall --dry-run
```

</details>

<a id="first"></a>
## 第一次使用

在**要开发的项目**里打开助手，依次说下面两句话。

1. **“用 kelin-mode 看看这个仓库缺什么，先只预览。”** 它会检查项目规则、测试入口和当前任务。有未完成的任务时先确认是否接续。
2. **“做这次修复。计划复审用独立 Codex，开发用当前助手，交付前再检查一次。”** 首次使用时可以一次确认分工，之后随时单独修改。

每个人可以分别设置写计划、复审、开发、验收等环节。比如“只把 WorkBuddy 的交付审查改成 Codex，思考强度调高”。个人偏好保存在 `~/.kelin/delegate.json`，项目进度放在 `.kelin/`。[查看分工选项](./skills/kelin-delegate/SKILL.md) · [查看助手支持范围](./docs/support-matrix.md)

<a id="scenarios"></a>
## 每次对话用什么剧本和技能

平时直接说你想做的事，不用记命令名；`kelin-mode` 会自动把任务送进对应的 9 条剧本，并按阶段加载需要的技能。

| 你遇到什么场景 | 直接怎么说 | 自动进入 |
| --- | --- | --- |
| 首次接入新仓库 | “kelin mode setup，先预览” | `setup`（确认后 `--apply`） |
| 只看原理或排错 | “只读查一下报错链路，别改代码” | `investigate`（严禁改码建分支） |
| 整仓质量与安全体检 | “全仓审查，只读” | `audit`（功能地图 + 分级报告） |
| 改错字/样式单文件小修 | “改一行按钮文案，单文件小修” | `light`（4 阶段，扩围自动升档） |
| 开发新功能或修 Bug | “给导出加权限校验 / 修复导出缺行” | `feature` / `fix`（10 阶段全门禁） |
| 老仓改造或大重构 | “重构老订单模块，别弄坏旧功能” | `legacy`（先建基线与地图，按切片改） |
| 试接口/续做/盯 PR | “先写个 10 行最小探针 / 接着上次继续 / 盯着这个 PR” | `prototype` / `resume` / `babysit` |

**90% 的时候不用点名技能**；只有下面几类专门需求值得直接叫出对应名字：

| 痛点场合 | 主动点名 | 帮你做什么 |
| --- | --- | --- |
| 需求模糊怕做偏 / 外行话说不清 | `kelin-grill` / `kelin-reframe` | 逐层问透设计树，或用专业术语重构问题并拔深视角 |
| 许愿式 100 倍优化评审 | `kelin-100x` | 第一性原理只读找端到端极限，出依据、收益与 1–2 天最小验证 |
| 复杂算法或高代价架构分叉 | `kelin-arena` | 隔离工作树并行赛马、跨模型盲评与手工嫁接亮点 |
| 技术选型、行业口碑或跨渠道调研 | `kelin-deepsearch` | 动态探测可用渠道，分轨核验一手事实与社区口碑并带引用 |
| 疑难排错想双模型会诊 | `kelin-delegate` | 派发跨 CLI 只读会诊或查询后台 `agy` 任务 |
| 读懂陌生模块或大型改动 | `kelin-teach` | 只读渐进叠加式讲解机制、历史取舍与递进图示 |
| CI、钩子或规则越来越重 | `kelin-complexity` | 切斯特顿栅栏只读瘦身审计，给四分类裁决与回滚配方 |
| 报性能数字或压测调优 | `kelin-benchmark` | 至少交替跑 5 轮报中位数，带迭代上限 |
| 业务仓频繁跑端到端验证 | `kelin-verify-app` | 生成当前仓库专属的 `verify-*` 验证技能 |
| 本地分支乱或隔天接手 | `kelin-branches` / `kelin-recall` | 分支清理看板（只报不删）与现场重建 |

<a id="agents"></a>
## 给 AI 的操作步骤

先读目标仓库的 `AGENTS.md`。以下命令从 **kelin-stack 源码根目录**运行。已安装插件时，`SKILLS` 指向插件的 `skills` 目录。`PROJECT` 始终指向要修改的项目。先替换项目路径和宿主名。

```sh
SKILLS="$PWD/skills"
PROJECT="/path/to/project"
HOST="codex"
MODE="$SKILLS/kelin-mode/scripts/mode.mjs"
DELEGATE="$SKILLS/kelin-delegate/scripts/delegate.mjs"

node "$MODE" route --host "$HOST" --root "$PROJECT" --task "修复导出缺行"
node "$SKILLS/kelin-delegate/scripts/stages.mjs" show --host "$HOST"
```

| 先读 | 应做的事 | 何时停下 |
| --- | --- | --- |
| [路由](./skills/kelin-mode/SKILL.md) | 已有任务用 `status` 续接，新任务按实际需要运行 `init`。读取 `assignment`、`planReview` 和 `activeSkills`。 | 配置报错或需要用户决定。 |
| [计划](./skills/kelin-plan/SKILL.md) | 每份计划由另一位只读助手检查目标和实现。核对 `plan-gate.json` 与计划原文，再用 `advance` 推进。 | 自审、计划过期、复审失败、待决策或有证据的严重问题。只有 P2/P3 直接放行。 |
| [派工](./skills/kelin-delegate/SKILL.md) | 按当前阶段派工。返回 `USE_HOST` 由当前助手接手，复审仍需独立助手。 | `PLAN_BLOCKED` 先补复审，`BUSY` 查原任务。 |
| [验收](./skills/kelin-verify/SKILL.md) | 在目标项目运行约定的检查，核对 `acceptance.json` 为 `VERIFIED` 且匹配当前工作区。 | 测试缺失、跳过、超时、失败或结果过期。 |
| [交付](./skills/kelin-ship/SKILL.md) | 依流程做[独立审查](./skills/kelin-review/SKILL.md)和交付预检。报告已验证内容、跳过项和遗留风险。 | 没有明确授权时不发布、不部署。 |

推进前看 `status` 返回的缺项。不要替自己签字、改状态文件跳过检查，或把外部服务的任务编号当作完成证明。不同宿主支持的编辑钩子不同，直接在终端修改文件也需要走相同的验收流程。

<a id="recover"></a>
## 等待中断后找回 agy 任务

换对话后重新设置上面的路径变量。在**原来那台电脑、同一个账号、同一个工作区**里查询。

```sh
node "$DELEGATE" status --workspace "$PROJECT"
```

将下方的编号替换为查询结果里的 `job`。只有 `SUCCESS` 表示拿到了有效回复，仍需核对实际改动并运行测试。

```sh
JOB="替换为任务编号"
node "$DELEGATE" result --workspace "$PROJECT" --job "$JOB"
```

- **STARTED / RUNNING**　仍在执行，稍后再查。**UNTRACKED** 表示原进程可能还活着，暂时不要再次启动。
- **超时或中断**　先检查已写入的文件、测试结果和进程。确认旧任务已停止后，再按[续做说明](./skills/kelin-delegate/SKILL.md)只补剩余工作。
- **隐私**　后台结果存在该账号的 `~/.kelin/jobs/`。外部模型会接收委托内容，禁止传入凭据和真实业务数据。

<a id="versions"></a>
## 检查多台设备上的版本

在干净的 kelin-stack 源码仓库运行。默认只读，对比已安装的说明、脚本和插件文件。跨设备检查需要各台设备有相同的源码提交。

```sh
node dev/verify-stack/scripts/installations.mjs
```

出现 `drift` 时先看哪个文件不同。指定目标、核对提交号并获得授权后，才对受管插件备份、同步和复查。市场插件通过各自的市场更新。磁盘上的新版本可能要到新会话才生效。[查看同步命令和限制](./dev/verify-stack/README.md)

## 深入了解

[使用与场景指南](https://github.com/kelinpan0524-cell/kelin-stack/blob/main/docs/usage-guide.md) · [Archify 交互说明页](https://github.com/kelinpan0524-cell/kelin-stack/blob/main/docs/index.html) · [全部技能](./docs/skills.md) · [项目规则](https://github.com/kelinpan0524-cell/kelin-stack/blob/main/AGENTS.md) · [版本记录](https://github.com/kelinpan0524-cell/kelin-stack/blob/main/CHANGELOG.md)

<details>
<summary>按工作阶段查找技能</summary>

| 阶段 | 命令列表 | 各自负责什么 |
| --- | --- | --- |
| **想清楚（10）** | `kelin-mode`、`kelin-product`、`kelin-grill`、`kelin-reframe`、`kelin-plan`、`kelin-deepsearch`、`kelin-map`、`kelin-legacy`、`kelin-multirepo`、`kelin-ci` | 自动编排与九条剧本路由、PRD 底线、设计树逐层拷问（`grill`）、术语重构与专家拔深（`reframe`）、含事前验尸的计划门禁、多渠道分轨深度调研、功能映射、老仓切片与多仓契约、一键接 CI |
| **做扎实（5）** | `kelin-correctness`、`kelin-verify`、`kelin-refine`、`kelin-guard`、`kelin-safety` | 红-绿-重构 TDD 与行为边界矩阵+水测试体检、实跑验收出带指纹回执、按必要性删多余代码、bug 变防再犯检查与棘轮、高危操作拦截与编辑冻结 |
| **交出去（12）** | `kelin-review`、`kelin-delegate`、`kelin-arena`、`kelin-audit`、`kelin-100x`、`kelin-complexity`、`kelin-ui`、`kelin-unslop`、`kelin-brief`、`kelin-ship`、`kelin-release`、`kelin-watch` | 含实跑证伪对抗的带指纹自审、跨 CLI 委托、隔离赛马嫁接（`arena`）、全仓只读体检、第一性原理 100x 优化评审、切斯特顿栅栏护栏瘦身审计、界面设计与渲染审查、去 AI 味、状态简报、分支交付预检、发版闸门、CI 盯梢 |
| **接得住（7）** | `kelin-recall`、`kelin-teach`、`kelin-branches`、`kelin-agents`、`kelin-neat`、`kelin-reflect`、`kelin-principles` | 从仓库状态重建现场、渐进叠加式只读代码讲解（`teach`）、分支清理看板（只报不删）、`AGENTS.md` 预算体检、全仓文档口径对齐、事后复盘与长任务决策日志、十条操作底线与六条工程原则 |
| **验证自己（2）** | `kelin-verify-app`、`kelin-benchmark` | 生成项目本地 `verify-*` 验收手册、5 轮性能取证与有上限迭代停止谓词（本仓自测与文档守门脚本位于 `dev/` 与 `tests/`） |

</details>

<details>
<summary>贡献者的本地检查</summary>

在源码根目录执行。以下检查不需要调用外部模型。

```sh
node --test $(find tests skills -name '*.test.mjs' | sort | tr '\n' ' ')
node dev/health.mjs --root .
node dev/verify-stack/scripts/offline-check.mjs
node dev/docs/gen-docs.mjs --check
node dev/docs/doc-coverage.mjs --root . --check
```

完整静态验证还需要可用的 ZCode CLI。只有显式选择 `--live` 才运行外部模型验证，会消耗额度。

```sh
node dev/verify-stack/scripts/verify-stack.mjs run --all --output /tmp/kelin-check-$$
```

</details>

## 许可

MIT。设计灵感来自 pstack（Cursor，MIT）、open-pstack（Eric Litman，MIT）、gstack（Garry Tan，MIT）与 demolab（Google LLC，Apache-2.0），详见 [NOTICE](NOTICE)。仓内文本、脚本与验证器均为独立中文工程实现，未逐字复制上游源码。
