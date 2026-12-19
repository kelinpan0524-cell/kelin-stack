---
name: kelin-health
description: 质量面板（仅限 kelin-stack 仓自检）：一次跑完单元测试、结构检查、skill eval、文档漂移、AGENTS 预算和 guards，按检查项报通过/失败，只报不改。用户说“仓库健康吗”“整体检查一下”“质量面板”时使用。
disable-model-invocation: true
---

# 质量面板

> 命令里的 `$SKILL_DIR` 指本 Skill 所在目录的绝对路径，执行前先替换成实际路径。

只回答一个问题：**`kelin-stack` 仓库现在能不能安全地继续改？** 不修、不部署、不展开。

> **适用范围（重要）**：本 skill **仅限 `kelin-stack` 仓自身自检**，已从普通业务仓默认 `verify` 路由移除。在无匹配检查项的普通业务仓执行会 **fail-closed（`ok: false`、`failed: ["no-checks-found"]`、退出码 1）**，绝不假绿。普通业务仓验收请使用 `kelin-verify` / `kelin-verify-app`。

## 跑

```sh
node "$SKILL_DIR"/scripts/health.mjs --root .
```

输出 JSON：每个检查项的 id、命令、退出码、耗时、摘要；`ok` 和 `failed` 给结论。任一失败退出 1。

检查项按仓库里存在的文件自动裁剪（若匹配到 0 项则直接 fail-closed 退出 1）：

- 单元测试（自动扫描全部 `skills/*/tests/*.test.mjs`）；
- `offline-check`；
- `skill-eval`；
- `neat-check`；
- `gen-docs --check`；
- `agents-check`；
- `guard-check`。

## 怎么读

- 先看 `failed`，不看总数；
- 失败项点进对应 skill：结构问题找 `kelin-evals`，文档漂移找 `kelin-docs`，AGENTS 超长找 `kelin-agents`，防再犯记录找 `kelin-guard`；
- 只报不改；要修另开任务，别在面板里顺手改。

## 边界

- 不跑 live skill 验证（花 token）；
- 不跑部署、不碰服务器；
- 检查项多时可能超过一分钟；它是一次性面板，不做常驻进程。

## 验证

```sh
node --test skills/kelin-verify-stack/tests/health.test.mjs
```

本 skill 有脚本和单元测试，没有 live recipe。

## 下游衔接

| 下一步 | 去哪 |
| --- | --- |
| 面板全绿 | 可交付 |
| 有红项 | 按项修：测试/结构/文档/agents/guards 对应 skill |
