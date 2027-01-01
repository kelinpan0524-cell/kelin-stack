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

三层不跳级：① 列测试/CI/快照/配置 hunk → ② 细读带标签 hunk（删/关测试、快照独改、占位符、环境嗅探、抑制注解、绕过开关、放宽阈值、吞异常）→ ③ 判：掩盖失败，还是 diff 内有依据？门禁发现**只问人不自动修**，写清标签、位置、前后值与问题，无依据放宽 P1 起。

## 跨模型对抗（`--adversarial`）

按 `review` 分工执行；需跨模型时用不同模型系列只读 CLI（`delegate.mjs run --stage review --runner codex` / `--runner antigravity` 或 `claude -p --permission-mode plan`；同模型子代理不可替代）。Codex 结构化输出可传 `--output-schema "$SKILL_DIR/schemas/review-gate.schema.json"`。只认实跑证据，阻塞项交 [verifier.md](../kelin-mode/roles/verifier.md) 复验、主裁回读取证，只报不修。

### 实跑证伪对抗模式

针对高风险改动或关键设计，可用实跑证伪代替泛泛挑刺：

1. **先钉意图**：开头一句话复述改动/设计要达成的真实意图，意图不清先问人再开跑。
2. **隔离工作树实跑击穿**：在包含当前未提交改动的隔离工作树中，让对抗审查者只靠**实跑证据**尝试击穿改动或设计（失败单测、复现脚本、命令输出或设计探针；复现脚本留在各自工作树、不污染主树）；每条发现必须附「**精确可复跑命令 + 实跑失败输出 + 违背的意图要求**」。未实跑的风格、命名、未来假设一律排除；若确实击不穿，直接回报“无实跑发现”属合法结果。
3. **主裁逐条重跑与显式丢弃汇报**：主裁逐条重跑验证，只保留确实复现失败且真正破坏意图的发现，每条保留项注明发现者；同根因的已实跑漏洞合并保留并并列注明发现者（不同对抗者独立实跑证出的不同漏洞全部保留）；汇报时必须显式列出各对抗者的 **`Dropped` 数量与丢弃原因**（仅统计未实跑、无命令证据、无法复现或未违背意图而被淘汰的项，不含同根因合并），绝不静默吞掉或盲信转发。

## 双层纯 JSON 门禁与失败显性化

- **机器门禁（`.kelin/review-gate.json`）**：遵循 [schemas/review-gate.schema.json](schemas/review-gate.schema.json)，由 `review-gate.mjs` 纯 JSON 校验（零 Markdown 正则）；`review-check.mjs --write --render` 渲染 `.kelin/review.md` 并绑定 `gateHash`、`reportHash` 与工作树指纹。
- **失败显性化**：缺失/空输出/超时/异常退出 = **显性失败**；任一 `reviewers[].status` 非 `ok`/`pass`/`passed`/`clean`/`findings`、`verdict` 非 `clean`/`findings`、已闭环项缺 `resolution`、或 `verdict: clean` 含 `open` 发现均拒签。
- **向后兼容**：无 `.kelin/review-gate.json` 时自动回落旧 `.kelin/review.md`（frontmatter `verdict:` 或末行 `CLEAN`/`FINDINGS`）。

## Lead Judgment 与委托契约

外来发现（[reviewer.md](../kelin-mode/roles/reviewer.md)）：去重 → 回读取证并怀疑式分诊（[references/noise-triage.md](references/noise-triage.md)）→ 明判 **修复 / 驳回（附证据）/ 交人拍板**，禁原样转发。

- **委托契约**：每条以 `文件:行号` 开头 + 触发/后果/建议；缺位置标“待确认”不计确认数，回读核实才采纳。
- **三条底线**：① **可达≠有后果**（真实链路触发且改真实结果才算 P0/P1）；② **发现≠判决**（主裁按使用面与意图拍板）；③ **拆前提止损**（同前提连修 2 轮不过同门禁即换结构，禁叠第 3 层补丁）。

## 指纹、档位、分级与 2–4 轮止损

```sh
node "$SKILL_DIR"/scripts/review-check.mjs --write --render   # 校验 JSON 门禁、渲染 review.md 并写回执
node "$SKILL_DIR"/scripts/review-check.mjs                    # 复核（仅 CURRENT 有效，STALE/BLOCKED/UNVERIFIED/MISSING 作废）
```

- **风险×体量**（取更严，首轮全 diff、后续增量，必跑 `gate-scan`）：`<50 行且 ≤2 文件` 轻量（每维 ≤1、总 ≤3）；`≥50 行或 ≥3 文件` 深审（每维 ≤4）；`>200 行或 ≥5 文件` 深审+对抗（每维 ≤4）。真实 P0/P1 不受限。
- **P0–P3**：P0 丢数据/泄密/挂线上；P1 主流程错；P2 局部坑；P3 可读性。P0/P1 须有可达触发、后果与证据；**仅剩 P2/P3 记录即放行**。四维快检：正确性、测试、安全、范围。
- **2–4 轮止损**：2 轮起只核未闭环阻塞项与回归；常态 2 轮、收敛至多 4 轮；不收敛、连修 2 次无进展、修 A 坏 B、需改方案/放宽门禁或满 4 轮仍阻塞 → 停下交人。

## 输出与下游

标准 `.kelin/review-gate.json`（`--write --render` 自动生成 `.kelin/review.md`）：

```json
{
  "verdict": "findings",
  "intent": "校验报价输入防止除零",
  "reviewers": [{ "name": "codex", "status": "findings", "model": null }],
  "findings": [
    { "id": "R1-1", "severity": "P1", "file": "src/quote.ts", "line": 88, "summary": "数量 0 除零", "trigger": "清空提交", "impact": "返回 NaN", "suggestion": "<=0 拒绝", "status": "fixed", "resolution": "已补校验与单测" },
    { "id": "R2-1", "severity": "P2", "file": "src/quote.ts", "line": 94, "summary": "可抽离校验函数", "trigger": null, "impact": null, "suggestion": null, "status": "open", "resolution": null }
  ],
  "checked": ["权限：复用鉴权中间件（src/auth.ts:12）"],
  "report": ".kelin/review.md"
}
```

| 下一步 | 去哪 |
| --- | --- |
| P0/P1 清零 | `kelin-refine` → `kelin-ship` |
| 仍有 P0/P1 | 回 build 修，复审只核阻塞项与回归 |
| 需独立视角 | [reviewer.md](../kelin-mode/roles/reviewer.md) 只读审查并回读剔除 |
