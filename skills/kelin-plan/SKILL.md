---
name: kelin-plan
description: 非平凡任务开工前规划：收口模糊目标与影响面、摸清现状、给方案与推荐、拆可验证单元并完成独立复审；跨模块先出设计草图与双候选评分。用户说“先规划一下”“定个目标”“影响面”“设计草图”“怎么拆”“先别写代码”时使用。
disable-model-invocation: true
---

# 规划

> 命令里的 `$SKILL_DIR` 指本 Skill 所在目录的绝对路径，执行前先替换成实际路径。

目标不是写一份漂亮的文档，是**在写代码之前把错误的方向挡掉**。

## 什么时候必须用

- 改动跨 2 个以上文件，或涉及数据/权限/对外接口；
- 需求里有“优化”“重构”“支持一下”这类模糊词，或你不确定验收标准；
- 上次类似任务的结论是“做完发现方向错了”。

单文件小修可以不写计划。一旦写了计划，轻量档、修 bug 和单独调用 `kelin-plan` 都要做独立复审。做软件/功能/系统（有用户、权限、上传导出）时先读 `kelin-product` 定边界与性能预算。

## 计划的三档

| 档 | 用在哪 | 写什么 |
| --- | --- | --- |
| 轻量 | 单文件、不到 30 分钟 | 三行：目标 / 验收 / 下一步 |
| 标准 | 跨文件 | 下面这套完整模板 |
| 完整 | 跨模块、动数据、对外接口 | 标准 + 设计草图 + 影响面 + 决策记录 |

按计划档位选一条命令检查结构和依赖。用 `kelin-mode` 时把路径换成 `.kelin/plan.md`。

```sh
node "$SKILL_DIR"/scripts/check-plan.mjs plan.md
node "$SKILL_DIR"/scripts/check-plan.mjs plan.md --level light
```

## 步骤

### 1. 复述目标，写死验收与约束

用三句话写：谁在什么场景遇什么问题、做完能做什么、**怎么证明做到了**（命令/页面/数字）。需求模糊时**先给草稿再让人改**，最多问 3 个带默认值的问题：做完后能做什么、什么绝不能碰（默认不改生产数据/权限/外部消息/分支）、怎么算做完；写不出可执行验收说明还没想清，停下来问。

### 2. 摸清现状与影响面（只读）

- 相关代码在哪、谁在调用、有没有现成实现；涉及共享数据/接口/门禁或跨模块时按 [references/blast-radius.md](references/blast-radius.md) 盘点五面影响并列实跑验证方式；
- 数据从哪来、写到哪去、量级多少；
- 现有测试覆盖了什么、缺什么、和既有约定是否冲突。
- 对接插件钩子、IM 协议、网络、开放接口前，先在真环境跑 10 行级小探针确认真实行为，不靠猜写大代码。
- **按需线上调研**：涉及新技术选型、新接入第三方库/接口、或准备自建通用能力时，先联网查最新官方文档、成熟开源方案与已知坑点（注明来源与绝对日期），结论写进 `# 现状` 与方案对比（轻量档附在「下一步」即可）；需要多角度跨源横评时调用 `kelin-deepsearch`；仅修改自家已有业务代码则跳过，不额外拖慢节奏。

不要在这一步改任何东西。

### 3. 给方案，带推荐（先实验再推荐）

列 2-3 个可行方案（怎么做、代价、风险、何时不合适），最后给**明确推荐**。若关键分叉低成本、可逆且能实测区分，先在隔离目录做一次抛弃式小实验拿实测数据再推荐，不空口问人。

### 4. 拆成可验证的单元

每个单元一次可做完、系统仍可用、写明**文件边界 + 依赖 + 独立真实验证方式**（不止单测；含真实接口/命令/性能失败线）。先切用户能最快摸到的最小闭环独立上线，再并行补外围或运维，不把能先用的捆死；预计单插件/脚本超 500-600 行难收住就换直白方案。用 `依赖：单元 X` 标出顺序与可并行项。

### 5. 写下来

输出到 `design.md` 和 `plan.md`：

```markdown
# 目标
# 验收标准
- [ ] 命令/页面/数字
# 现状
# 方案与取舍
# 推荐
# 本期不做
- <明确划出去的相邻功能与顺手蔓延项>
# 任务拆解
- [ ] 单元 1：做什么 / 依赖：无 / 验证：<真实命令与结果>
# 风险与回滚
```

**"本期不做"必须写**：防范围蔓延的事前闸门；每条任务拆解必须带验证方式。对照：

| 维度 | 写了等于没写 | 清晰的写法 |
| --- | --- | --- |
| 外部变化 | 重构导出状态机并接取消令牌 | 点取消后立即停编码并删半成品，按钮恢复可再导出 |
| 范围复用 | 修改导出模块与弹窗视图 | 复用弹窗组件；改调度器传中止信号；**本期不做**断点续传 |
| 验证 | 运行测试确保通过 | 局部快测 + 真实取消端到端命令与结果 |

