import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const checkPlan = path.resolve(import.meta.dirname, '..', 'skills', 'kelin-plan', 'scripts', 'check-plan.mjs');
const planGate = path.resolve(import.meta.dirname, '..', 'skills', 'kelin-plan', 'scripts', 'plan-gate.mjs');
const modeScript = path.resolve(import.meta.dirname, '..', 'skills', 'kelin-mode', 'scripts', 'mode.mjs');

const run = (script, args, cwd) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });

const validPlan = [
  '# 目标',
  '把导出速度从 20s 降到 5s 内。',
  '',
  '# 验收标准',
  '- [ ] `node test/export.test.mjs` 退出 0',
  '',
  '# 方案与取舍',
  '推荐流式写入，代价是不能随机寻址。',
  '',
  '# 本期不做',
  '- 不做断点续传',
  '',
  '# 任务拆解',
  '- [ ] 单元 1：流式写入 / 依赖：无 / 验证：`node test/stream.test.mjs`',
  '- [ ] 单元 2：接导出入口 / 依赖：单元 1 / 验证：`node test/export.test.mjs`',
  '',
  '# 风险与回滚',
  '回滚：revert commit。',
].join('\n');

test('check-plan rejects empty sections, unverified tasks, and dependency cycles, and emits planHash', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-plan-test-'));
  const planFile = path.join(dir, 'plan.md');

  await writeFile(planFile, validPlan);
  const okRes = run(checkPlan, [planFile], dir);
  assert.equal(okRes.status, 0, okRes.stdout + okRes.stderr);
  const okPayload = JSON.parse(okRes.stdout);
  assert.match(okPayload.planHash, /^[a-f0-9]{64}$/);

  await writeFile(planFile, validPlan.replace('回滚：revert commit。', ''));
  const emptyRisk = run(checkPlan, [planFile], dir);
  assert.equal(emptyRisk.status, 1);
  assert.ok(JSON.parse(emptyRisk.stdout).problems.some((p) => p.includes('empty section: 风险')));

  await writeFile(
    planFile,
    validPlan.replace('单元 2：接导出入口 / 依赖：单元 1 / 验证：`node test/export.test.mjs`', '单元 2：接导出入口 / 依赖：单元 1'),
  );
  const missingTaskVerify = run(checkPlan, [planFile], dir);
  assert.equal(missingTaskVerify.status, 1);
  assert.ok(JSON.parse(missingTaskVerify.stdout).problems.some((p) => p.includes('task 2 has no verification method')));

  await writeFile(planFile, validPlan.replace('依赖：无', '依赖：单元 2'));
  const cycle = run(checkPlan, [planFile], dir);
  assert.equal(cycle.status, 1);
  assert.ok(JSON.parse(cycle.stdout).problems.some((p) => p.includes('dependency cycle')));

  await writeFile(planFile, validPlan.replace('验证：`node test/export.test.mjs`', '验证'));
  const bareLabel = run(checkPlan, [planFile], dir);
  assert.equal(bareLabel.status, 1);
  assert.ok(JSON.parse(bareLabel.stdout).problems.some((p) => p.includes('no verification method')));

  await writeFile(planFile, validPlan.replace('单元 2：接导出入口', '单元 1：重复单元'));
  const dupId = run(checkPlan, [planFile], dir);
  assert.equal(dupId.status, 1);
  assert.ok(JSON.parse(dupId.stdout).problems.some((p) => p.includes('duplicate task id')));

  await writeFile(planFile, validPlan.replace('依赖：单元 1', '依赖：单元 99'));
  const unknownDep = run(checkPlan, [planFile], dir);
  assert.equal(unknownDep.status, 1);
  assert.ok(JSON.parse(unknownDep.stdout).problems.some((p) => p.includes('unknown dependency')));
});

test('plan-gate rejects empty template lenses, missing/stale planHash, duplicate/unresolved decisions', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-gate-test-'));
  const planFile = path.join(dir, 'plan.md');
  const gateFile = path.join(dir, 'plan-gate.json');
  await writeFile(planFile, validPlan);
  const planHash = createHash('sha256').update(validPlan).digest('hex');

  const emptyGate = {
    plan: 'plan.md',
    lenses: [
      { name: 'product', reviewer: 'self', findings: [] },
      { name: 'engineering', reviewer: 'self', findings: [] },
    ],
    decisions: [],
  };
  await writeFile(gateFile, JSON.stringify(emptyGate));
  const emptyRes = run(planGate, [gateFile, '--require-resolved'], dir);
  assert.equal(emptyRes.status, 1);
  const emptyProblems = JSON.parse(emptyRes.stdout).problems.map((p) => p.code);
  assert.ok(emptyProblems.includes('empty-lens-review'));
  assert.ok(emptyProblems.includes('missing-plan-hash'));

  const validGate = {
    plan: 'plan.md',
    planHash,
    lenses: [
      { name: 'product', reviewer: 'subagent', verdict: 'approved', summary: '范围清晰', findings: [] },
      { name: 'engineering', reviewer: 'subagent', verdict: 'approved', summary: '边界明确', findings: [] },
    ],
    decisions: [
      { id: 'D1', question: '是否做断点续传', recommendation: '本期不做', status: 'rejected', resolution: '按最小范围先交付流式导出' },
    ],
  };
  await writeFile(gateFile, JSON.stringify(validGate));
  const okRes = run(planGate, [gateFile, '--require-resolved'], dir);
  assert.equal(okRes.status, 0, okRes.stdout + okRes.stderr);

  await writeFile(planFile, `${validPlan}\n- 顺便改点别的\n`);
  const staleRes = run(planGate, [gateFile, '--require-resolved'], dir);
  assert.equal(staleRes.status, 1);
  assert.ok(JSON.parse(staleRes.stdout).problems.some((p) => p.code === 'stale-plan-hash'));

  // Missing plan file & changes-requested verdict must fail --require-resolved
  await writeFile(gateFile, JSON.stringify({
    ...validGate,
    plan: 'deleted-plan.md',
    lenses: [
      { name: 'product', reviewer: 'self', verdict: 'changes-requested', summary: 'needs work', findings: [] },
      { name: 'engineering', reviewer: 'subagent', verdict: 'approved', summary: '边界明确', findings: [] },
    ],
  }));
  const rejectedRes = run(planGate, [gateFile, '--require-resolved'], dir);
  assert.equal(rejectedRes.status, 1);
  const codes = JSON.parse(rejectedRes.stdout).problems.map((p) => p.code);
  assert.ok(codes.includes('missing-plan'));
  assert.ok(codes.includes('lens-not-approved'));
});

