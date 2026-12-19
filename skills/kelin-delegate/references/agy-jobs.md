# agy 后台长任务与恢复

给 agy 派发耗时开发、检查或复审时，优先加 `--background`；已有前台调用继续同步等待。先按 `mode status` 和 `stages.mjs show` 确认当前阶段、分工、工作区和授权。以下示例假设当前目录是目标项目，`$SKILL_DIR` 是 `kelin-delegate` 技能目录的绝对路径，宿主是 Codex，开发已分给 agy。

```sh
D="$SKILL_DIR/scripts/delegate.mjs"
node "$D" run --stage build --host codex --background --workspace "$PWD" --prompt "只修改已批准的导出逻辑，补最后一行的回归测试"
```

## 状态查询与写锁

1. `STARTED` 只表示已排入执行。保存 `job`，在同一台机器、同一系统账号和工作区查询；新会话丢了编号可直接列出任务。`RUNNING` 表示监管进程仍在，`updated_ms` 记录最近一次收到进度的时间，长时间思考可能没有新消息。
2. 同一工作区同一轮相同请求返回原任务；确实需要新一轮时，核对旧结果后用不同的 `--key` 区分。同一项目中的前台和后台开发共用写锁，`BUSY` 或 `UNTRACKED` 时先查旧任务，禁止重复派工。`--dry-run` 不启动任务。
3. 只有 `result` 的 `SUCCESS` 和非空响应可进入人工核对；审查还要检查结论和证据。检查实际改动并重新验收，不凭进程退出码或模型自述放行。

```sh
node "$D" status --workspace "$PWD"
JOB="替换为任务编号"
node "$D" status --workspace "$PWD" --job "$JOB"
node "$D" result --workspace "$PWD" --job "$JOB"
```

## 中断恢复与释放写锁

- `AGY_TIMEOUT`：agy 自身超时；`WATCHDOG_TIMEOUT`：外层等待超时；`RUNNER_ERROR`：执行错误；`INVALID_RESULT`：缺失或无效回复；`INTERRUPTED`：监管进程已中断。
- 先检查已有改动、测试和任务进程。若旧任务仍在运行或无法确认，停止派工。确认已停止后，用新指令描述**剩余工作**，可选择新的等待时限。捕获到会话编号时续接原会话，缺失时用新指令发起新会话。原任务只允许续做一次，后续查询新编号。

```sh
node "$D" resume --workspace "$PWD" --host codex --job "$JOB" --confirm-stopped --prompt "导出逻辑已改好。只补最后一行的回归测试"
```

- 如果已经人工接手、无需续做或项目已切换流程，确认旧进程全部停止后可执行：

```sh
node "$D" release --workspace "$PWD" --job "$JOB" --confirm-stopped
```

它只释放指定旧任务占用的写入位置，保留记录，不启动任务，也不代表通过验收。前台异常退出只可释放，无法用后台接口续接。

## 运行边界

后台仅支持 agy 的 `stream-json` 模式；受宿主进程管理影响，不能保证重启后仍运行。个人目录 `~/.kelin/jobs/` 保存任务状态和有限长度的最终回复，不保存原始事件流。模型可能在回复里复述输入，禁止提交或传入凭据、真实业务资料。
