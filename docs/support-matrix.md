# 跨宿主支持矩阵

每格一行结论 + 验证方式与日期。宿主 CLI 升级可能改变行为；改宿主相关代码后更新本表，发版前复核。

| 能力 | ZCode | Codex | Antigravity | WorkBuddy | Hermes |
| --- | --- | --- | --- | --- | --- |
| 插件 / skill 发现 | marketplace 插件安装（`.zcode-plugin/`） | 项目 `.agents/skills/` ✓ 实测 | 原生插件（`.antigravity-plugin/plugin.json` + `skills/` + `agents/` + `rules/` + `hooks.json` + `assets/logo.svg`）+ 项目 `.agents/skills/` ✓ 实测（2026-11-20） | 原生本地插件市场（`.codebuddy-plugin/marketplace.json` + `.codebuddy-plugin/plugin.json` + `skills/` + `agents/` + `hooks/hooks.json`）+ 项目 `.workbuddy/skills/` ✓ 实测（2026-12-07） | 原生插件（`.hermes-plugin/plugin.yaml` + `__init__.py` + 4 核心开场技能 + 4 工具 + 2 钩子 + `/kelin`）+ 项目 `.hermes/skills/` ✓ 实测（2026-12-15） |
| 用户级安装目录 | —（走插件市场） | `~/.agents/skills/` ✓ 实测（2026-11-17 codex 会话确认发现 kelin skills） | `~/.gemini/config/plugins/kelin-stack/`（完整原生插件）或 `~/.gemini/config/skills/`（`--subset` 子集）✓ 实测（2026-11-20） | `~/.workbuddy/plugins/marketplaces/kelin-stack-market/plugins/kelin-stack/`（完整原生插件目录，不改写 WorkBuddy 私有配置，首次在客户端添加该本地市场并启用）或 `~/.workbuddy/skills/`（`--subset` 子集）✓ 实测（2026-12-07） | `${HERMES_HOME:-~/.hermes}/plugins/kelin-stack/`（完整原生插件，不改写 `config.yaml`，运行 `hermes plugins enable kelin-stack` 启用）或 `${HERMES_HOME:-~/.hermes}/skills/`（`--subset` 子集）✓ 实测（2026-12-15） |
| 钩子（SessionStart / PreToolUse / pre_verify） | `hooks/hooks.json` ✓ 实测 | 不支持（同步为 Codex 插件包时必须排除 ZCode `hooks/hooks.json`） | 根目录 `hooks.json` ✓ 实测（2026-11-20；`PreToolUse` 用 `ask` 交回默认权限、`force_ask` 强询问、`deny` 硬拦截） | `hooks/workbuddy-hooks.json`（安装时落为 `hooks/hooks.json`）+ `hooks/run-node.sh`（自动定位 WorkBuddy 内置或系统 Node）✓ 实测（2026-12-07；`SessionStart` 输出 `additionalContext`，`PreToolUse` 覆盖 `Bash`/`Write`/`Edit`/`MultiEdit`/`NotebookEdit` 并输出 `permissionDecision`） | 原生 Python 钩子 `pre_tool_call`（复用 `hooks/pre-tool-use.mjs --host hermes`，覆盖 `terminal`/`write_file`/`patch`，映射 `block`/`approve` 且异常 fail-closed）与 `pre_verify`（改码后自动核查 `.kelin/acceptance.json` 工作树指纹并限次提醒）✓ 实测（2026-12-15） |
| 规则 / 激活注入 | SessionStart hook 自动注入 | `~/.codex/AGENTS.md`（本机存在） | 插件内置 `rules/AGENTS.md` 常驻生效 + `SessionStart` 动态注入工作区状态 ✓ 实测（2026-11-20） | `SessionStart` 钩子自动注入入口、工作区状态、本地 `verify-*` 与核心纪律 ✓ 实测（2026-12-07；WorkBuddy 插件加载器不自动读 `rules/`） | 仅向 `<available_skills>` 注册 4 个核心入口（避免 41 个技能污染日常聊天上下文），其余技能经 `kelin_skill` 按需加载；另提供零消耗 `/kelin` 速览命令 ✓ 实测（2026-12-15） |
| SKILL_DIR 占位符解析 | 插件环境按 skill 目录执行 | ✓ 实测（模型正确替换为绝对路径） | ✓ 实测（模型正确替换为绝对路径） | 按插件 `skills/` 路径执行（脚本零外部依赖） | `kelin_skill` 直接返回解析后的绝对 `skill_dir` 路径，4 个原生工具自动定位内置脚本 ✓ 实测（2026-12-15） |
| 项目外 cwd 调脚本 | — | ✓ 实测（脚本内 `import.meta.url` 自定位成立） | ✓ 实测（同左） | ✓ 实测（`CODEBUDDY_PROJECT_DIR` / `CODEBUDDY_WORKSPACE_ROOT` / `cwd` 均识别） | ✓ 实测（工具显式传 `root`，跨目录自动回溯 git 根与定位本机 `node`） |
| 无头调用 | `zcode -p` | `codex exec -C <dir> "<prompt>"` ✓ 实测 | `agy -p='<prompt>'` ✓ 实测（注意 `-p=` 紧贴形式） | 桌面端/CLI 插件运行（无公开独立无头 CLI 协议，不进 `kelin-delegate`） | Hermes 网关/CLI 插件运行（多代理统筹由 `hermes-kelin-lead` 可选配合，不进 `kelin-delegate`） |
| 只读强制 | 子代理只读工具 | `-s read-only` ✓ 实测 | 无头默认拒绝未授权命令权限 ✓ 实测（写文件被自动拦） | 插件子代理（`agents/*.md`）与 `PreToolUse` 安全/冻结钩子 | `pre_tool_call` 安全/冻结钩子（`block`/`approve`）+ `kelin_verify`/`kelin_gate` 确定性只读校验 |
| 会话续接 | 宿主自带会话 | `codex exec resume <id>` / `--last` ✓ 实测 | `--conversation <id>` ✓ 实测（2 轮记忆保持） | 宿主自带会话 | 宿主自带会话 + `.kelin/state.json` 跨会话续做 |
| 结构化输出 | — | `--json`（JSONL 事件流）+ `-o`（最终消息） | `--output-format json`（含 `conversation_id`、`usage`） | — | 4 个原生工具统一返回结构化 JSON |
| 验证命令 | `verify-stack run --all`（含静态与 `--live`）✓ 原生支持 | 无 ZCode 时用 `offline-check.mjs` + `node --test`（`verify-stack run --all` 仍需本机 ZCode CLI） | 无 ZCode 时用 `offline-check.mjs` + `node --test` + `agy plugin validate --strict`（`verify-stack run --all` 仍需本机 ZCode CLI） | `offline-check.mjs` + `node --test` + `verify-stack.mjs smoke --host workbuddy`（`verify-stack run --all` 仍需本机 ZCode CLI） | `offline-check.mjs` + `node --test` + `verify-stack.mjs smoke --host hermes` + `hermes plugins doctor kelin-stack --ci` ✓ 实测（2026-12-15） |
| symlink 安装 | — | 官方文档声明支持（未实测） | 完整插件用干净复制（避开 `.git` 与 ZCode `hooks/hooks.json`）；子集默认 copy | 完整插件用干净复制（避开 `.git`、ZCode `hooks/hooks.json` 与 Antigravity 根 `hooks.json`）；子集/项目级支持 copy 或 symlink | 完整插件用干净复制（排除 `.git`、`tests/` 与他宿主清单，原子目录交换）；子集/项目级支持 copy 或 symlink |