test('mode.mjs design phase enforces check-plan and plan-gate when structured artifacts exist', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-mode-plan-'));
  execFileSync(process.execPath, [modeScript, 'init', '--mode', 'feature', '--root', dir]);
  execFileSync(process.execPath, [modeScript, 'advance', '--root', dir]);
  await mkdir(path.join(dir, '.kelin'), { recursive: true });
  await writeFile(path.join(dir, '.kelin', 'scope.md'), 'src/export.mjs\n');
  execFileSync(process.execPath, [modeScript, 'advance', '--root', dir]);

  await writeFile(path.join(dir, '.kelin', 'plan.md'), '# 目标\n加速导出\n');
  const badPlanAdv = run(modeScript, ['advance', '--root', dir], dir);
  assert.equal(badPlanAdv.status, 1);
  assert.match(badPlanAdv.stdout, /plan\.md/);

  await writeFile(path.join(dir, '.kelin', 'plan.md'), validPlan);
  const planHash = createHash('sha256').update(validPlan).digest('hex');
  await writeFile(path.join(dir, '.kelin', 'plan-gate.json'), JSON.stringify({
    plan: 'plan.md',
    planHash: '0'.repeat(64),
    lenses: [
      { name: 'product', reviewer: 'self', verdict: 'approved', summary: 'ok', findings: [] },
      { name: 'engineering', reviewer: 'self', verdict: 'approved', summary: 'ok', findings: [] },
    ],
    decisions: [],
  }));
  const badGateAdv = run(modeScript, ['advance', '--root', dir], dir);
  assert.equal(badGateAdv.status, 1);
  assert.match(badGateAdv.stdout, /stale-plan-hash/);

  await writeFile(path.join(dir, '.kelin', 'plan-gate.json'), JSON.stringify({
    plan: 'plan.md',
    planHash,
    lenses: [
      { name: 'product', reviewer: 'self', verdict: 'approved', summary: 'ok', findings: [] },
      { name: 'engineering', reviewer: 'self', verdict: 'approved', summary: 'ok', findings: [] },
    ],
    decisions: [],
  }));
  const selfAdv = run(modeScript, ['advance', '--root', dir], dir);
  assert.equal(selfAdv.status, 1);
  assert.match(selfAdv.stdout, /independent/);

  const review = {
    planHash,
    lenses: [
      { name: 'product', reviewer: 'codex', verdict: 'approved', summary: 'scope ok', findings: [] },
      { name: 'engineering', reviewer: 'codex', verdict: 'changes-requested', summary: 'minor', findings: [
        { severity: 'P2', summary: 'Improve the progress text' }, { severity: 'P3', summary: 'Rename the test' },
      ] },
    ],
    decisions: [],
  };
  await writeFile(path.join(dir, '.kelin', 'plan-gate.json'), JSON.stringify(review));
  const goodAdv = run(modeScript, ['advance', '--root', dir], dir);
  assert.equal(goodAdv.status, 0, goodAdv.stdout + goodAdv.stderr);
});

test('plan review cannot approve open blockers, failed reviews or malformed findings', async () => {
  const { validatePlanGate } = await import(pathToFileURL(planGate).href);
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-findings-'));
  const planFile = path.join(dir, 'plan.md');
  await writeFile(planFile, validPlan);
  const lens = { reviewer: 'subagent', summary: 'checked', verdict: 'approved', findings: [] };
  const check = (patch) => validatePlanGate({
    planHash: createHash('sha256').update(validPlan).digest('hex'),
    lenses: [{ ...lens, name: 'product' }, { ...lens, name: 'engineering', ...patch }],
    decisions: [],
  }, { planFile, requireResolved: true });
  for (const severity of ['P0', 'P1']) {
    const issue = { severity, trigger: 'cancel export', impact: 'all files lost', evidence: 'plan.md:15' };
    assert.ok(check({ findings: [issue, { severity: 'P2' }] }).problems.some((p) => p.code === 'blocking-finding'));
    assert.equal(check({ findings: [{ severity }] }).ok, false);
  }
  for (const findings of [[null], ['P1'], [{ severity: 'unknown' }]]) assert.equal(check({ findings }).ok, false);
  assert.equal(check({ verdict: 'failed', findings: [{ severity: 'P3' }] }).ok, false);
  assert.equal(check({ reviewer: 'self' }).ok, false);
  assert.equal(check({ reviewer: 'antigravity', findings: [{ severity: 'P2' }] }).ok, true);
});

