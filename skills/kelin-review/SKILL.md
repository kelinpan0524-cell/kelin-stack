---
name: kelin-review
description: 交付前自审：按 P0-P3 分级找可证明问题，扫描门禁完整性并绑定工作树指纹，无问题直出 CLEAN。“审一下”“有没有坑”时用。
---

# 自审

> `$SKILL_DIR` 为本 Skill 目录绝对路径，执行前替换。

计划审走 `kelin-plan`（`plan-review`），交付审走 `review`，各留回执。开头写**意图**，只核是否达成（不豁免门禁与安全）。**只报可证明问题**：每条含 `文件:行号` + 触发 + 后果 + 改法，猜测不报。

## 门禁完整性（先扫再审）

```sh
node "$SKILL_DIR"/scripts/gate-scan.mjs --base origin/main
```

三层不跳级：① 列测试/CI/快照/配置 hunk（只计数）→ ② 细读带标签 hunk（删/关测试、快照独改、占位符、环境嗅探、抑制注解、绕过开关、放宽阈值、吞异常）→ ③ 判：掩盖失败，还是 diff 内有依据？门禁发现**只问人不自动修**，写清标签、位置、前后值与判定问题，无依据放宽 P1 起。

## 跨模型对抗（`--adversarial`）

按 `review` 分工执行；需跨模型时用不同模型系列独立只读 CLI（`delegate.mjs run --stage review --runner codex` / `--runner antigravity` 或 `claude -p --permission-mode plan`；同模型子代理不可替代，已符合不重复审）。只认实跑证据，丢弃风格与假设；阻塞项交 [verifier.md](../kelin-mode/roles/verifier.md) 复验、主裁回读取证，只报不修。

## 失败显性化与裁决格式

- 缺失/空输出/超时（`--timeout`）/异常退出 = **显性失败**（点名谁与原因），禁当“无发现”。
- 必需审查者全返回合法裁决且主裁裁决后，才可签 `CURRENT`/放行合并；有未消解失败时 P0/P1=0 也禁签。
- `review-check --write` 与 `kelin-mode advance` 共用 `evaluateReviewReport`：推荐 YAML frontmatter `verdict: clean | findings | failed` 与成对 `open_p0` / `open_p1` 裸非负整数计数（可选 `reviewers:`，任一非 `ok`/`pass`/`clean`/`findings` 拒签）；兼容末行 `CLEAN`/`FINDINGS`，非代码块行首拦“审查失败 / Review Failure”。

## Lead Judgment 与委托契约

外来发现（见 [reviewer.md](../kelin-mode/roles/reviewer.md)）：去重 → 回读取证并怀疑式分诊（[references/noise-triage.md](references/noise-triage.md)）→ 明判 **修复 / 驳回（附证据）/ 交人拍板**，剔除误报、过度引申与风格噪音，禁原样转发。

- **委托契约**：提示词写死每条以 `文件路径:行号` 开头 + 触发/后果/建议；缺位置标“待确认”不计确认数，主裁回读核实才采纳。
- **三条底线**：① **可达≠有后果**（真实链路触发且改真实结果才算 P0/P1，篡改状态/上游永不产出输入/偏好归 P2/P3 或驳回）；② **发现≠判决**（主裁按使用面与意图拍板，未证推测标“待确认”）；③ **拆前提止损**（同前提连修 2 轮不过同门禁即换结构，禁叠第 3 层补丁）。

## 指纹、档位、分级与 2–4 轮止损

```sh
node "$SKILL_DIR"/scripts/review-check.mjs --write   # 写回执
node "$SKILL_DIR"/scripts/review-check.mjs           # 复核（仅 CURRENT 有效，STALE/UNVERIFIED/MISSING 作废）
```

- **风险×体量**（取更严，首轮全 diff、后续增量；高风险依 `AGENTS.md`，无则核心/并发/迁移/不可逆删/鉴权支付/对外接口/发布走深审，各档必跑 `gate-scan`）：`<50 行且 ≤2 文件` 轻量（每维 ≤1、总 ≤3）；`≥50 行或 ≥3 文件` 深审（每维 ≤4）；`>200 行或 ≥5 文件` 深审+对抗（每维 ≤4）。上限为最多（0 条更好，无问题直出 `CLEAN`）；真实 P0/P1 不受限。
- **P0–P3**：P0 丢数据/泄密/挂线上；P1 主流程错；P2 局部坑；P3 可读性/重复。P0/P1 须有可达触发、后果与证据；**仅剩 P2/P3 记录即放行**，`FINDINGS` 不拦交付。四维快检：正确性（边界/并发/吞异常/时区精度）、测试（测行为、失败可定位）、安全（无密钥/真实数据、防注入、最小权限）、范围（无无关改动/绕错兼容层）。
- **2–4 轮止损**：2 轮起只核未闭环阻塞项、修复 diff 与回归；常态 2 轮，二审收敛可定点复验至多 4 轮（换会话沿用）；不收敛、同根因连修 2 次无进展、修 A 坏 B、需扩围/改方案/放宽门禁或满 4 轮仍阻塞 → 停下交人拍板。

## 输出与下游

```markdown
---
verdict: findings
open_p0: 0
open_p1: 1
---
## 审查结论
P0: 0 / P1: 1 / P2: 2 / P3: 1 —— 修完 P1 再交付
## P1
1. `src/quote.ts:88` 数量 0 除 0。触发：清空提交。建议：<=0 拒绝。
## 已检查且没问题
- 权限：复用鉴权中间件（`src/auth.ts:12`）
```

在 frontmatter 中成对声明 `open_p0: 0` 与 `open_p1: 0` 后，复盘正文可自由提及上轮已修 P0/P1 而免加 `[已关闭]` 前缀误报（但正文出现 `P1: 1` 类非零计数或未清零的 `## P0`/`## P1` 章节仍会阻断）。

| 下一步 | 去哪 |
| --- | --- |
| P0/P1 清零 | `kelin-refine` → `kelin-ship` |
| 仍有 P0/P1 | 回 build 修，复审只核阻塞项与回归 |
| 需独立视角 | [reviewer.md](../kelin-mode/roles/reviewer.md) 只读审查并回读剔除 |
