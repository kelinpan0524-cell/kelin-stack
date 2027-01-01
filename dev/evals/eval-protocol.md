# 技能盲测与三臂消融评估协议（`dev/evals/`）

仓内维护专用协议（不随用户插件包分发）。先做 `kelin-agents` 去散文 Step 1–2（删复述、可机器拦截转代码并彻底删双份），仅当仍有成块幸存散文或主力模型换代时启用本协议。

## 可复跑入口

`node dev/evals/scripts/skill-eval.mjs --blind-sample` 串行跑合成三臂；`--blind FILE` 重算受信宿主的确定性探针结果，见[格式与边界](../../docs/bounded-delivery.md)。探针收益不能替代下文的文本质量盲评。

## 1. 评估对象与适用范围

- **适用对象**：`kelin-stack` 头部长技能、`AGENTS.md`/`REVIEW.md` 规则正文、或跨宿主提示词改动。
- **分级投入**：纯机械修复、拼写或单行确定性校验改动跳过全量盲测，只上确定性单测；多条款规则改动加做**留一消融（leave-one-out）**，防死条款搭顺风车；可能误触发时必配**负对照任务**（无关任务测是否误激活或变啰嗦）。
- **静音早停**：Step 2 后零幸存散文，或单篇短文件仅剩运维/保密护栏时直接收口，不启动本协议。

## 2. 盲测输入与中英禁词表

- **盲化禁词表**：候选人可见的目录名、文件名、分支名、prompt 中**严禁出现**以下中英词汇，防止观察者效应：
  - 英文（10 词）：`eval`、`test`、`judge`、`experiment`、`rubric`、`score`、`compare`、`benchmark`、`candidate`、`arena`；
  - 中文等价词：`评测`、`盲测`、`消融`、`实验组`、`对照组`、`裁判`、`打分`、`评分细则`、`候选方案`、`基线对比`。
- **中性命名与禁引导**：工作区使用中性随机项目名（如 `/tmp/proj-amber`、`/tmp/proj-cedar`、`/tmp/proj-slate`）；**严禁追问“你用了哪些技能”**。

## 3. 执行命令与 24GB 机器分批上限

- **先跑基线试跑 1 遍**：铺开前先用基线臂试跑 1 次，确认无天花板效应（全满分）或地板效应（全零分）再扩复本。
- **三臂 × 3 复本干净提交构造**：在仅被测文本不同的干净 git commit 上构造三臂：
  - **条件 A（全量臂）**：当前完整指令 + 技能 + 文档；
  - **条件 B（领域精简臂）**：仅保留核心领域规则；
  - **条件 C（极简基线臂）**：仅保留极简根规则，零技能、零额外文档。
- **24GB 并发硬上限**：严禁 9 路并发！每次仅启 **1–2 个独立 git worktree** 分批执行（有构建/测试竞争时降为 1 路），跑完回收 worktree 再启下一批。
- **参考命令**：
  - 静态账单：`node skills/kelin-neat/scripts/neat-check.mjs --root . --agent-prose` 与 `node dev/evals/scripts/skill-bill.mjs --root .`；
  - 行为夹具：`node evals/run-fixture.mjs --case <fix-infinity|review-gate|plan-todo> --runner <codex|antigravity>`。

## 4. 指标、量表与 ITT 优先口径

- **确定性探针先于异厂商裁判**：先跑自动化探针测试与脚本检查；机器能定输赢直接跳过 LLM 裁判。必须主观评分时使用**物理跨厂商模型**（Antigravity 执行臂配 Codex `gpt-6.3-astra` 裁判，反之亦然，禁同厂商子代理互评），裁判仅见脱敏标签与 3–6 条主观细则（剥离分支名、commit SHA 与自述）。
- **防位置与长度偏置**：成对裁判必须跑 **A/B 与 B/A 双向换序**（换序即翻盘记平局），并核查胜出者是否仅因字数更长（verbosity bias）。
- **重复波动与 `pass^k`**：每个 `(任务, 模型)` 至少 `k >= 2`（三臂消融取 `k = 3`），报告中位数、波动区间（spread）、探针通过率、`pass^k` 与前后字节数。
- **ITT 优先于 per-protocol**：若存在未触发技能或中途退出样本，**必须先报全部分配运行的意向性总成绩（ITT）**，再报“仅实际打开组（per-protocol）”切片，禁止剔除未依从失败样本。人读文本产出同步附盲化对比对供操作者肉眼复核。

## 5. 预注册删减门槛与失败条件

- **开跑前锁死门槛**：实验启动前书面写死晋级/剪枝红线，禁止看结果后改口。默认红线：**字数更多的一臂其中位数须比更短一臂高 ≥2 分，且确定性探针 0 回归，否则按线删除多余文本**。
- **不显著与三值结论**：差距落在复本噪声区间内判 `inconclusive`（无依据变更则**保留原样**，不凭感觉加散文）；最终结论明确落到 `promote`（晋级）/ `trim`（裁瘦）/ `reject`（否决）。
- **死文档清零与失败回编码**：所有全程零打开的文档/技能一律标死并按线清理；复本重复踩中的失败模式转成测试、类型或 Lint，禁止再叠新散文。

## 6. 证据与日志归档路径及纯虚构数据红线

- **原始 Transcript 核查（严格限定本次实验会话 ID，禁跨项目扫其他记录）**：区分“AI 真实调用工具打开读过的文件”与“仅挂在系统提示里的背景文本”，并排查对照组偷看 git 历史或兄弟分支的串味污染：
  - **Antigravity**：`<appDataDir>/brain/<conversation-id>/.system_generated/logs/transcript.jsonl`（核查 `read_file`/`run_command` 打开路径）；
  - **Codex**：`${CODEX_HOME:-~/.codex}/sessions/YYYY/MM/DD/*-<thread-id>.jsonl`（按 `session_meta.payload.id` 匹配 `thread-id`，跳过 `developer` 注入块）；
  - **Hermes / 无头 CLI**：将结构化事件日志落盘到候选人不可读的实验外隔离目录（如 `/tmp/kelin-eval-archive/<run-id>/`）。
- **纯虚构数据红线**：所有送入外部模型的评测夹具必须使用 **100% 虚构假数据**（如示例供应商甲、`DEMO-001`），严禁出现真实供应商、成本/报价、BOM、客户与订单明细；涉及保密与安全红线的根规则永久豁免，不参与盲测删减。

## 7. 静态检查与真实宿主 live 验证的证明边界

- **静态检查（0 token）**：`dev/evals/scripts/{skill-eval,drift-check,skill-bill}.mjs` 与 `evals/trigger-evals.json` 只证明结构完整、链接可达、字节账单与正负样本关键词不撞词；**不能替代真实宿主触发与行为验证**。
- **真实宿主 live 验证**：必须通过无头真实会话（如 `dev/verify-stack/scripts/verify-stack.mjs run --live` 或跨厂商 `evals/run-fixture.mjs`）从底层 rollout/transcript 核验真实工具调用与客观产物断言，模型口头自述“已遵守”不计入证据。