test('check-plan ignores fenced code blocks, rejects empty checkboxes and bare backticks, and plan-gate rejects malformed schemas', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-plan-hardening-'));
  const planFile = path.join(dir, 'plan.md');
  const gateFile = path.join(dir, 'plan-gate.json');

  const fencedSpoof = [
    '# 目标',
    '真实目标。',
    '',
    '# 验收标准',
    '- [ ] `node -e "process.exit(0)"` 通过',
    '',
    '```markdown',
    '# 方案与取舍',
    '假方案',
    '# 本期不做',
    '- 假范围',
    '# 任务拆解',
    '- [ ] 单元 1 / 验证：`true`',
    '# 风险与回滚',
    '假风险',
    '```',
  ].join('\n');
  await writeFile(planFile, fencedSpoof);
  const fencedRes = run(checkPlan, [planFile], dir);
  assert.equal(fencedRes.status, 1);
  const fencedProblems = JSON.parse(fencedRes.stdout).problems;
  assert.ok(fencedProblems.some((p) => p.includes('missing section: 任务拆解')));

  const emptyBoxPlan = validPlan.replace('- [ ] `node test/export.test.mjs` 退出 0', '- [ ]   ');
  await writeFile(planFile, emptyBoxPlan);
  assert.equal(run(checkPlan, [planFile], dir).status, 1);

  const bareTickPlan = validPlan.replace('/ 验证：`node test/export.test.mjs`', '触及 `src/export.mjs`');
  await writeFile(planFile, bareTickPlan);
  const tickRes = run(checkPlan, [planFile], dir);
  assert.equal(tickRes.status, 1);
  assert.ok(JSON.parse(tickRes.stdout).problems.some((p) => p.includes('task 2 has no verification method')));

  await writeFile(planFile, validPlan);
  await writeFile(gateFile, '[]');
  const arrayGate = run(planGate, [gateFile], dir);
  assert.equal(arrayGate.status, 1);
  assert.ok(JSON.parse(arrayGate.stdout).problems.some((p) => p.code === 'invalid-schema'));

  await writeFile(gateFile, JSON.stringify({ plan: 'plan.md', lenses: [null, null], decisions: 'bad' }));
  const nullGate = run(planGate, [gateFile], dir);
  assert.equal(nullGate.status, 1);
  const nullCodes = JSON.parse(nullGate.stdout).problems.map((p) => p.code);
  assert.ok(nullCodes.includes('invalid-lens'));
  assert.ok(nullCodes.includes('invalid-decisions'));

  // P2-4, P2-5, P3-2: 4-backtick outer fence, multiline HTML comment, uppercase [X] task ID, and null-prototype verdict
  const nestedFencePlan = [
    '# 目标',
    '真目标',
    '',
    '# 验收标准',
    '- [ ] `node -e "process.exit(0)"` 通过',
    '',
    '````markdown',
    '# 方案与取舍',
    '```',
    '# 任务拆解',
    '- [ ] 假任务 / 验证：`true`',
    '```',
    '````',
    '<!--',
    '# 方案与取舍',
    '注释方案',
    '# 本期不做',
    '- 注释项',
    '# 风险与回滚',
    '注释风险',
    '-->',
  ].join('\n');
  await writeFile(planFile, nestedFencePlan);
  assert.equal(run(checkPlan, [planFile], dir).status, 1);

  const upperPlan = validPlan
    .replace('- [ ] 单元 1：流式写入', '- [X] 单元 1：流式写入')
    .replace('- [ ] 单元 2：接导出入口', '- [X] 单元 2：接导出入口');
  await writeFile(planFile, upperPlan);
  assert.equal(run(checkPlan, [planFile], dir).status, 0);

  const { validatePlanGate } = await import(pathToFileURL(planGate).href);
  const weirdVerdict = Object.create(null);
  const weirdRes = validatePlanGate(
    {
      plan: 'plan.md',
      lenses: [
        { name: 'product', reviewer: 'self', summary: 's', verdict: weirdVerdict, findings: [] },
        { name: 'engineering', reviewer: 'self', summary: 's', verdict: 'approved', findings: [] },
      ],
      decisions: [],
    },
    { baseDir: dir, planFile, requireResolved: true },
  );
  assert.equal(weirdRes.ok, false);
  assert.ok(weirdRes.problems.some((p) => p.code === 'lens-not-approved'));
});

