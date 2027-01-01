import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

for (const [mode, tasks] of Object.entries({
  investigate: ['评估新库能否替代旧库', '研究这些依赖', '怎么接入 kelin？', '解释 kelin mode setup 报错', '做检索但先别改', '只读分析一键接入的影响', 'How can we implement search?', '能不能加入工作流？'],
  setup: ['请为仓库接入 kelin', 'kelin mode setup', 'setup', 'Set up kelin-stack for our repository.', 'Please setup kelin-stack in my project', 'setup kelin-stack'],
  feature: ['给只读用户新增导航', '实现只读视图，不改文件格式', '调研后再实现搜索', 'add a read-only widget', '新增 setup 页面'],
  fix: ['修复只读账户无法查看的问题', '先排查再修复缓存'],
  audit: ['只审不改', 'review only'], prototype: ['做个原型'], babysit: ['盯 PR'],
})) for (const task of tasks.concat(({
  investigate:['Read-only inspection of the login fix','Please do a read only check of the cache fix','只读核查登录修复','How should we implement sync?',
    'Conduct a thorough read-only check of the parser fix', '请独立只读核查索引修复', 'How can we optimize parsing?', '如何修 bug？',
    'Why is parsing slow? Do not optimize it.', '为什么卡顿？不要优化索引', 'How to set up kelin-stack in our repo?'],
  fix:['Why does login fail? Please fix it.', '为什么登录失败？请修复它。','How does this work; then fix the bug', '怎么触发的？请修 BUG'],
  setup:['setup this project','Please setup this repo','Set up the repository.'],
  feature:['Add a read-only inspection panel','Build a setup page', 'Build a kelin-stack setup page',
    'How can we reduce latency? Please optimize indexing.', '如何降低延迟？优化索引。'],
})[mode] ?? [])) test(task, () => {
  const root = mkdtempSync(join(tmpdir(), 'intent-'));
  const run = (...args) => spawnSync(process.execPath, ['skills/kelin-mode/scripts/mode.mjs'].concat(args, '--root', root), { encoding: 'utf8' });
  const route = JSON.parse(run('route', '--task', task).stdout);
  assert.deepEqual([route.mode, route.playbook, route.readOnly], [mode, mode, ['audit','investigate'].includes(mode)]);
  if (route.readOnly) assert.equal(route.setupArgs, undefined);
  if (mode === 'setup') assert.deepEqual(route.nextArgs, ['setup', '--root', root]);
  assert.ok(!route.nextArgs?.includes('--apply'));
  for (const invalid of ['setup','invalid']) assert.equal(run('init','--mode',invalid).status, 2);
  assert.deepEqual(readdirSync(root), []);
  assert.equal(JSON.parse(run('init','--task',task).stdout).mode, mode);
  if (mode === 'setup') assert.deepEqual(readdirSync(root), []);
  else assert.equal(JSON.parse(readFileSync(join(root,'.kelin/state.json'))).mode, mode);
});

for (const [task, mode] of [
  ['Please verify the retry fix through read-only inspection.', 'investigate'],
  ['Check the queue patch by read only verification.', 'investigate'],
  ['Create a read-only inspection dashboard.', 'feature'],
  ['Why is rendering slow? Please explain how to optimize it.', 'investigate'],
  ['Explain how we can fix the queue.', 'investigate'],
  ['Why is rendering slow? Optimize it.', 'feature'],
  ['Why does rendering fail? Please fix it.', 'fix'],
  ['Explain how to optimize rendering and then optimize it.', 'feature'],
  ['Explain the delay and optimize rendering.', 'feature'],
  ['Why is decoding slow? Describe how to optimize the decoder.', 'investigate'],
  ['Could you briefly outline how to fix the decoder?', 'investigate'],
  ['为什么解码慢？请说明如何优化解码器。', 'investigate'],
  ['麻烦详细讲讲怎样优化解码流程，为什么耗时？', 'investigate'],
  ['Why is decoding slow? Validate the decoder fix.', 'investigate'],
  ['Why is decoding slow? Please do not optimize the decoder.', 'investigate'],
  ['为什么解码慢？先别优化解码器。', 'investigate'],
  ['Why is decoding slow? Could you please optimize the decoder?', 'feature'],
  ['为什么解码慢？请直接优化解码器。', 'feature'],
  ['Outline the cause and fix the decoder.', 'fix'],
  ['先说明如何修复解码器再修复它。', 'fix'],
  ['Optimize decoding first, then describe how it works.', 'feature'],
  ['先解释瓶颈并优化解码器。', 'feature'],
  ['为什么解码慢？请优化解码器，但不要改代码。', 'investigate'],
]) test(`request scope: ${task}`, () => {
  const root = mkdtempSync(join(tmpdir(), 'scope-'));
  const run = command => {
    const result = spawnSync(process.execPath, ['skills/kelin-mode/scripts/mode.mjs', command, '--task', task, '--root', root], { encoding: 'utf8' });
    assert.equal(result.status, 0);
    return JSON.parse(result.stdout);
  };
  const route = run('route');
  assert.deepEqual(readdirSync(root), []);
  const init = run('init');
  const state = JSON.parse(readFileSync(join(root, '.kelin/state.json')));
  const readOnly = mode === 'investigate';
  assert.deepEqual([route.mode, route.playbook, route.readOnly, init.mode, state.mode], [mode, mode, readOnly, mode, mode]);
  if (readOnly) {
    assert.equal(route.setupArgs, undefined);
    assert.ok(!route.nextArgs?.includes('--apply'));
  }
});
