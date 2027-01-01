# verify-stack（仓内验证与多设备同步工具）

`dev/verify-stack/` 是 `kelin-stack` 仓内自维护验证器（不随业务宿主安装包分发）：体检环境、按改动路径分类、启动无头 ZCode 会话验证技能调用、执行确定性脚本断言并产出带哈希回执。

## 常用命令

在 `kelin-stack` 仓库根目录执行：

```sh
OUT="$(mktemp -d "${TMPDIR:-/tmp}/verify-stack.XXXXXX")/run"

node dev/verify-stack/scripts/offline-check.mjs
node dev/verify-stack/scripts/verify-stack.mjs run --all --output "$OUT/static"

# 以下为可选的 ZCode 诊断与在线验证
node dev/verify-stack/scripts/verify-stack.mjs doctor --output "$OUT/doctor"
node dev/verify-stack/scripts/verify-stack.mjs run --all --live --output "$OUT/live"
node dev/verify-stack/scripts/verify-stack.mjs smoke --host antigravity
```

- `--output` 必须是尚不存在或空的目录；`run --all` 默认从磁盘验证清单、技能目录和工具等（0 token），不需要 ZCode CLI、登录或安装插件。`zcode:` 是功能标识前缀；`zcodeVersion: null` 表示未运行 CLI，不能作为 live 证据。
- `doctor`、`--probe` 和实际 live 用例仍检查 CLI 与登录；探测失败阻断。`--live` 必须选中可执行的在线用例，须满足会话上限和插件可见性要求。
- 分类映射见 `dev/verify-stack/features/registry.json`（含 `dev/** -> tools`、`tests/** -> nonRuntime`）；配方见 `dev/verify-stack/features/recipes.json`（16 条带 `skill_called` 断言）。
- 发布证据评论与状态需显式 `--confirm`：`node dev/verify-stack/scripts/verify-stack.mjs publish --run <DIR> --repo <owner/repo> --pr <N> --sha <40位SHA> --confirm`。

## 个人开发助手的版本检查与同步

在干净且已通过验收的 `kelin-stack` 仓库根目录运行，默认只读：

```sh
node dev/verify-stack/scripts/installations.mjs
node dev/verify-stack/scripts/installations.mjs --ssh dev-a,dev-b
node dev/verify-stack/scripts/installations.mjs --host antigravity,hermes --apply --sha "$VERIFIED_SHA"
```

- 检查磁盘文件差异与残留退役技能目录（存在残留一律标 `drift`）。
- 只有明确获准后才使用 `--apply --host <hosts> --sha <40位SHA>`；仅同步受管的 Antigravity、Hermes 默认个人插件和 WorkBuddy 本地市场，先备份至 `~/.kelin/backups/` 再安装并复查。
- Codex 与 ZCode 市场安装请通过各自市场更新；跨设备 `--ssh` 仅接受显式 OpenSSH 主机别名且要求本机与远端仓库均干净并处于同一提交。