test('check-plan ignores 4-space indented code blocks inside acceptance section while keeping nested list checkboxes', async () => {
  const { validatePlanMarkdown } = await import(pathToFileURL(checkPlan).href);
  const codeBlockOnlyPlan = [
    '# 目标',
    '小修验证。',
    '',
    '# 验收标准',
    '示例格式：',
    '',
    '    - [ ] `node -e "process.exit(0)"`',
    '',
    '# 下一步',
    '实施后跑单测。',
  ].join('\n');
  const rejected = validatePlanMarkdown(codeBlockOnlyPlan, 'light');
  assert.equal(rejected.ok, false);
  assert.ok(rejected.problems.some((p) => p.includes('no checkbox')));

  const nestedListPlan = [
    '# 目标',
    '小修验证。',
    '',
    '# 验收标准',
    '- 主要功能：',
    '    - [ ] `node -e "process.exit(0)"` 通过',
    '',
    '# 下一步',
    '实施后跑单测。',
  ].join('\n');
  assert.equal(validatePlanMarkdown(nestedListPlan, 'light').ok, true);
});

test('check-plan accepts English headings, bullet lists, numbered lists, and markdown tables while preserving semantic & graph gates', async () => {
  const { validatePlanMarkdown } = await import(pathToFileURL(checkPlan).href);

  // 1. English headings + bullet/numbered lists + backtick command verification
  const enBulletPlan = [
    '# Implementation Plan',
    '',
    '## Goal',
    'Reduce CSV export latency from 20s to under 5s.',
    '',
    '## Acceptance Criteria',
    '- `node --test test/export.test.mjs` exits 0',
    '- Peak memory stays below 120MB on 100k rows',
    '',
    '## Approach',
    '### Recommendation',
    'Use streaming chunked writes instead of buffering all rows in memory.',
    '',
    '## Out of Scope',
    '- Resumable downloads',
    '',
    '## Tasks',
    '1. T1: Build streaming writer (`node --test test/stream.test.mjs`)',
    '2. T2: Wire export handler, depends: T1, verify: `node --test test/export.test.mjs`',
    '',
    '## Risks & Rollback',
    '- Rollback: revert the export PR commit.',
  ].join('\n');
  const enBulletRes = validatePlanMarkdown(enBulletPlan, 'standard');
  assert.equal(enBulletRes.ok, true, JSON.stringify(enBulletRes.problems));
  assert.equal(enBulletRes.acceptanceItems, 2);
  assert.equal(enBulletRes.taskItems, 2);
  assert.match(enBulletRes.planHash, /^[a-f0-9]{64}$/);

  // 2. English light plan with plain bullets
  const enLightPlan = [
    '## Goal',
    'Fix typo in banner copy.',
    '',
    '## Acceptance',
    '1. Banner displays corrected copy in unit test',
    '',
    '## Next Steps',
    '- Edit copy file and run `npm test`',
  ].join('\n');
  const enLightRes = validatePlanMarkdown(enLightPlan, 'light');
  assert.equal(enLightRes.ok, true, JSON.stringify(enLightRes.problems));
  assert.equal(enLightRes.acceptanceItems, 1);

  // 3. Markdown tables for both acceptance and tasks (plus sub-bullet task format)
  const tablePlan = [
    '## Objective',
    'Migrate queue consumer to bounded concurrency.',
    '',
    '## Acceptance Criteria',
    '| ID | Criterion |',
    '| --- | --- |',
    '| A1 | `npm test` passes with zero unhandled rejections |',
    '| A2 | Concurrency never exceeds configured limit |',
    '',
    '## Options & Recommendation',
    'Recommend semaphore queue over unbounded Promise.all.',
    '',
    '## Non-Goals',
    '- Distributed locking across nodes',
    '',
    '## Implementation Steps',
    '| ID | Step | Depends | Verify |',
    '| --- | --- | --- | --- |',
    '| T1 | Add semaphore helper | none | `node --test test/sem.test.mjs` |',
    '| T2 | Wire consumer pool | T1 | Manual smoke + `npm test` |',
    '',
    '## Rollback',
    'Feature flag disables bounded pool immediately.',
  ].join('\n');
  const tableRes = validatePlanMarkdown(tablePlan, 'standard');
  assert.equal(tableRes.ok, true, JSON.stringify(tableRes.problems));
  assert.equal(tableRes.acceptanceItems, 2);
  assert.equal(tableRes.taskItems, 2);

  // 4. Tasks with indented depends/verify sub-bullets and grouped heading
  const subBulletPlan = [
    '## Goal',
    'Add structured retry helper.',
    '',
    '## Acceptance',
    '- Retry stops after max attempts',
    '',
    '## Design',
    'Exponential backoff with jitter.',
    '',
    '## Non-Goals',
    '- Circuit breaker',
    '',
    '## Tasks',
    '- Phase 1:',
    '  - T1: Implement backoff',
    '    - depends: none',
    '    - verify: `pytest -q tests/test_retry.py`',
    '  - T2: Wire HTTP client',
    '    - depends: T1',
    '    - verify: `pytest -q tests/test_client.py`',
    '',
    '## Risks',
    '- Tune max delay cap to avoid request starvation.',
  ].join('\n');
  const subBulletRes = validatePlanMarkdown(subBulletPlan, 'standard');
  assert.equal(subBulletRes.ok, true, JSON.stringify(subBulletRes.problems));
  assert.equal(subBulletRes.taskItems, 2);

  // 5. Strict negative checks on relaxed formats
  // Non-Goals must NEVER masquerade as Goal
  const onlyNonGoals = enBulletPlan.replace(/## Goal\n[^\n]+\n/, '');
  const noGoalRes = validatePlanMarkdown(onlyNonGoals, 'standard');
  assert.equal(noGoalRes.ok, false);
  assert.ok(noGoalRes.problems.some((p) => p.includes('missing section: 目标')));

  // Empty goal section rejected
  const emptyGoal = enBulletPlan.replace('Reduce CSV export latency from 20s to under 5s.', '');
  const emptyGoalRes = validatePlanMarkdown(emptyGoal, 'standard');
  assert.equal(emptyGoalRes.ok, false);
  assert.ok(emptyGoalRes.problems.some((p) => p.includes('empty section: 目标')));

  // Empty bullet acceptance item rejected
  const emptyAccBullet = enBulletPlan.replace('- Peak memory stays below 120MB on 100k rows', '-   ');
  assert.equal(validatePlanMarkdown(emptyAccBullet, 'standard').ok, false);

  // Empty table acceptance row rejected (ID cell alone is not a criterion)
  const emptyAccTable = tablePlan.replace('| A2 | Concurrency never exceeds configured limit |', '| A2 |   |');
  assert.equal(validatePlanMarkdown(emptyAccTable, 'standard').ok, false);

  // Plain prose acceptance with no list/table rejected
  const proseOnlyAcc = enLightPlan.replace('1. Banner displays corrected copy in unit test', 'Banner looks fine.');
  assert.equal(validatePlanMarkdown(proseOnlyAcc, 'light').ok, false);

  // Bare backtick file path or tool name without command still rejected as missing verification
  const bareFileTask = enBulletPlan.replace('(`node --test test/stream.test.mjs`)', 'touching `src/stream.mjs` and `node`');
  const bareFileRes = validatePlanMarkdown(bareFileTask, 'standard');
  assert.equal(bareFileRes.ok, false);
  assert.ok(bareFileRes.problems.some((p) => p.includes('task 1 has no verification method')));

  // Empty verify cell in table rejected
  const emptyTableVerify = tablePlan.replace('| T2 | Wire consumer pool | T1 | Manual smoke + `npm test` |', '| T2 | Wire consumer pool | T1 |   |');
  const emptyTableVerifyRes = validatePlanMarkdown(emptyTableVerify, 'standard');
  assert.equal(emptyTableVerifyRes.ok, false);
  assert.ok(emptyTableVerifyRes.problems.some((p) => p.includes('task 2 has no verification method')));

  // Unknown dependency in bullets & table rejected
  const unknownBulletDep = enBulletPlan.replace('depends: T1', 'depends: T99');
  assert.ok(validatePlanMarkdown(unknownBulletDep, 'standard').problems.some((p) => p.includes('unknown dependency t99')));
  const unknownTableDep = tablePlan.replace('| T2 | Wire consumer pool | T1 |', '| T2 | Wire consumer pool | T99 |');
  assert.ok(validatePlanMarkdown(unknownTableDep, 'standard').problems.some((p) => p.includes('unknown dependency t99')));

  // Duplicate task ID in table rejected
  const dupTableId = tablePlan.replace('| T2 | Wire consumer pool | T1 |', '| T1 | Wire consumer pool | none |');
  assert.ok(validatePlanMarkdown(dupTableId, 'standard').problems.some((p) => p.includes('duplicate task id: t1')));

  // Dependency cycle in bullets (2-node and self-cycle) and table rejected
  const bulletCycle = enBulletPlan.replace('1. T1: Build streaming writer', '1. T1: Build streaming writer, depends: T2,');
  assert.ok(validatePlanMarkdown(bulletCycle, 'standard').problems.some((p) => p.includes('dependency cycle')));
  const tableCycle = tablePlan.replace('| T1 | Add semaphore helper | none |', '| T1 | Add semaphore helper | T2 |');
  assert.ok(validatePlanMarkdown(tableCycle, 'standard').problems.some((p) => p.includes('dependency cycle')));

  // 6. Regression: backtick-wrapped task IDs preserve dep-cycle and unknown-dep checks in both bullets and tables
  const backtickBulletCycle = [
    '## Goal',
    'Verify backtick IDs.',
    '## Acceptance Criteria',
    '- `npm test` exits 0',
    '## Approach',
    'Minimal fix.',
    '## Out of Scope',
    '- Unrelated modules',
    '## Tasks',
    '1. `T1`: Build A, depends: `T2`, verify: `npm test`',
    '2. `T2`: Build B, depends: `T1`, verify: `npm test`',
    '## Risks & Rollback',
    '- Revert commit.',
  ].join('\n');
  const btCycleRes = validatePlanMarkdown(backtickBulletCycle, 'standard');
  assert.equal(btCycleRes.ok, false);
  assert.ok(btCycleRes.problems.some((p) => p.includes('dependency cycle')));

  const backtickBulletUnknown = backtickBulletCycle.replace('depends: `T2`', 'depends: none').replace('depends: `T1`', 'depends: `T99`');
  const btUnknownRes = validatePlanMarkdown(backtickBulletUnknown, 'standard');
  assert.equal(btUnknownRes.ok, false);
  assert.ok(btUnknownRes.problems.some((p) => p.includes('unknown dependency t99')));

  const backtickBulletValid = backtickBulletCycle.replace('depends: `T2`', 'depends: none');
  assert.equal(validatePlanMarkdown(backtickBulletValid, 'standard').ok, true);

  // Inline path-bearing backtick commands directly after depends (bare or parenthesized)
  const inlineSlashCmdPlan = enBulletPlan.replace(
    '2. T2: Wire export handler, depends: T1, verify: `node --test test/export.test.mjs`',
    '2. T2: Wire export handler, depends: T1 `node --test test/export.test.mjs`',
  );
  assert.equal(validatePlanMarkdown(inlineSlashCmdPlan, 'standard').ok, true);
  const parenSlashCmdPlan = enBulletPlan.replace(
    '2. T2: Wire export handler, depends: T1, verify: `node --test test/export.test.mjs`',
    '2. T2: Wire export handler, depends: T1 (`node --test test/export.test.mjs`)',
  );
  assert.equal(validatePlanMarkdown(parenSlashCmdPlan, 'standard').ok, true);

  const backtickTableUnknown = tablePlan
    .replace('| T1 | Add semaphore helper | none |', '| `T1` | Add semaphore helper | none |')
    .replace('| T2 | Wire consumer pool | T1 |', '| `T2` | Wire consumer pool | `T99` |');
  const btTableUnkRes = validatePlanMarkdown(backtickTableUnknown, 'standard');
  assert.equal(btTableUnkRes.ok, false);
  assert.ok(btTableUnkRes.problems.some((p) => p.includes('unknown dependency t99')));

  const backtickTableCycle = tablePlan
    .replace('| T1 | Add semaphore helper | none |', '| `T1` | Add semaphore helper | `T2` |')
    .replace('| T2 | Wire consumer pool | T1 |', '| `T2` | Wire consumer pool | `T1` |');
  const btTableCycRes = validatePlanMarkdown(backtickTableCycle, 'standard');
  assert.equal(btTableCycRes.ok, false);
  assert.ok(btTableCycRes.problems.some((p) => p.includes('dependency cycle')));

  // 7. Regression: leading H1 title (# Implementation Plan / # 实施计划) with intro bullets and trailing ## Next Steps do not corrupt or spoof Tasks
  const withTitleAndNextSteps = [
    '# Implementation Plan',
    '- Owner: team-a',
    '',
    '## Goal',
    'Ship feature cleanly.',
    '',
    '## Acceptance Criteria',
    '- `npm test` exits 0',
    '',
    '## Approach',
    'Keep change isolated.',
    '',
    '## Out of Scope',
    '- Refactors',
    '',
    '## Tasks',
    '- T1: Implement logic | verify: `npm test`',
    '',
    '## Risks & Rollback',
    '- Revert commit.',
    '',
    '## Next Steps',
    '- Share PR link after CI passes',
  ].join('\n');
  const titleNextRes = validatePlanMarkdown(withTitleAndNextSteps, 'standard');
  assert.equal(titleNextRes.ok, true, JSON.stringify(titleNextRes.problems));
  assert.equal(titleNextRes.taskItems, 1);

  const spoofTitleNoTasks = [
    '# 实施计划',
    '- 负责人：team-a（跑 `npm test`）',
    '',
    '## 目标',
    '只做演示。',
    '',
    '## 验收标准',
    '- `npm test` 退出 0',
    '',
    '## 方案',
    '最小改动。',
    '',
    '## 本期不做',
    '- 无关模块',
    '',
    '## 风险',
    '- 回滚 commit。',
  ].join('\n');
  const spoofTitleRes = validatePlanMarkdown(spoofTitleNoTasks, 'standard');
  assert.equal(spoofTitleRes.ok, false);
  assert.ok(spoofTitleRes.problems.some((p) => p.includes('missing section: 任务拆解')));

  // 8. mode.mjs design phase accepts English bullet plan.md + valid plan-gate.json without scope.md
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-mode-en-plan-'));
  execFileSync(process.execPath, [modeScript, 'init', '--mode', 'feature', '--root', dir]);
  execFileSync(process.execPath, [modeScript, 'advance', '--to', 'design', '--root', dir]);
  await writeFile(path.join(dir, '.kelin', 'plan.md'), enBulletPlan);
  await writeFile(path.join(dir, '.kelin', 'plan-gate.json'), JSON.stringify({
    plan: 'plan.md',
    planHash: enBulletRes.planHash,
    lenses: [
      { name: 'product', reviewer: 'codex', verdict: 'approved', summary: 'clear', findings: [] },
      { name: 'engineering', reviewer: 'codex', verdict: 'approved', summary: 'sound', findings: [] },
    ],
    decisions: [],
  }));
  const advRes = run(modeScript, ['advance', '--root', dir], dir);
  assert.equal(advRes.status, 0, advRes.stdout + advRes.stderr);
  assert.equal(JSON.parse(advRes.stdout).phase, 'build');
});

test('check-plan preserves nested parent tasks, rejects relative source paths, TBD deps, empty table tasks, and approach-heading false match', async () => {
  const { validatePlanMarkdown } = await import(pathToFileURL(checkPlan).href);

  // P1-1a: Parent checkbox task with unknown dependency is never dropped when nested checkboxes exist
  const nestedParentUnknownDep = validPlan.replace(
    '- [ ] 单元 1：流式写入 / 依赖：无 / 验证：`node test/stream.test.mjs`\n- [ ] 单元 2：接导出入口 / 依赖：单元 1 / 验证：`node test/export.test.mjs`',
    [
      '- [ ] 单元 1：流式写入 / 依赖：单元 99 / 验证：`node test/stream.test.mjs`',
      '  - [ ] 子项：实现分块 / 验证：`node test/stream.test.mjs`',
    ].join('\n'),
  );
  const npUnkRes = validatePlanMarkdown(nestedParentUnknownDep, 'standard');
  assert.equal(npUnkRes.ok, false);
  assert.equal(npUnkRes.taskItems, 2);
  assert.ok(npUnkRes.problems.some((p) => p.includes('unknown dependency 单元99')));

  // P1-1b: Nested checkbox/ID task cycle across parent and child is detected
  const nestedCycle = validPlan.replace(
    '- [ ] 单元 1：流式写入 / 依赖：无 / 验证：`node test/stream.test.mjs`\n- [ ] 单元 2：接导出入口 / 依赖：单元 1 / 验证：`node test/export.test.mjs`',
    [
      '- [ ] T1: Parent / depends: T3 / verify: `npm test`',
      '  - [ ] T2: Child / depends: T1 / verify: `npm test`',
      '- [ ] T3: Sibling / depends: T2 / verify: `npm test`',
    ].join('\n'),
  );
  const ncRes = validatePlanMarkdown(nestedCycle, 'standard');
  assert.equal(ncRes.ok, false);
  assert.equal(ncRes.taskItems, 3);
  assert.ok(ncRes.problems.some((p) => p.includes('dependency cycle')));

  // P1-1c: Parent task with metadata sub-bullets + nested child task preserves both tasks
  const mixedParentChild = validPlan.replace(
    '- [ ] 单元 1：流式写入 / 依赖：无 / 验证：`node test/stream.test.mjs`\n- [ ] 单元 2：接导出入口 / 依赖：单元 1 / 验证：`node test/export.test.mjs`',
    [
      '- T1: Build streaming core',
      '  - depends: none',
      '  - verify: `node test/stream.test.mjs`',
      '  - T2: Wire export entry',
      '    - depends: T1',
      '    - verify: `node test/export.test.mjs`',
    ].join('\n'),
  );
  const mixedRes = validatePlanMarkdown(mixedParentChild, 'standard');
  assert.equal(mixedRes.ok, true, JSON.stringify(mixedRes.problems));
  assert.equal(mixedRes.taskItems, 2);

  // P1-1d: Colon-less group header with ID child tasks does not merge sibling tasks
  const colonlessGroup = validPlan.replace(
    '- [ ] 单元 1：流式写入 / 依赖：无 / 验证：`node test/stream.test.mjs`\n- [ ] 单元 2：接导出入口 / 依赖：单元 1 / 验证：`node test/export.test.mjs`',
    [
      '- Phase 1',
      '  - T1: Build writer / verify: `node test/stream.test.mjs`',
      '  - T2: Wire handler / depends: T1 / verify: `node test/export.test.mjs`',
    ].join('\n'),
  );
  const cgRes = validatePlanMarkdown(colonlessGroup, 'standard');
  assert.equal(cgRes.ok, true, JSON.stringify(cgRes.problems));
  assert.equal(cgRes.taskItems, 2);
  const cgBadDep = colonlessGroup.replace('depends: T1', 'depends: T99');
  assert.ok(validatePlanMarkdown(cgBadDep, 'standard').problems.some((p) => p.includes('unknown dependency t99')));

  // P1-1e: Colon-less group header with plain non-ID child tasks keeps each child distinct and enforces dep/verify gates
  const colonlessPlainChildren = validPlan.replace(
    '- [ ] 单元 1：流式写入 / 依赖：无 / 验证：`node test/stream.test.mjs`\n- [ ] 单元 2：接导出入口 / 依赖：单元 1 / 验证：`node test/export.test.mjs`',
    [
      '- 第一阶段',
      '  - 流式写入 / 依赖：无 / 验证：`npm test`',
      '  - 接导出入口 / 依赖：T99 / 验证：`npm test`',
    ].join('\n'),
  );
  const cpcRes = validatePlanMarkdown(colonlessPlainChildren, 'standard');
  assert.equal(cpcRes.ok, false);
  assert.equal(cpcRes.taskItems, 2);
  assert.ok(cpcRes.problems.some((p) => p.includes('unknown dependency t99')));
  const colonlessPlainValid = colonlessPlainChildren.replace('依赖：T99', '依赖：t1');
  const cpvRes = validatePlanMarkdown(colonlessPlainValid, 'standard');
  assert.equal(cpvRes.ok, true, JSON.stringify(cpvRes.problems));
  assert.equal(cpvRes.taskItems, 2);

  // P1-1f: Colon-less group with plain non-ID children whose depends/verify are indented grandchildren
  const colonlessGrandchildMeta = validPlan.replace(
    '- [ ] 单元 1：流式写入 / 依赖：无 / 验证：`node test/stream.test.mjs`\n- [ ] 单元 2：接导出入口 / 依赖：单元 1 / 验证：`node test/export.test.mjs`',
    [
      '- Phase 1',
      '  - Build writer',
      '    - depends: none',
      '    - verify: `node test/stream.test.mjs`',
      '  - Wire handler',
      '    - depends: T99',
      '    - verify: `node test/export.test.mjs`',
    ].join('\n'),
  );
  const cgmBad = validatePlanMarkdown(colonlessGrandchildMeta, 'standard');
  assert.equal(cgmBad.ok, false);
  assert.equal(cgmBad.taskItems, 2);
  assert.ok(cgmBad.problems.some((p) => p.includes('unknown dependency t99')));
  const cgmGood = validatePlanMarkdown(colonlessGrandchildMeta.replace('depends: T99', 'depends: t1'), 'standard');
  assert.equal(cgmGood.ok, true, JSON.stringify(cgmGood.problems));
  assert.equal(cgmGood.taskItems, 2);

  // P1-2: Bare relative source/doc paths are rejected as verification commands, while shell scripts and executables with args pass
  for (const relPath of ['./src/export.mjs', './src/utils', './README.md', './src/export.mjs --dry-run']) {
    const bareRel = validPlan.replace(
      '单元 2：接导出入口 / 依赖：单元 1 / 验证：`node test/export.test.mjs`',
      `单元 2：修改 \`${relPath}\` 接导出入口 / 依赖：单元 1`,
    );
    const relRes = validatePlanMarkdown(bareRel, 'standard');
    assert.equal(relRes.ok, false, `should reject bare relative path ${relPath}`);
    assert.ok(relRes.problems.some((p) => p.includes('task 2 has no verification method')));
  }
  for (const realCmd of ['./scripts/smoke.sh', './scripts/smoke.sh --host hermes', './gradlew test', './bin/verify --all']) {
    const validRel = validPlan.replace(
      '验证：`node test/export.test.mjs`',
      `\`${realCmd}\``,
    );
    const validRelRes = validatePlanMarkdown(validRel, 'standard');
    assert.equal(validRelRes.ok, true, `should accept executable command ${realCmd}: ${JSON.stringify(validRelRes.problems)}`);
  }

  // P2-3: Unresolved dependency placeholder tokens are rejected, while placeholder verify cells stay rejected
  for (const token of ['TBD', 'TODO', '?']) {
    const badDep = validPlan.replace('依赖：单元 1', `依赖：${token}`);
    const badDepRes = validatePlanMarkdown(badDep, 'standard');
    assert.equal(badDepRes.ok, false, `should reject dep ${token}`);
    assert.ok(badDepRes.problems.some((p) => p.includes('unknown dependency')));
  }
  const tableBase = [
    '# 目标', '加速导出',
    '# 验收标准', '- [ ] `npm test` 退出 0',
    '# 方案与取舍', '流式写入',
    '# 本期不做', '- 断点续传',
    '# 任务拆解',
    '| ID | Step | Depends | Verify |',
    '| --- | --- | --- | --- |',
    '| T1 | Build writer | none | `npm test` |',
    '# 风险与回滚', 'revert commit',
  ].join('\n');
  assert.equal(validatePlanMarkdown(tableBase.replace('| `npm test` |', '| TBD |'), 'standard').ok, false);
  assert.ok(validatePlanMarkdown(tableBase.replace('| none |', '| TBD |'), 'standard').problems.some((p) => p.includes('unknown dependency tbd')));

  // P2-4: Empty description cell in table task row is caught even when ID/Owner/Depends/Verify are populated
  const emptyDescRow = tableBase.replace('| T1 | Build writer | none | `npm test` |', '| T1 |   | none | `npm test` |');
  const emptyDescRes = validatePlanMarkdown(emptyDescRow, 'standard');
  assert.equal(emptyDescRes.ok, false);
  assert.ok(emptyDescRes.problems.some((p) => p.includes('task 1 is empty')));

  const ownerMaskRow = tableBase
    .replace('| ID | Step | Depends | Verify |', '| ID | Task | Owner | Depends | Verify |')
    .replace('| --- | --- | --- | --- |', '| --- | --- | --- | --- | --- |')
    .replace('| T1 | Build writer | none | `npm test` |', '| T1 |   | alice | none | `npm test` |');
  const ownerMaskRes = validatePlanMarkdown(ownerMaskRow, 'standard');
  assert.equal(ownerMaskRes.ok, false);
  assert.ok(ownerMaskRes.problems.some((p) => p.includes('task 1 is empty')));

  // 3-column table without separate ID column still accepts populated Step column and rejects empty Step
  const threeColTable = tableBase
    .replace('| ID | Step | Depends | Verify |', '| Step | Depends | Verify |')
    .replace('| --- | --- | --- | --- |', '| --- | --- | --- |')
    .replace('| T1 | Build writer | none | `npm test` |', '| T1: Build writer | none | `npm test` |');
  assert.equal(validatePlanMarkdown(threeColTable, 'standard').ok, true);
  assert.equal(validatePlanMarkdown(threeColTable.replace('| T1: Build writer |', '|   |'), 'standard').ok, false);

  // P2-5: Chinese heading # 实施方案与取舍 matches approach, not tasks
  const approachImplPlan = validPlan.replace('# 方案与取舍', '# 实施方案与取舍');
  assert.equal(validatePlanMarkdown(approachImplPlan, 'standard').ok, true);
  const noTasksOnlyImplApproach = approachImplPlan.replace(/# 任务拆解[\s\S]*?(?=# 风险与回滚)/, '');
  const noTasksRes = validatePlanMarkdown(noTasksOnlyImplApproach, 'standard');
  assert.equal(noTasksRes.ok, false);
  assert.ok(noTasksRes.problems.some((p) => p.includes('missing section: 任务拆解')));
});
