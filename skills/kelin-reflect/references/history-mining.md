# 历史会话纠偏挖掘（`mine-history.mjs`）

用于定期（每周或攒够一批工程会话后）从历史对话中捞出 `kelin-reflect` 当场漏掉的**重复纠偏模式、偏好与流程摩擦**。

## 红线

- **只扫工程仓库**：禁止无参数盲扫整个用户目录；传 `--workspace "$PWD"` 时，混合多项目或缺失 workspace 元数据的会话默认跳过（仅在确认来源干净时显式加 `--allow-unscoped`）。
- **严禁商业敏感数据进外部模型**：含真实客户、报价、成本、BOM 或私人对话的目录禁止送入外部模型分析。
- **导出先脱敏**：脚本在截断和写盘前会把常见密钥、token、私钥、手机号和身份证号替换为 `[REDACTED_SECRET]` / `[REDACTED_PII]`；写完分析后立即清理临时目录。

## 命令

```sh
OUT="$(mktemp -d /tmp/kelin-history.XXXXXX)"
node "$SKILL_DIR"/scripts/mine-history.mjs \
  --dir "<会话日志目录>" \
  --workspace "$PWD" \
  --from 2026-12-01 \
  --batches 3 \
  --out "$OUT"
```

### 支持格式

| 宿主 | 解析规则 | workspace 来源 |
| --- | --- | --- |
| Antigravity | `USER_INPUT` / `PLANNER_RESPONSE`（跳过工具与系统消息） | `workspace` / `cwd` / `workspacePaths[0]` |
| Codex | `response_item`（仅 `user`/`assistant`，跳过 `developer`），兼容 `event_msg` | `session_meta.payload.cwd` |
| Claude Code | `user`（跳过 `isMeta`）/ `assistant`（滤除 `<system-reminder>`） | `cwd` |

### 关键参数

- `--dir <path>` / `--files <a,b>`：至少指定一项，拒绝对默认主目录盲扫。
- `--user-chars 2400` / `--assistant-chars 600`：非对称截断，放大用户纠偏原话、压扁 AI 长回复。
- `--from YYYY-MM-DD` / `--to YYYY-MM-DD`：按文件修改日期筛选。
- `--batches <1-10>`：按批生成 `<out>/batches/batch_<n>.txt` 清单。
- `--allow-unscoped`：放行缺少 workspace 元数据的单文件日志（默认关闭）。

## 分析与审批流程

1. 先汇总当前已有规则、技能和长期记忆主题作为“已覆盖清单”，让分析子代理跳过已知条目。
2. 在 `budget.mjs` 允许的并发额度内，**仅按本次脚本返回的 `batchFiles`** 只读提取四类信号（脚本拒绝写入非空目录，避免旧批次混读）：
   - **反复纠偏**（附用户原话）；
   - **重复偏好或流程摩擦**；
   - **工具/仓库踩坑**；
   - **随口提到的高频缺失能力**。
3. 去重后严格过滤：**偶发一次的不收**，只保留出现 ≥ 2 次、或单次就造成高损/现有记录已过期的条目。
4. 按表格交给用户审批（`发现 | 频次与原话证据 | 落盘去向`），**只应用用户同意的项**，优先直接修对应 `SKILL.md` 或加检查脚本，而非堆经验笔记。
5. 删除本次创建的 `"$OUT"` 临时目录。
