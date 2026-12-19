---
name: kelin-safety
description: 运行时安全钩子：在命令和写入执行前拦下 rm -rf /、强推默认分支、越界编辑等灾难操作；普通递归删除先问，开发目录里的清理放行。和 kelin-guard 不同，这个管“现在这一下”，不管“以后不再犯”。用户说“防误删”“安全钩子”“拦一下危险命令”时使用。
disable-model-invocation: true
---

# 运行时安全

**两个解耦的独立开关**：

- **安全与冻结钩子（`KELIN_SAFETY`，默认 `off`）**：通过 `KELIN_SAFETY` 环境变量或 `~/.kelin/safety.mode` 配置（如 `echo strict > ~/.kelin/safety.mode`）。`off`（默认）＝关闭危险命令拦截与 `.kelin/freeze.json` 范围冻结；`relaxed`＝只挡灾难级（根目录递归删除、强推默认分支）；`strict`＝全量（灾难拒绝 + 高危问人 + 范围冻结）。非法值 fail-closed 退回 `strict`。
- **工作流写门禁（`KELIN_WORKFLOW_GATE`，默认 `on`）**：独立于 `KELIN_SAFETY` 运行，在写/编辑/补丁工具执行前校验 `.kelin/plan.md`、`plan-gate.json` 与 `light` 单文件低风险范围约束；非法值 fail-closed 为 `on`，显式设 `KELIN_WORKFLOW_GATE=off` 可放行编码写门禁，但**不会削弱**独立的 `.kelin/freeze.json` 冻结范围（当 `KELIN_SAFETY` 开启时）、只读限制或 `preflight` 预检。Antigravity / WorkBuddy / ZCode / Hermes 四宿主一致生效。

> 命令里的 `$SKILL_DIR` 指本 Skill 所在目录的绝对路径，执行前先替换成实际路径。

`kelin-guard` 管“bug 修完怎么防再犯”，这个 skill 管“命令敲下去之前拦一下”。两者互不替代。

## 装了什么

- `hooks/hooks.json`（ZCode）、`hooks.json`（Antigravity）、`hooks/workbuddy-hooks.json`（WorkBuddy）与 `.hermes-plugin/kelin_hooks.py`（Hermes）：`PreToolUse` / `pre_tool_call`，覆盖命令与文件写入/编辑/补丁；
- `hooks/pre-tool-use.mjs`：读工具输入，调用判定模块；
- `skills/kelin-safety/scripts/check-command.mjs`：命令判定，可单独测；
- `skills/kelin-safety/scripts/freeze-lib.mjs`：编辑范围冻结；
- `skills/kelin-safety/scripts/freeze.mjs`：设置、清除、查看冻结范围。

插件启用时生效；不用时在插件管理里禁用整个插件，不要改 hook 文件。

## 直接拒绝

- `rm -rf /`、`rm -rf /*`、`rm -rf ~`、`rm -rf $HOME`，含 `sudo`、引号和参数换序；
- `find / -delete` 这类在根目录递归删除的写法；
- `git push --force` / `--force-with-lease` 到 `main` / `master`，以及 `+main` refspec；
- `git push --mirror`（可能覆盖远端所有引用）；
- 对根目录 `chmod -R 777 /`；
- 冻结范围外的写入/编辑，以及冻结状态下的 Bash 重定向写文件。

## 先问

- 递归+强制删除开发目录以外的路径；
- `find` 带 `-delete` 或 `-exec rm`，但目标不是根目录；
- `echo ... | xargs rm` 这类动态路径删除；
- 强推非默认分支、`+feature` refspec、`git push --delete`；
- `git reset --hard`、`git clean -fd/-fdx`；
- `docker system prune`、`kubectl delete`、`terraform destroy`。

## 放行

- `rm -rf node_modules`、`.next`、`dist`、`build`、`coverage`、`.cache`、`__pycache__`、`.turbo`、`out`、`tmp`；
- 普通命令、非 Bash 工具、未冻结时的写入。

## 编辑范围冻结

只允许改指定目录时：

```sh
node "$SKILL_DIR"/scripts/freeze.mjs set src/ docs/
node "$SKILL_DIR"/scripts/freeze.mjs status
node "$SKILL_DIR"/scripts/freeze.mjs clear
```

冻结状态写在项目 `.kelin/freeze.json`。写入或编辑目标不在范围内直接拒绝；路径无法解析也拒绝（fail-closed）。符号链接会先解析到真实路径再比较。

## 手工测

```sh
printf '%s\n' '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"rm -rf /"}}' \
  | node hooks/pre-tool-use.mjs
```

输出 `permissionDecision: deny` 和原因。写入冻结测试把 `tool_name` 换成 `Write`，并给 `tool_input.file_path`。

## 边界

- 只看 Bash 命令字符串，不解析 SQL、文件内容、脚本内部；
- JSON 解析失败时放行（fail-open），避免一个坏 hook 把所有命令挡住；硬拒绝规则只匹配明确模式；
- 不替代宿主自己的权限确认；ZCode `ask` 与 Antigravity `force_ask` 仍走宿主确认；
- 冻结覆盖写入/编辑工具及命令重定向写文件，不解析复杂脚本内部写操作。

## 验证

```sh
node --test skills/kelin-verify-stack/tests/safety.test.mjs
```

本 skill 有脚本和单元测试，没有 live recipe。

## 下游衔接

| 下一步 | 去哪 |
| --- | --- |
| 钩子误拦正常操作 | 调 guard 配置后放行一次，不改代码绕过 |
| 拦下灾难操作 | 人决定，不自动重试 |