实测环境：2026-11-17（macOS，codex-cli 0.169.0-alpha.11.1、agy 1.5.10，探针项目验证发现/脚本/续接/只读）；2026-11-20（macOS，agy 1.5.10，实测 `.antigravity-plugin/plugin.json`、`agy plugin validate --strict`、`GetAllPlugins` 热发现、以及 `agy -p` 下 `SessionStart` 注入与 `PreToolUse` `deny`/`ask` 行为）；2026-12-07（macOS，WorkBuddy 桌面端内置 CodeBuddy 引擎，核实本地目录市场结构、`hooks/run-node.sh`、`SessionStart`/`PreToolUse` 契约、子代理格式与隔离安装/卸载闭环）；2026-12-14（macOS，codex-cli 0.177.4，实测 `codex exec` 与 `codex exec resume` 显式 `-m gpt-6.3-astra -c model_reasoning_effort="max"` 首轮与跨模型续接覆盖生效）；2026-12-15（macOS，Hermes Agent 原生插件加载器，实测 `hermes plugins doctor --ci`、4 核心开场技能、`kelin_mode`/`kelin_verify`/`kelin_gate`/`kelin_skill` 工具、`pre_tool_call` 与 `pre_verify` 钩子、`/kelin` 速览命令、`ensure-workflow --global hermes` 与隔离 `HERMES_HOME` 原子装卸闭环）。

