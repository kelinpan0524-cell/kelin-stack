<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="Kelin Stack · 计划有人复审，任务可以接续，交付有据可查">
</p>

<p align="center">
  <a href="https://github.com/kelinpan0524-cell/kelin-stack/actions/workflows/ci.yml"><img alt="持续集成" src="https://github.com/kelinpan0524-cell/kelin-stack/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/kelinpan0524-cell/kelin-stack/releases/latest"><img alt="最新正式版" src="https://img.shields.io/github/v/release/kelinpan0524-cell/kelin-stack?color=087e8b&amp;label=release"></a>
  <a href="./LICENSE"><img alt="MIT 协议" src="https://img.shields.io/badge/license-MIT-304765"></a>
</p>

<p align="center">
  <a href="#install">安装</a> · <a href="#first">第一次使用</a> · <a href="#agents">给 AI 的操作步骤</a> · <a href="#recover">找回任务</a> · <a href="#versions">检查版本</a> · <a href="./docs/skills.md">技能索引</a>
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

新会话输入 `/kelin` 查看进度。Hermes 只把四个常用技能放进开场提示，其他技能按需读取。分配给 agy 的开发工作由 Hermes 自己处理。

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
node skills/kelin-verify-stack/scripts/installations.mjs
```

出现 `drift` 时先看哪个文件不同。指定目标、核对提交号并获得授权后，才对受管插件备份、同步和复查。市场插件通过各自的市场更新。磁盘上的新版本可能要到新会话才生效。[查看同步命令和限制](./skills/kelin-verify-stack/SKILL.md)

## 深入了解

[全部技能](./docs/skills.md) · [项目规则](https://github.com/kelinpan0524-cell/kelin-stack/blob/main/AGENTS.md) · [版本记录](https://github.com/kelinpan0524-cell/kelin-stack/blob/main/CHANGELOG.md)

<details>
<summary>按工作阶段查找技能</summary>

| 阶段 | 命令列表 | 各自负责什么 |
| --- | --- | --- |
| **想清楚（11）** | `kelin-mode`、`kelin-goal`、`kelin-product`、`kelin-grill`、`kelin-plan`、`kelin-deepsearch`、`kelin-blast-radius`、`kelin-map`、`kelin-legacy`、`kelin-multirepo`、`kelin-ci` | 自动编排与路由、先写目标契约与 PRD 底线、用设计树逐层拷问需求（`grill`）、跨模块设计草图与门禁、分轨多角度深度调研、改动影响面、路径到功能映射、老仓切片改造与多仓契约、一键接进 CI 与 pre-commit |
| **做扎实（8）** | `kelin-tdd`、`kelin-correctness`、`kelin-verify`、`kelin-loop`、`kelin-refine`、`kelin-guard`、`kelin-safety`、`kelin-test-audit` | 先红后绿 TDD、行为与边界矩阵证明、跑命令出带指纹回执、有上限的自动迭代、按必要性删多余代码、bug 变防再犯检查与棘轮、高危操作拦截、清理假通过和快照水测试 |
| **交出去（10）** | `kelin-review`、`kelin-delegate`、`kelin-audit`、`kelin-ui`、`kelin-unslop`、`kelin-brief`、`kelin-ship`、`kelin-release`、`kelin-watch`、`kelin-decision-log` | 带指纹分级自审、跨 CLI 只读/实现委托、全仓只读体检与覆盖声明、前端设计规范与渲染界面审查、文字去 AI 味、人话状态简报、分支交付预检、发版计划与闸门、CI 失败分类盯梢、关键决策日志 |
| **接得住（6）** | `kelin-recall`、`kelin-branches`、`kelin-agents`、`kelin-neat`、`kelin-reflect`、`kelin-principles` | 从仓库状态重建现场、分支清理看板（只报不删）、`AGENTS.md` 预算体检、全仓文档口径对齐、事后复盘沉淀、十条操作底线与六条工程原则 |
| **验证自己（6）** | `kelin-evals`、`kelin-docs`、`kelin-verify-stack`、`kelin-verify-app`、`kelin-benchmark`、`kelin-health` | skill 触发与结构 eval、生成索引与漂移检查、开真实无头会话验插件、生成项目本地 `verify-*` 验收手册、5 轮性能取证、一键跑完 7 项离线健康检查 |

</details>

<details>
<summary>贡献者的本地检查</summary>

在源码根目录执行。以下检查不需要调用外部模型。

```sh
node --test $(find skills -name '*.test.mjs' | sort | tr '\n' ' ')
node skills/kelin-verify-stack/scripts/offline-check.mjs
node skills/kelin-docs/scripts/gen-docs.mjs --check
node skills/kelin-docs/scripts/doc-coverage.mjs --root . --check
```

完整静态验证还需要可用的 ZCode CLI。只有显式选择 `--live` 才运行外部模型验证，会消耗额度。

```sh
node skills/kelin-verify-stack/scripts/verify-stack.mjs run --all --output /tmp/kelin-check-$$
```

</details>

## 许可

MIT。设计灵感来自 pstack（Cursor，MIT）、open-pstack（Eric Litman，MIT）与 demolab（Google LLC，Apache-2.0），详见 [NOTICE](NOTICE)。仓内文本、脚本与验证器均为独立中文工程实现，未逐字复制上游源码。
