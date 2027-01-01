---
name: kelin-plan
description: 非平凡任务开工前规划：收口模糊目标与影响面、摸清现状、给方案与推荐、拆可验证单元并完成独立复审；跨模块先出设计草图与双候选评分。用户说“先规划一下”“定个目标”“影响面”“设计草图”“怎么拆”“先别写代码”时使用。
disable-model-invocation: true
---

# 规划

> 命令里的 `$SKILL_DIR` 指本 Skill 所在目录的绝对路径，执行前先替换成实际路径。

目标不是写漂亮文档，是**在写代码之前把错误方向挡掉**。

## 什么时候必须用

- 改动跨 2 个以上文件，或涉及数据/权限/对外接口；
- 需求含“优化”“重构”“支持一下”等模糊词，或验收标准未定；
- 类似任务曾做完发现方向错了。

单文件小修可不写计划；一旦写了计划，轻量档、修 bug 与单独调用 `kelin-plan` 都须独立复审。做软件/功能/系统（含用户、权限、上传导出）先读 `kelin-product` 定边界与性能预算。

## 计划的三档

| 档 | 适用 | 内容 |
| --- | --- | --- |
| 轻量 | 单文件、不到 30 分钟 | 三行：目标 / 验收 / 下一步 |
| 标准 | 跨文件 | 下方完整模板 |
| 完整 | 跨模块、动数据、对外接口 | 标准 + 设计草图 + 影响面 + 决策记录 |

校验结构与依赖（`kelin-mode` 下路径为 `.kelin/plan.md`）：

```sh
node "$SKILL_DIR"/scripts/check-plan.mjs plan.md
node "$SKILL_DIR"/scripts/check-plan.mjs plan.md --level light
```

## 步骤

### 1. 收口目标、验收与约束

三句话写清：谁在什么场景遇什么问题、做完能做什么、**怎么证明做到了**（命令/页面/数字）。需求模糊先给草稿让人改，最多问 3 个带默认值的问题（做完能做什么 / 什么绝不能碰，默认不动生产数据、权限、外部消息、分支 / 怎么算做完）；写不出可执行验收就停下问。

### 2. 摸清现状与影响面（只读）

- 查相关代码、调用方与现成实现；涉及共享数据/接口/门禁或跨模块时，按 [references/blast-radius.md](references/blast-radius.md) 盘点五面影响并列实跑验证方式；
- 查数据流向、量级、现有测试覆盖及既有约定冲突；
- 对接插件钩子、IM 协议、网络、开放接口前，先在真环境跑 10 行小探针验证行为，不靠猜写大代码；
- **按需线上调研**：涉及新技术选型、新接第三方库/接口或自建通用能力时，查最新官方文档、成熟开源方案与已知坑点（注明来源与绝对日期），写入 `# 现状` 与方案对比（多源横评调 `kelin-deepsearch`）；仅改自家已有业务跳过。

此步只读，不改任何文件。

### 3. 给方案并明确推荐

列 2–3 个可行方案（做法、代价、风险、不适用场景）并给**明确推荐**。关键分叉低成本、可逆且可实测时，先在隔离目录做抛弃式小实验拿实测数据再推荐。

### 4. 拆成可验证单元

每单元一次可做完、系统保持可用，写明**文件边界 + 依赖 + 独立真实验证方式**（不止单测，含真实接口/命令/性能失败线）。先切用户最快摸到的最小闭环上线，单插件/脚本预计超 500–600 行难收住就换直白方案。用 `依赖：单元 X` 标出顺序与可并行项。

### 5. 落盘模板

输出到 `design.md` 和 `plan.md`（**"本期不做"必填**防范围蔓延，每条任务必带可执行验证）：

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
- 事前验尸（上线/大重构前）：3 个具体死因、各自前置防线与回滚步骤
```

### 6. 先复审，再按授权继续

执行下方的[独立复审](#每份计划都要独立复审)。用户已说“直接做”也要过复审；未获实施授权时展示计划与复审结论等确认。

## 设计草图（完整档必做）

六块内容：1. **类型与签名**（目标语言、在边界解析外部数据）；2. **模块边界**（调用方认知最小化、每份状态唯一写入者）；3. **数据流**；4. **失败模式**（超时/重复/部分成功/并发）；5. **不做的事**；6. **技术栈与理由**（按用户环境选）。停在草图等确认。

**事前验尸（Pre-mortem，上线与大重构前必做）**：写 `# 风险与回滚` 前先假设「**3 个月后此事彻底翻车**」，不泛泛列“可能出错”，而是倒推出最致命的 **3 个具体死因**（含触发条件与影响面），为每个死因补上对应的**前置防线**（上线前可验证的门禁、开关、限流或观测手段）与回滚步骤，全部落入 `# 风险与回滚`。

**按需可选参考（非每份完整档必填模板）**：怀疑存在架构坏味道时，可按 [references/design-red-flags.md](references/design-red-flags.md) 过 8 条 AI 设计红旗；遇到难以拍板的关键架构分叉时，才按 [templates/candidates.md](templates/candidates.md) 写双候选并请 `kelin-reviewer` 交叉评分。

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
- 单元循环依赖或缺少可执行验证方式；
- 改了 `plan.md` 却复用旧 `plan-gate.json`；
- 选型或接第三方接口靠旧记忆硬写，不查最新官方文档也不跑 10 行探针。

## 下游衔接

| 下一步 | 去哪 |
| --- | --- |
| 独立复审通过且已获实施授权 | `kelin-mode` build 阶段（`kelin-correctness`） |
| 需求模糊 / 专家视角缺口 | `kelin-grill` 先逐层问透 |
| 原因不明的故障 | `kelin-correctness` 定位根因 |
