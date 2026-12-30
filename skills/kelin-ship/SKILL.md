---
name: kelin-ship
description: 按纪律交付：一任务一分支、提交前安检、PR 易审化与快/严合并车道，部署须明确授权。“提交”“开 PR”“合并”“收尾”时用。
---

# 交付

> `$SKILL_DIR` 为本 Skill 目录绝对路径，执行前替换。

流程中先推进到 ship（单文件低风险 `light` 在 `verify → done` 自动跑 `preflight.mjs --strict-gates --no-review`；已有 `.kelin/plan.md` 或扩围/高危须核对）；未结束后台写任务先查 `kelin-delegate`。

## 五条硬规则

1. **一任务一分支**（如 `feat/quote-export`）。
2. **提交带宿主前缀**（`[Antigravity]`/`[Codex]`/`[ZCode]`），首行说结果、正文说原因与风险。
3. **以远端 main 为准**：合并前同步最新 main。
4. **部署要人点头**：无明确“部署/上线”只做 push + PR；CI 绿 ≠ 可部署。
5. **真实数据与密钥不进仓**：提交前扫暂存区。

## 交付步骤

1. **自审回执**：严车道须 `kelin-review`（`.kelin/review-gate.json`，兼容旧 `.kelin/review.md`）P0/P1=0，写回执并提交前复核（只认 `CURRENT`，`STALE`/`BLOCKED`/`UNVERIFIED`/`MISSING` 无效；快车道免等跨模型阻断，已有 `.kelin/review.json` 仍强制 `CURRENT`）：
   ```sh
   node "$SKILL_DIR"/../kelin-review/scripts/review-check.mjs --write --render
   ```
2. **验收与预检**：`kelin-verify` 命令与结果写进 PR；核 `git status --short`/`git diff --stat`，`git add <明确路径>`（禁 `-A`），暂存后跑预检（拦 main/master、表格数据、密钥、非 `CURRENT`；支持 `--require-review`/`--no-review`）：
   ```sh
   node "$SKILL_DIR"/scripts/preflight.mjs
   ```
3. **PR 易审化（不改行为）**：按依赖分层提交（契约→核心→接线→界面→测试文档），机械改动单拆；仅人同意改历史，重写前后核对 `ORIGINAL_TREE=$(git rev-parse HEAD^{tree})` 一致再推；开头 TL;DR + **审查阅读顺序**（核心 1–3 文件/略读项/风险），正文五段：做了什么（含阅读顺序）/ 验证 / 风险与回滚 / 防再犯（修 bug 必填，`kelin-guard`）/ 没做的事。
4. **CI 与收尾**：红了看首个失败 job 找根因，禁改测试或 `--force`；确认远端 main 后删本地分支交 `kelin-reflect`。

## 自动合并门（快 / 严车道）

```sh
node "$SKILL_DIR"/scripts/merge-lane.mjs --root . --base origin/main
node "$SKILL_DIR"/scripts/merge-lane.mjs --root . --base origin/main --pr <N>
```

- **快车道（`fast`）**：1–2 文件、<50 行、无二进制、未碰高危、`gate-scan` 0 未解释放宽 → 过基础 5 门（跨模型审查可合后并行）。
- **严车道（`strict`）**：超限/二进制/`gate-scan` 有发现/高危（`.github/**`/CI/门禁/`REVIEW.md`/`install.sh`/鉴权/支付/SQL迁移/生产部署与锁文件/密钥数据表）→ 6 门全过。
- **六门**：① CI 全绿且用例不减；②（严车道）`kelin-review` `CURRENT` + P0/P1=0 + 必需审查者全成功且主裁裁决（未消解失败禁合）；③ 写明回滚；④ 非依赖机器人；⑤ `gate-scan` 无未解释放宽；⑥ 无未授权自动部署/密钥/真实数据。
- **硬契约**：`--pr <N>` 机检工作区干净、非 draft、HEAD == 远端 head SHA 及全绿，**`ci.status === 'pass'` 以外禁合**；同步目标分支核同 head SHA 后用 `gh pr merge --squash --match-head-commit <SHA>`（按仓策略选 `--merge`/`--rebase`/`--squash`）锁提交，缺项交人拍板。
- **优先红线**：**Dependabot 大版本 PR 交人拍板或关闭**；**“合并即部署”（deploy job/cron）无授权禁自动合并**。

## 部署与下游

- **部署（仅明确授权）**：确认影响与回滚 → 可回滚下执行 → 立刻健康检查 → 异常先回滚；禁改 main、PR 写 “update”、盲重跑 CI、夹无关改动。

| 下一步 | 去哪 |
| --- | --- |
| CI 失败 | `kelin-watch` |
| 合并完成 | `kelin-reflect`；文档先 `kelin-neat` |
| 部署/发版 | 等明确授权，`kelin-release` |
