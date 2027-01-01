import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { isHighRiskPath as workflowHighRisk } from '../skills/kelin-plan/scripts/workflow.mjs';
import { isHighRiskPath as mergeLaneHighRisk } from '../skills/kelin-ship/scripts/merge-lane.mjs';

const modeScript = 'skills/kelin-mode/scripts/mode.mjs';

function runMode(root, ...args) {
  return spawnSync(process.execPath, [modeScript, ...args, '--root', root], { encoding: 'utf8' });
}

function assertRouteAndInit(t, task, expectedMode) {
  const root = mkdtempSync(join(tmpdir(), 'kelin-intent-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const routeRes = runMode(root, 'route', '--task', task);
  assert.equal(routeRes.status, 0, routeRes.stderr);
  const route = JSON.parse(routeRes.stdout);
  const readOnly = ['audit', 'investigate'].includes(expectedMode);

  assert.deepEqual(
    [route.mode, route.playbook, route.readOnly],
    [expectedMode, expectedMode, readOnly],
    `route mismatch for: ${task}`,
  );
  if (readOnly) assert.equal(route.setupArgs, undefined, `readOnly must not suggest setup: ${task}`);
  if (expectedMode === 'setup') assert.deepEqual(route.nextArgs, ['setup', '--root', root]);
  assert.ok(!route.nextArgs?.includes('--apply'), `route must never pass --apply: ${task}`);
  assert.deepEqual(readdirSync(root), [], `route must not write files: ${task}`);

  const initRes = runMode(root, 'init', '--task', task);
  assert.equal(initRes.status, 0, initRes.stderr);
  const init = JSON.parse(initRes.stdout);
  assert.equal(init.mode, expectedMode, `init mismatch for: ${task}`);
  if (expectedMode === 'setup') {
    assert.equal(init.initialized, false);
    assert.deepEqual(readdirSync(root), [], `init for setup must stay preview-only: ${task}`);
  } else {
    assert.equal(JSON.parse(readFileSync(join(root, '.kelin/state.json'), 'utf8')).mode, expectedMode);
  }
}

const baselineAndHoldoutCases = [
  // 20-case baseline (R01-R12, X01-X08)
  ['研究一下这个，看能不能加入到我的 kelin stack，或者说怎么加入到我现在的开发和工作流程里面？系统地研究一下里面的链接和所有内容', 'investigate'],
  ['只读研究外部文章及其关联链接，评估能否接入 kelin-stack 或现有开发和工作流程，只出判断和采用方案，不改代码。', 'investigate'],
  ['只读研究外部文章的工程方法和相关工具，对照现有流程，只给证据和建议，别改代码。', 'investigate'],
  ['调研一下这个工具适不适合现在的工作流', 'investigate'],
  ['只看看怎么配置 kelin，不要修改任何文件', 'investigate'],
  ['Read-only: explain how kelin mode setup works', 'investigate'],
  ['kelin mode setup', 'setup'],
  ['给这个仓库一键接入 kelin-stack', 'setup'],
  ['实现导出功能，不要修改现有接口', 'feature'],
  ['查一下登录 500 报错并顺手修复', 'fix'],
  ['只审不改全仓体检', 'audit'],
  ['做个最小原型验证方案可行性', 'prototype'],
  ['新增一个只读报表页面，允许导出当前筛选结果。', 'feature'],
  ['修复只读角色打开报表时的空白页。', 'fix'],
  ['研究一下导出方案，然后实现按筛选导出。', 'feature'],
  ['请只读评估一键接入工具会修改什么。', 'investigate'],
  ['只查不改，解释为什么 kelin mode setup 会失败。', 'investigate'],
  ['给这个仓库一键接入 kelin-stack。', 'setup'],
  ['先调研能否配置 kelin，给出利弊。', 'investigate'],
  ['研究一下这个库能不能替代现有方案。', 'investigate'],

  // 12-case holdout
  ['我只想了解，把这个仓库接入 kelin 会动哪些文件？先别改。', 'investigate'],
  ['帮我研究 https://example.org/tool，判断能否加入现有流程，列出取舍即可。', 'investigate'],
  ['解释文档中“kelin mode setup”这一句，不要改任何文件。', 'investigate'],
  ['Read only: is configuring kelin a good idea? Explain `kelin mode setup`.', 'investigate'],
  ['给这个项目一键接入 kelin；先给我看预览。', 'setup'],
  ['新增只读的明细面板，不改已有接口。', 'feature'],
  ['修复只读用户导出时出现的 500 错误。', 'fix'],
  ['查清分页问题，然后修复，保持接口不变。', 'fix'],
  ['先调研两种做法，然后实现批量导出。', 'feature'],
  ['只审不改，给整个仓库做一次体检。', 'audit'],
  ['做个抛弃式原型看看交互。', 'prototype'],
  ['盯着这个 PR 看 CI。', 'babysit'],
];

const guardrailCases = [
  // Hard read-only & inquiry-scope guardrails (fail-safe to investigate)
  ['只读看下 PR #42 的 CI 日志', 'investigate'],
  ['请只读帮我看下 PR #42 的 CI 日志', 'investigate'],
  ['只读看下这个 prototype 的实现', 'investigate'],
  ['只读定位 prototype 的崩溃原因', 'investigate'],
  ['Read-only analysis of the prototype implementation.', 'investigate'],
  ['Read-only mode: analyze the prototype.', 'investigate'],
  ['Read-only mode: watch PR #42 and report CI failures.', 'investigate'],
  ['看下 PR #42，不要修复、优化或提交代码', 'investigate'],
  ['为什么 CI 挂了？', 'investigate'],
  ['How does the prototype work?', 'investigate'],
  ['为什么要先排查后修复？', 'investigate'],
  ['kelin mode setup 会影响 prototype 吗？', 'investigate'],
  ['定位登录 500，不要改代码也不要改配置', 'investigate'],
  ['定位登录 500，不要修复、优化或提交代码', 'investigate'],
  ['Read-only inspection of the login fix', 'investigate'],
  ['Please verify the retry fix through read-only inspection.', 'investigate'],
  ['Check the queue patch by read only verification.', 'investigate'],
  ['只读核查登录修复', 'investigate'],
  ['只读模式看下这个仓库', 'investigate'],
  ['不要改动任何文件，看下 PR #42 的 CI 日志', 'investigate'],
  ['不要修改任何源代码，先看下报错日志', 'investigate'],
  ['不要改代码和配置，定位登录 500 的原因', 'investigate'],
  ['查一下登录 500，不要修复、优化或提交代码', 'investigate'],
  ['Investigate login 500, do not fix, optimize, or commit code.', 'investigate'],
  ['为什么解码慢？请优化解码器，但不要改代码。', 'investigate'],
  ['为什么解码慢？先别优化解码器。', 'investigate'],
  ['Why is decoding slow? Please do not optimize the decoder.', 'investigate'],
  ['查一下登录 500 报错，不要顺手修复', 'investigate'],
  ['请说明如何修复并优化解析器。', 'investigate'],
  ['Explain how to fix and optimize the parser.', 'investigate'],
  ['解释怎么修复并重构登录逻辑', 'investigate'],
  ['Explain how to fix, optimize, and refactor the parser.', 'investigate'],
  ['请说明如何修复、优化并重构解析器。', 'investigate'],
  ['Describe how to design and implement caching.', 'investigate'],
  ['帮我研究一下如何优化并修复这个脚本', 'investigate'],
  ['解释一下为什么要先做基准测试再优化解析器？', 'investigate'],
  ['解释一下为什么要先做基准测试，再优化解析器？', 'investigate'],
  ['解释一下为什么要做完基准测试再优化解析器？', 'investigate'],
  ['Explain why we measure first and then optimize the parser.', 'investigate'],
  ['Explain why we measure first, and then optimize the parser.', 'investigate'],
  ['Explain why we measure and then optimize the parser.', 'investigate'],
  ['Explain how to build and then deploy the app.', 'investigate'],
  ['Explain why the parser fails and then fix the bug.', 'investigate'],
  ['做个深度调研', 'investigate'],
  ['给只读模块做个调研', 'investigate'],
  ['做检索但先别改', 'investigate'],
  ['How to set up kelin-stack in our repo?', 'investigate'],
  ['怎么接入 kelin？', 'investigate'],
  ['解释 kelin mode setup 报错', 'investigate'],
  ['把这个仓库接入 kelin 会动哪些文件？', 'investigate'],
  ['把 kelin-stack 接入项目好不好？', 'investigate'],
  ['kelin mode setup 为什么报错', 'investigate'],
  ['kelin mode setup 可以只预览吗？', 'investigate'],
  ['kelin mode setup，可以只预览吗？', 'investigate'],
  ['kelin mode setup?', 'investigate'],

  // Explicit write commands & scoped non-goals (must not be hijacked into read-only)
  ['先说明原因，再优化解析器。', 'feature'],
  ['Explain the delay and optimize the parser.', 'feature'],
  ['先解释瓶颈并优化解码器。', 'feature'],
  ['Outline the cause and fix the decoder.', 'fix'],
  ['How does this work; then fix the bug', 'fix'],
  ['Why is rendering slow? Optimize it.', 'feature'],
  ['Why does rendering fail? Please fix it.', 'fix'],
  ['Explain how to fix the parser, and please fix it.', 'fix'],
  ['Explain why the parser fails, please fix the bug.', 'fix'],
  ['请说明如何优化解析器，顺手帮我优化一下。', 'feature'],
  ['请说明如何修复解析器，顺手帮我修复一下。', 'fix'],
  ['能不能帮我修复这个 bug？', 'fix'],
  ['能否帮我优化这个解析器？', 'feature'],
  ['能不能帮我研究一下如何优化并修复这个脚本？', 'investigate'],
  ['查一下登录 500 并顺便修复', 'fix'],
  ['查一下登录 500，确认原因后直接修复', 'fix'],
  ['先调研两种做法，然后在列表页实现批量导出。', 'feature'],
  ['Optimize decoding first, then describe how it works.', 'feature'],
  ['给调研页面加个筛选框', 'feature'],
  ['做个深度调研的页面', 'feature'],
  ['给只读用户新增导航', 'feature'],
  ['实现只读视图，不改文件格式', 'feature'],
  ['Add a read-only inspection panel', 'feature'],
  ['Create a read-only inspection dashboard.', 'feature'],
  ['Add a read-only mode to the dashboard.', 'feature'],
  ['只读角色打开报表出现空白页，请修复', 'fix'],
  ['Read-only users cannot export CSV, please fix it.', 'fix'],
  ['不要修改接口，帮我修复这个 500 报错', 'fix'],
  ['修复登录 500，不要提交代码', 'fix'],
  ['修复登录 500，不要修改测试文件', 'fix'],
  ['新增导出功能，不要改后端代码', 'feature'],
  ['新增 setup 页面', 'feature'],
  ['Build a kelin-stack setup page', 'feature'],
  ['kelin mode setup 报错了，帮我修复', 'fix'],

  // Explicit setup commands (scoped per sentence so follow-up questions do not cancel setup)
  ['请为仓库接入 kelin', 'setup'],
  ['setup', 'setup'],
  ['setup kelin-stack', 'setup'],
  ['setup this project', 'setup'],
  ['Please setup this repo', 'setup'],
  ['Set up kelin-stack for our repository.', 'setup'],
  ['Set up the repository.', 'setup'],
  ['把这个仓库接入 kelin', 'setup'],
  ['评估后给这个仓库接入 kelin', 'setup'],
  ['给这个仓库配置 kelin，帮我查一下环境', 'setup'],
  ['请执行 kelin mode setup，先给我预览', 'setup'],
  ['请执行：/kelin-mode setup', 'setup'],
  ['请执行 `kelin mode setup`', 'setup'],
  ['运行 kelin mode setup', 'setup'],
  ['/kelin-mode setup', 'setup'],
  ['请执行 kelin mode setup。完成后告诉我哪些检查没通过。', 'setup'],
];

for (const [task, expectedMode] of [...baselineAndHoldoutCases, ...guardrailCases]) {
  test(`intent routing: [${expectedMode}] ${task}`, (t) => {
    assertRouteAndInit(t, task, expectedMode);
  });
}

test('init rejects explicit invalid, setup, or missing --mode values with exit 2', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'kelin-init-invalid-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const args of [['init', '--mode', 'setup'], ['init', '--mode', 'invalid'], ['init', '--mode']]) {
    const res = runMode(root, ...args);
    assert.equal(res.status, 2, `expected exit 2 for ${args.join(' ')}`);
  }
  assert.deepEqual(readdirSync(root), []);
});

test('init honors explicit legal --mode override for ambiguous multi-clause requests', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'kelin-init-override-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const res = runMode(root, 'init', '--mode', 'fix', '--task', 'Explain why the parser fails and then fix the bug.');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(JSON.parse(res.stdout).mode, 'fix');
  assert.equal(JSON.parse(readFileSync(join(root, '.kelin/state.json'), 'utf8')).mode, 'fix');
});

test('mode-route-intent.mjs remains classified as a high-risk gate file', () => {
  const rel = 'skills/kelin-mode/scripts/mode-route-intent.mjs';
  assert.equal(workflowHighRisk(rel), true);
  assert.equal(mergeLaneHighRisk(rel), true);
});