## delegate 适配器备忘（实测踩坑）

- **agy**：prompt 必须用 `-p='<内容>'` 紧贴形式，`-p "<内容>"` 后跟其他旗标会把下一个旗标吞成 prompt；无 `--cwd` 参数，用子进程 cwd 锁定目录；传入 `--print-timeout`，支持 `--model` 和 `--effort`，时限与失败处理见 [kelin-delegate](../skills/kelin-delegate/SKILL.md)；stderr 出现 `jetski: no output produced` = 工具权限被无头模式自动拒绝（对读类角色是安全失败，如实上报即可）；读类角色用 `--mode plan`（写操作默认拒）。
- **agy 钩子契约**：原生插件只认根目录 `hooks.json`（不读 `hooks/hooks.json`）；`PreToolUse` 返回 `{}` 会被当成拒绝，放行且不绕过宿主权限必须返回 `{"decision":"ask"}`，高危强询问返回 `{"decision":"force_ask","reason":"..."}`，硬拒绝返回 `{"decision":"deny","reason":"..."}`。
- **codex**：`-C` 定 cwd；默认全角色传递 `-m gpt-6.3-astra` 与 `-c model_reasoning_effort="max"`（支持 `--model` / `--reasoning-effort` 临时覆写，置于 `resume` 之前即可覆盖已有会话的模型与思考档位）；JSONL 事件流（`--json`）与最终消息（`-o`）分开捕获；读类角色用 `-s read-only`；session ID 从 JSONL 事件解析。
- **workbuddy**：底层为 CodeBuddy 插件引擎，清单位于 `.codebuddy-plugin/plugin.json`；默认扫描 `hooks/hooks.json`，因此通过 `./install.sh --host workbuddy --scope user` 安装到本地市场目录（`~/.workbuddy/plugins/marketplaces/kelin-stack-market/plugins/kelin-stack`）时，会将 `hooks/workbuddy-hooks.json` 落盘为 `hooks/hooks.json` 并剥离清单里的自定义 `hooks` 路径，同时排除 ZCode `hooks/hooks.json` 与 Antigravity 根 `hooks.json` 防止重复加载；桌面端常缺少 Homebrew PATH，统一经 `hooks/run-node.sh` 解析 WorkBuddy 内置或系统 Node。
- **hermes**：源码收口在 `.hermes-plugin/`，通过 `./install.sh --host hermes --scope user` 干净复制到 `${HERMES_HOME:-~/.hermes}/plugins/kelin-stack/`（排除 `.git`、`skills/*/tests` 与他宿主清单），不修改 `config.yaml`。只向 Hermes `<available_skills>` 注册 4 个核心入口技能防止撑爆日常聊天上下文，全部 41 个技能及参考手册经 `kelin_skill` 按需加载；`pre_tool_call` 复用 `hooks/pre-tool-use.mjs --host hermes` 并对异常 fail-closed，`pre_verify` 仅在已接入 `.kelin/` 的仓库改码且缺少匹配指纹的 `VERIFIED` 回执时提醒 1 次。
- **共用**：SKILL_DIR 是模型替换的占位符（"本 skill 目录"），不是环境变量——skill 文本里必须保留这句解释。


## 跨助手的计划和交付检查

五个入口共用阶段推进、开发委托和交付预检。计划版本变化后需要独立复审，新改动需要新验收。Codex 及仅通过技能链接安装的助手依靠这些命令做检查。原生 Antigravity、ZCode、WorkBuddy 和 Hermes 还会检查支持的文件编辑工具，计划与回执可以继续写入项目的 `.kelin/`，任意终端写入不在文件编辑钩子的覆盖范围。

2026-12-17 回归用例见 `skills/kelin-verify-stack/tests/consistency.test.mjs`，覆盖委托、模拟宿主写入与交付预检。磁盘安装检测和已授权的定向同步见 [kelin-verify-stack](../skills/kelin-verify-stack/SKILL.md)。检查安装文件无法证明某个已打开的会话已重新加载插件。