### 6. 先复审，再按授权继续

执行下方的[独立复审](#每份计划都要独立复审)。用户已说“直接做”也要过复审。未获实施授权时，展示计划和复审结论后等用户确认。

## 设计草图（完整档必做）

六块内容：1. **类型与签名**（目标语言、在边界解析外部数据）；2. **模块边界**（调用方需要知道多少、每份状态唯一写入者）；3. **数据流**；4. **失败模式**（超时/重复/部分成功/并发）；5. **不做的事**；6. **技术栈与理由**（按用户环境选）。

先用 [references/design-red-flags.md](references/design-red-flags.md) 过 8 条 AI 设计红旗（薄模块、信息泄漏、按执行顺序拆、直通、所有权分裂、两套做法、内部可导、手工同步清单），再独立写 2 个不同候选（模板：[templates/candidates.md](templates/candidates.md)），用 `kelin-reviewer` 交叉评分后推荐，停在草图等确认。

## 每份计划都要独立复审

1. 在项目根目录运行 `node "$SKILL_DIR"/../kelin-delegate/scripts/stages.mjs show`。若 `askStagePreferences` 为 true，按 `kelin-delegate` 首次询问。按个人的 `plan-review` 分工派给独立 AI，默认优先 Codex。选 `host` 时开全新只读子代理。写计划的助手不得自签。
2. 一位审查者一次看完 `product`（目标、范围、验收）和 `engineering`（可行性、风险、验证与回滚）。先按上文检查计划，保留送审时的 `planHash` 以识别版本。外部委托前确认不含敏感数据。下面以 `kelin-mode` 的 `.kelin/` 目录为例，单独使用时换成实际路径。

```sh
node "$SKILL_DIR"/../kelin-delegate/scripts/delegate.mjs run --stage plan-review \
  --workspace "$PWD" --prompt '只读复审 .kelin/plan.md，不再派工。返回原文 SHA-256 作为 planHash，另给 decisions 和 lenses 数组。对 product、engineering 分别填 name、reviewer、summary、verdict (approved 或 changes-requested) 和 findings 数组。每项发现注明 severity，只有含 trigger、impact、evidence 的 P0/P1 才阻塞。'
```

3. 核对真实回复和送审版本，将审查者返回的 JSON 保存到计划旁的 `plan-gate.json`。每项结论都须有非空 `summary`。下例的 `planHash` 要换成被审原文的 64 位哈希值。`reviewer` 按实际来源填 `codex`、`antigravity` 或 `subagent`。缺审、超时、空回复、失败或版本不符都不能签字。可换另一位独立 AI 完成复审，没人可审就停下说明。

```json
{
  "planHash": "REPLACE_WITH_REVIEWED_SHA256",
  "lenses": [
    {"name":"product","reviewer":"codex","summary":"Scope matches the request","verdict":"approved","findings":[]},
    {"name":"engineering","reviewer":"codex","summary":"Rollback is covered","verdict":"approved","findings":[{"severity":"P3","summary":"Shorten the test name"}]}
  ],
  "decisions":[]
}
```

4. `findings` 只列未关闭项。P0/P1 必须有可达的 `trigger`、实际严重后果 `impact` 和可核验的 `evidence`，即使写了 `approved` 也要拦下。未经证实的推测留作建议。**只有 P2/P3 就记录后放行**，即使审查者写了 `changes-requested`，也不为小问题返工、再审或向用户要决定。真正需要人拍板的事才放进 `decisions`，有 `pending` 时等决定。
5. 运行校验，退出码为 0 才能继续。同一份计划沿用有效回执。计划改过须复审新版，不能只替换哈希。从第二轮起只核对未关闭的阻塞项、修改及直接影响，轮次上限见 `kelin-review`。

```sh
node "$SKILL_DIR"/scripts/plan-gate.mjs .kelin/plan-gate.json --plan .kelin/plan.md --require-resolved
```

## 反模式

- 把计划写成愿望清单或空镜头走过场；
- 拆出的单元相互循环依赖或没写验证方式；
- 改了 `plan.md` 却复用旧 `plan-gate.json`；
- 选型或接第三方接口时靠旧记忆硬写，既不查最新官方文档也不跑 10 行探针。

## 下游衔接

| 下一步 | 去哪 |
| --- | --- |
| 独立复审通过且已获实施授权 | `kelin-mode` build 阶段（`kelin-correctness`） |
| 需求模糊 / 专家视角缺口 | `kelin-grill` 先逐层问透 |
| 原因不明的故障 | `kelin-correctness` 定位根因 |
