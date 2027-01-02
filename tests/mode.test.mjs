import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { computeBudget } from '../skills/kelin-mode/scripts/budget.mjs';

const script = path.resolve(import.meta.dirname, '..', 'skills', 'kelin-mode', 'scripts', 'mode.mjs');
const budgetScript = path.resolve(import.meta.dirname, '..', 'skills', 'kelin-mode', 'scripts', 'budget.mjs');
const runAcceptance = path.resolve(import.meta.dirname, '..', 'skills', 'kelin-verify', 'scripts', 'run-acceptance.mjs');

const validGoal = [
  '# 目标',
  '实现功能并通过验收。',
  '',
  '# 完成条件',
  '- [ ] `node -e "process.exit(0)"` 退出 0',
  '',
  '# 约束',
  '- 不破坏既有接口。',
  '',
  '# 检查点',
  '- 设计评审与单测通过。',
].join('\n');

const validStandardPlan = [
  '# 目标',
  '实现功能并通过验收。',
  '',
  '# 验收标准',
  '- [ ] `node -e "process.exit(0)"` 退出 0',
  '',
  '# 方案与取舍',
  '推荐最小切片方案。',
  '',
  '# 本期不做',
  '- 不改无关模块',
  '',
  '# 任务拆解',
  '- [ ] 单元 1：实现主逻辑 / 依赖：无 / 验证：`node -e "process.exit(0)"`',
  '',
  '# 风险与回滚',
  '回滚：revert commit。',
].join('\n');

const validLightPlan = [
  '# 目标',
  '完成轻量化小改。',
  '',
  '# 验收标准',
  '- [ ] `node -e "process.exit(0)"` 退出 0',
  '',
  '# 下一步',
  '- 修改并运行验证命令',
].join('\n');

const run = (args, root) => {
  try {
    const stdout = execFileSync(process.execPath, [script, ...args, '--root', root], { encoding: 'utf8' });
    return { code: 0, stdout };
  } catch (error) {
    return { code: error.status ?? 1, stdout: `${error.stdout || ''}${error.stderr || ''}` };
  }
};

const artifact = async (root, name, body = 'x\n') => {
  await mkdir(path.join(root, '.kelin'), { recursive: true });
  await writeFile(path.join(root, '.kelin', name), body);
};

const writeReviewedPlan = async (root, plan) => {
  await artifact(root, 'plan.md', plan);
  await artifact(root, 'plan-gate.json', JSON.stringify({
    planHash: createHash('sha256').update(plan).digest('hex'),
    lenses: ['product', 'engineering'].map((name) => ({
      name, reviewer: 'subagent', summary: name + ' checked', verdict: 'approved', findings: [],
    })),
    decisions: [],
  }));
};

const writeValidAcceptance = async (root) => {
  await mkdir(path.join(root, '.kelin'), { recursive: true });
  const verifyFile = path.join(root, '.kelin', 'verify.json');
  await writeFile(verifyFile, JSON.stringify({ checks: [{ id: 'c1', cmd: 'node -e "process.exit(0)"' }] }));
  const accOut = execFileSync(process.execPath, [runAcceptance, verifyFile, '--json'], { cwd: root, encoding: 'utf8' });
  await writeFile(path.join(root, '.kelin', 'acceptance.json'), accOut);
};

test('mode walks every phase and enforces real artifact gates', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'kelin-mode-'));

  assert.equal(run(['init', '--mode', 'feature'], root).code, 0);
  assert.equal(run(['advance'], root).code, 0);
  await artifact(root, 'scope.md', '   \n');
  assert.equal(run(['advance'], root).code, 1, 'empty scope.md placeholder must be blocked');

  await artifact(root, 'scope.md', '影响范围：src/a.mjs\n');
  assert.equal(run(['advance'], root).code, 0);
  assert.match(run(['status'], root).stdout, /"phase": "design"/);

  assert.equal(run(['advance'], root).code, 1);
  await artifact(root, 'plan.md', 'no headings bypass attempt\n');
  assert.equal(run(['advance'], root).code, 1, 'headingless plan.md must be blocked');
  await writeReviewedPlan(root, validStandardPlan);
  assert.equal(run(['advance'], root).code, 0, 'design must advance with plan.md + plan-gate.json without goal.md');

  // build no longer requires hollow build.md
  assert.equal(run(['advance'], root).code, 0);
  const verifyStatus = JSON.parse(run(['status'], root).stdout);
  assert.equal(verifyStatus.phase, 'verify');
  assert.ok(!verifyStatus.activeSkills.includes('kelin-health'), 'verify must not recommend kelin-health by default');
  assert.ok(!verifyStatus.checks.includes('health-check.mjs'), 'verify must not recommend health-check.mjs by default');

  await artifact(root, 'verify.json', JSON.stringify({ checks: [{ id: 'c1', cmd: 'true' }] }));
  await artifact(root, 'acceptance.json', '{"ok": true}\n');
  assert.equal(run(['advance'], root).code, 1, 'unbound {ok:true} receipt must be blocked');
  await writeValidAcceptance(root);
  assert.equal(run(['advance'], root).code, 0);

  await artifact(root, 'review.md', 'bad placeholder\n');
  assert.equal(run(['advance'], root).code, 1, 'unsubstantiated review.md must be blocked');
  await artifact(root, 'review.md', '## 审查结论\n');
  assert.equal(run(['advance'], root).code, 1, 'heading-only review.md must be blocked in non-git repos');
  await artifact(root, 'review.md', '---\nverdict: clean\n---\n审查结论：P0:0 / P1:0 无问题\n');
  assert.equal(run(['advance'], root).code, 0);
  assert.match(run(['status'], root).stdout, /"phase": "refine"/);

  // refine rejects invalid acceptance, and reuses valid acceptance without requiring refine.md or mtimeMs lock
  await artifact(root, 'acceptance.json', '{"ok": false}\n');
  assert.equal(run(['advance'], root).code, 1, 'refine must reject ok:false acceptance');
  await writeValidAcceptance(root);
  await artifact(root, 'refine.md', '无代码改动笔记（晚于 acceptance.json 写入）\n');
  assert.equal(run(['advance'], root).code, 0, 'refine must reuse valid acceptance when code is unchanged');
  assert.match(run(['status'], root).stdout, /"phase": "ship"/);

  // ship and reflect advance cleanly without requiring hollow ship.md or reflect.md
  assert.equal(run(['advance'], root).code, 0);
  assert.match(run(['status'], root).stdout, /"phase": "reflect"/);

  assert.equal(run(['advance'], root).code, 0);
  assert.match(run(['status'], root).stdout, /"phase": "done"/);
  assert.equal(run(['advance'], root).code, 1);

  const state = JSON.parse(await readFile(path.join(root, '.kelin', 'state.json'), 'utf8'));
  assert.equal(state.history.length, 10);
});

test('legacy mode requires a feature map instead of scope', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'kelin-mode-legacy-'));
  await mkdir(path.join(root, 'src'), { recursive: true });
  await writeFile(path.join(root, 'src', 'a.mjs'), 'export const a = 1;\n');
  assert.equal(run(['init', '--mode', 'legacy'], root).code, 0);
  assert.equal(run(['advance'], root).code, 0);
  await artifact(root, 'scope.md');
  assert.equal(run(['advance'], root).code, 1);
  await artifact(root, 'feature-map.json', '{"modules":[{"id":"core"}]}\n');
  assert.equal(run(['advance'], root).code, 1);
  await artifact(
    root,
    'feature-map.json',
    JSON.stringify({ roots: ['src'], owners: [{ pattern: 'src/**', feature: 'core', verify: 'node --test' }], nonRuntime: [] }),
  );
  assert.equal(run(['advance'], root).code, 0);
});

test('every design requires independent plan review before build', async (t) => {
  for (const mode of ['fix', 'feature', 'legacy']) {
    await t.test(mode, async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'kelin-design-'));
      assert.equal(run(['init', '--mode', mode], root).code, 0);
      assert.equal(run(['advance'], root).code, 0);
      if (mode === 'legacy') {
        await mkdir(path.join(root, 'src'));
        await writeFile(path.join(root, 'src', 'a.mjs'), 'export const a = 1;');
        await artifact(root, 'feature-map.json', JSON.stringify({
          roots: ['src'], owners: [{ pattern: 'src/**', feature: 'core', verify: 'node --test' }], nonRuntime: [],
        }));
      } else {
        await artifact(root, 'scope.md', 'src/a.mjs');
      }
      assert.equal(run(['advance'], root).code, 0);
      await artifact(root, 'goal.md', validGoal);
      await artifact(root, 'plan.md', validStandardPlan);
      const missing = run(['advance'], root);
      assert.equal(missing.code, 1, missing.stdout);
      assert.match(missing.stdout, /plan-gate\.json/);
      const status = JSON.parse(run(['status'], root).stdout);
      assert.equal(status.phase, 'design');
      assert.ok(status.required.some((item) => item.file === 'plan-gate.json' && !item.exists));
      assert.ok(status.activeSkills.includes('kelin-delegate'));
      await writeReviewedPlan(root, validStandardPlan);
      assert.equal(JSON.parse(run(['advance'], root).stdout).phase, 'build');
    });
  }
});

test('light mode runs 4-phase fast path for single-file low-risk edits without goal/plan/diary files', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'kelin-mode-light-'));
  assert.equal(run(['init', '--mode', 'light'], root).code, 0);
  assert.equal(run(['advance'], root).code, 0);
  assert.match(run(['status'], root).stdout, /"phase": "build"/);
  assert.equal(run(['advance'], root).code, 0);
  assert.match(run(['status'], root).stdout, /"phase": "verify"/);
  await writeValidAcceptance(root);
  assert.equal(run(['advance'], root).code, 0);
  assert.match(run(['status'], root).stdout, /"phase": "done"/);
  const state = JSON.parse(await readFile(path.join(root, '.kelin', 'state.json'), 'utf8'));
  assert.equal(state.history.length, 4);
});

test('init rejects a second run and an unknown mode', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'kelin-mode-'));
  assert.equal(run(['init', '--mode', 'feature'], root).code, 0);
  assert.equal(run(['init', '--mode', 'feature'], root).code, 1);
  const other = await mkdtemp(path.join(tmpdir(), 'kelin-mode-'));
  assert.equal(run(['init', '--mode', 'nope'], other).code, 2);
});

test('rewind moves one phase back and records the reason', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'kelin-mode-rewind-'));
  assert.equal(run(['init', '--mode', 'feature'], root).code, 0);
  assert.equal(run(['advance'], root).code, 0);
  assert.match(run(['status'], root).stdout, /"phase": "map"/);
  assert.equal(run(['rewind'], root).code, 2);
  assert.equal(run(['rewind', '--reason', 'recheck scope'], root).code, 0);
  assert.match(run(['status'], root).stdout, /"phase": "intake"/);
  const state = JSON.parse(await readFile(path.join(root, '.kelin', 'state.json'), 'utf8'));
  assert.equal(state.history.at(-1).rewind, 'recheck scope');
});

test('audit mode follows read-only track and enforces coverage declaration', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'kelin-mode-audit-'));
  await mkdir(path.join(root, 'src'), { recursive: true });
  await writeFile(path.join(root, 'src', 'a.mjs'), 'export const a = 1;\n');
  assert.equal(run(['init', '--mode', 'audit'], root).code, 0);
  assert.equal(run(['advance'], root).code, 0);
  assert.match(run(['status'], root).stdout, /"phase": "map"/);
  await artifact(root, 'feature-map.json', '{}\n');
  assert.equal(run(['advance'], root).code, 1);
  await artifact(
    root,
    'feature-map.json',
    JSON.stringify({ roots: ['src'], owners: [{ pattern: 'src/**', feature: 'core', verify: 'node --test' }], nonRuntime: [] }),
  );
  assert.equal(run(['advance'], root).code, 0);
  assert.match(run(['status'], root).stdout, /"phase": "audit"/);

  await artifact(root, 'audit.md', '# Bad audit\n');
  assert.equal(run(['advance'], root).code, 1, 'audit without coverage declaration must be blocked');

  await artifact(
    root,
    'audit.md',
    '# Audit\n\n## 覆盖声明\n| 面 | 状态 | 范围 |\n| --- | --- | --- |\n| 正确性 | 已审 | src/a.mjs |\n',
  );
  assert.equal(run(['advance'], root).code, 0);
  assert.match(run(['status'], root).stdout, /"phase": "reflect"/);
  await artifact(root, 'reflect.md');
  assert.equal(run(['advance'], root).code, 0);
  assert.match(run(['status'], root).stdout, /"phase": "done"/);
});

test('mode verify rejects stale acceptance receipts when verify.json or worktree changes', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'kelin-mode-stale-'));
  const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  git(['init', '-q']);
  git(['config', 'user.email', 'm@example.invalid']);
  git(['config', 'user.name', 'm']);
  await writeFile(path.join(root, '.gitignore'), '.kelin/\n');
  await writeFile(path.join(root, 'app.mjs'), 'export const x = 1;\n');
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);

  assert.equal(run(['init', '--mode', 'light'], root).code, 0);
  assert.equal(run(['advance'], root).code, 0);
  assert.equal(run(['advance'], root).code, 0);

  const runAcc = path.resolve(import.meta.dirname, '..', 'skills', 'kelin-verify', 'scripts', 'run-acceptance.mjs');
  const specFile = path.join(root, '.kelin', 'verify.json');
  await writeFile(specFile, JSON.stringify({ checks: [{ id: 'c1', cmd: 'node -e "process.exit(0)"' }] }));
  const accOut = execFileSync(process.execPath, [runAcc, specFile, '--json'], { cwd: root, encoding: 'utf8' });
  await writeFile(path.join(root, '.kelin', 'acceptance.json'), accOut);

  await writeFile(path.join(root, 'app.mjs'), 'export const x = 2;\n');
  const staleTree = run(['advance'], root);
  assert.equal(staleTree.code, 1);
  assert.match(staleTree.stdout, /worktree changed/);

  await writeFile(path.join(root, 'app.mjs'), 'export const x = 1;\n');
  await writeFile(specFile, JSON.stringify({ checks: [{ id: 'c1', cmd: 'node -e "process.exit(0)"' }, { id: 'c2', cmd: 'true' }] }));
  const staleSpec = run(['advance'], root);
  assert.equal(staleSpec.code, 1);
  assert.match(staleSpec.stdout, /verify\.json changed/);
});

test('mode emits phase activeSkills/humanSummary, archives all done artifacts into run dir, and migrates legacy audit states', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'kelin-mode-archive-'));
  const initRes = run(['init', '--mode', 'light'], root);
  assert.equal(initRes.code, 0, initRes.stdout);
  const initJson = JSON.parse(initRes.stdout);
  assert.ok(Array.isArray(initJson.activeSkills) && initJson.activeSkills.includes('kelin-agents'));
  assert.ok(initJson.humanSummary.length > 0);

  assert.equal(run(['advance'], root).code, 0);
  await artifact(root, 'goal.md', validGoal);
  await writeReviewedPlan(root, validLightPlan);
  assert.equal(run(['advance'], root).code, 0);
  await writeValidAcceptance(root);
  assert.equal(run(['advance'], root).code, 0);
  assert.match(run(['status'], root).stdout, /"phase": "done"/);

  const nextRun = run(['init', '--task', '修复登录页 500 报错'], root);
  assert.equal(nextRun.code, 0, nextRun.stdout);
  const nextJson = JSON.parse(nextRun.stdout);
  assert.equal(nextJson.mode, 'fix');
  assert.equal(nextJson.phase, 'intake');
  assert.match(nextJson.archived, /\.kelin\/history\//);
  const historyDirs = readdirSync(path.join(root, '.kelin', 'history'));
  assert.equal(historyDirs.length, 1);
  assert.match(historyDirs[0], /-light$/);
  const archivedDir = path.join(root, '.kelin', 'history', historyDirs[0]);
  assert.equal(existsSync(path.join(archivedDir, 'state.json')), true);
  assert.equal(existsSync(path.join(archivedDir, 'goal.md')), true);
  assert.equal(existsSync(path.join(root, '.kelin', 'goal.md')), false, 'old run artifacts must be moved out');

  // Legacy audit state at old 10-phase phase migrates onto current audit orbit cleanly
  const migDir = await mkdtemp(path.join(tmpdir(), 'kelin-mode-migrate-'));
  await artifact(migDir, 'state.json', JSON.stringify({ mode: 'audit', phase: 'build', history: [] }));
  const migStatus = JSON.parse(run(['status'], migDir).stdout);
  assert.equal(migStatus.phase, 'audit');
});

test('mode route classifies tasks, companions, needsGrill, needsSetup and active resume', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'kelin-mode-route-'));
  const route = (task) => JSON.parse(run(['route', '--task', task], root).stdout);

  assert.equal(route('kelin mode setup').mode, 'setup');
  assert.equal(route('kelin mode setup').needsSetup, true);
  assert.equal(route('只审不改全仓体检').mode, 'audit');
  assert.equal(route('老仓库重构迁移').mode, 'legacy');
  assert.equal(route('修复支付报错 500').mode, 'fix');
  assert.equal(route('改个文案 typo').mode, 'light');

  const rich = route('做个带权限、上传、导出和列表的报价前端页面，顺便测下性能');
  assert.equal(rich.mode, 'feature');
  for (const skill of ['kelin-product', 'kelin-ui', 'kelin-benchmark']) {
    assert.ok(rich.companionSkills.includes(skill), `missing companion ${skill}`);
  }

  const vague = route('加个功能');
  assert.equal(vague.needsGrill, true);
  assert.ok(vague.companionSkills.includes('kelin-grill'));

  assert.equal(run(['init', '--mode', 'fix'], root).code, 0);
  assert.equal(run(['advance'], root).code, 0);
  const resumed = route('继续');
  assert.equal(resumed.mode, 'fix');
  assert.equal(resumed.resume.phase, 'map');
});

test('mode setup previews read-only, applies idempotently and supports --with-verify-app', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'kelin-mode-setup-'));
  await writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'starter-app', scripts: { dev: 'next dev' }, dependencies: { next: '1', react: '1' } }, null, 2),
  );
  await mkdir(path.join(root, 'app'), { recursive: true });
  await writeFile(path.join(root, 'app', 'page.tsx'), 'export default function Page() { return null; }\n');

  const preview = run(['setup', '--host', 'antigravity', '--with-verify-app'], root);
  assert.equal(preview.code, 0, preview.stdout);
  const previewJson = JSON.parse(preview.stdout);
  assert.equal(previewJson.applied, false);
  assert.ok(previewJson.actions.length >= 3);
  assert.match(previewJson.applyCommand || '', /--with-verify-app/);
  assert.match(previewJson.applyCommand || '', new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.equal(existsSync(path.join(root, 'AGENTS.md')), false);
  assert.equal(existsSync(path.join(root, 'kelin-policy.json')), false);

  const applied = run(['setup', '--host', 'antigravity', '--apply', '--with-verify-app'], root);
  assert.equal(applied.code, 0, applied.stdout);
  const appliedJson = JSON.parse(applied.stdout);
  assert.equal(appliedJson.applied, true);
  assert.match(await readFile(path.join(root, 'AGENTS.md'), 'utf8'), /<!-- kelin:workflow:start -->/);
  const gi = await readFile(path.join(root, '.gitignore'), 'utf8');
  assert.match(gi, /^\.kelin\/\*$/m);
  assert.match(gi, /^!\.kelin\/ci\/$/m);
  assert.equal(existsSync(path.join(root, 'kelin-policy.json')), true);
  assert.equal(readdirSync(path.join(root, '.agents', 'skills')).some((n) => n.startsWith('verify-starter-app')), true);

  const second = JSON.parse(run(['setup', '--host', 'antigravity', '--apply'], root).stdout);
  assert.equal(second.actions.length, 0);
  assert.equal(second.checks.find((c) => c.id === 'review-policy')?.status, 'optional');

  const rpPreview = JSON.parse(run(['setup', '--host', 'antigravity', '--with-review-policy'], root).stdout);
  assert.equal(rpPreview.checks.find((c) => c.id === 'review-policy')?.status, 'missing');
  assert.match(rpPreview.applyCommand || '', /--with-review-policy/);
  assert.equal(existsSync(path.join(root, 'REVIEW.md')), false);

  const rpApplied = JSON.parse(run(['setup', '--host', 'antigravity', '--apply', '--with-review-policy'], root).stdout);
  assert.equal(rpApplied.checks.find((c) => c.id === 'review-policy')?.status, 'applied');
  assert.match(await readFile(path.join(root, 'REVIEW.md'), 'utf8'), /可达 ≠ 有后果/);

  const rpReady = JSON.parse(run(['setup', '--host', 'antigravity', '--with-review-policy'], root).stdout);
  assert.equal(rpReady.checks.find((c) => c.id === 'review-policy')?.status, 'ready');
  assert.equal(rpReady.actions.length, 0);

  // Dormant safety mode surfaces copyable enable command without modifying ~/.kelin/safety.mode
  const isoHome = await mkdtemp(path.join(tmpdir(), 'kelin-setup-home-'));
  const expectedEnable = 'mkdir -p ~/.kelin && echo relaxed > ~/.kelin/safety.mode';
  const envOff = { ...process.env, HOME: isoHome };
  delete envOff.KELIN_SAFETY;
  const offJson = JSON.parse(execFileSync(process.execPath, [script, 'setup', '--host', 'antigravity', '--root', root], { encoding: 'utf8', env: envOff }));
  const offSafety = offJson.checks.find((c) => c.id === 'safety');
  assert.equal(offSafety?.status, 'off');
  assert.equal(offSafety?.enableCommand, expectedEnable);
  assert.ok(offSafety?.detail.includes(expectedEnable));
  assert.ok(offSafety?.detail.includes('relaxed 拦灾难级、放行普通高危'));
  assert.ok(offJson.nextSteps.some((step) => step.includes(expectedEnable)));
  assert.equal(existsSync(path.join(isoHome, '.kelin', 'safety.mode')), false);

  await mkdir(path.join(isoHome, '.kelin'), { recursive: true });
  await writeFile(path.join(isoHome, '.kelin', 'safety.mode'), 'relaxed\n');
  const onJson = JSON.parse(execFileSync(process.execPath, [script, 'setup', '--host', 'antigravity', '--root', root], { encoding: 'utf8', env: envOff }));
  const onSafety = onJson.checks.find((c) => c.id === 'safety');
  assert.equal(onSafety?.status, 'relaxed');
  assert.equal(onSafety?.enableCommand, undefined);
  assert.equal(onJson.nextSteps.some((step) => step.includes(expectedEnable)), false);

  const envExplicitOff = { ...envOff, KELIN_SAFETY: 'off' };
  const expectedEnvOffEnable = `unset KELIN_SAFETY && ${expectedEnable}`;
  const envOffJson = JSON.parse(execFileSync(process.execPath, [script, 'setup', '--host', 'antigravity', '--root', root], { encoding: 'utf8', env: envExplicitOff }));
  const envOffSafety = envOffJson.checks.find((c) => c.id === 'safety');
  assert.equal(envOffSafety?.status, 'off');
  assert.equal(envOffSafety?.enableCommand, expectedEnvOffEnable);
  assert.ok(envOffJson.nextSteps.some((step) => step.includes(expectedEnvOffEnable)));

  // In-repo REVIEW.md symlink must not break default setup; dangling outside symlink fails before any writes
  const linkRepo = await mkdtemp(path.join(tmpdir(), 'kelin-mode-rplink-'));
  await mkdir(path.join(linkRepo, 'docs'), { recursive: true });
  await writeFile(path.join(linkRepo, 'docs', 'review-contract.md'), '# REVIEW\n');
  await symlink(path.join(linkRepo, 'docs', 'review-contract.md'), path.join(linkRepo, 'REVIEW.md'));
  const linkSetup = run(['setup', '--host', 'antigravity', '--apply'], linkRepo);
  assert.equal(linkSetup.code, 0, linkSetup.stdout);
  assert.equal(JSON.parse(linkSetup.stdout).checks.find((c) => c.id === 'review-policy')?.status, 'ready');

  const danglingRepo = await mkdtemp(path.join(tmpdir(), 'kelin-mode-rpdangle-'));
  await symlink('/tmp/nonexistent-kelin-outside-review.md', path.join(danglingRepo, 'REVIEW.md'));
  const danglingSetup = run(['setup', '--host', 'antigravity', '--apply', '--with-review-policy'], danglingRepo);
  assert.equal(danglingSetup.code, 2);
  assert.equal(existsSync(path.join(danglingRepo, 'AGENTS.md')), false, 'pre-write check must fail before creating AGENTS.md');

  // Invalid policy JSON must fail setup instead of reporting ready
  await writeFile(path.join(root, 'kelin-policy.json'), '{broken');
  const badPolicy = run(['setup', '--host', 'antigravity'], root);
  assert.equal(badPolicy.code, 2);

  // Symlink .gitignore outside project must be refused
  const symRoot = await mkdtemp(path.join(tmpdir(), 'kelin-mode-sym-'));
  const outside = await mkdtemp(path.join(tmpdir(), 'kelin-outside-gi-'));
  const targetGi = path.join(outside, 'secret.txt');
  await writeFile(targetGi, 'keep\n');
  await symlink(targetGi, path.join(symRoot, '.gitignore'));
  assert.equal(run(['setup', '--host', 'antigravity', '--apply'], symRoot).code, 2);
  assert.equal(await readFile(targetGi, 'utf8'), 'keep\n');
});

test('mode hardening: POSIX quoting, history symlink check, /.kelin migration, P0/P1 review gate, --cross-module plan-gate, read-only status/route', async () => {
  const reviewCheckScript = path.resolve(import.meta.dirname, '..', 'skills', 'kelin-review', 'scripts', 'review-check.mjs');

  // P1-9: POSIX single quoting with $ and spaces + applyArgs/nextArgs
  const weirdParent = await mkdtemp(path.join(tmpdir(), 'kelin-quote-'));
  const weirdRoot = path.join(weirdParent, 'proj $HOME name');
  await mkdir(weirdRoot, { recursive: true });
  const routed = JSON.parse(run(['route', '--task', '加个权限表单'], weirdRoot).stdout);
  assert.ok(Array.isArray(routed.nextArgs));
  assert.ok(routed.nextCommand.includes("'"), 'command with spaces/$ must use single quotes');
  assert.equal(routed.nextCommand.includes('"$HOME"'), false);

  const setupPrev = JSON.parse(run(['setup', '--host', 'antigravity'], weirdRoot).stdout);
  assert.ok(Array.isArray(setupPrev.applyArgs));
  assert.match(setupPrev.applyCommand, /'[^']*proj \$HOME name'/);

  // P1-10: .kelin/history symlink outside root refused before archival mkdir/write/rename
  const histSymRoot = await mkdtemp(path.join(tmpdir(), 'kelin-histsym-'));
  const histOutside = await mkdtemp(path.join(tmpdir(), 'kelin-histout-'));
  assert.equal(run(['init', '--mode', 'light'], histSymRoot).code, 0);
  await artifact(histSymRoot, 'state.json', JSON.stringify({ runId: 'r1', mode: 'light', phase: 'done', history: [] }));
  await symlink(histOutside, path.join(histSymRoot, '.kelin', 'history'));
  const archRefused = run(['init', '--mode', 'light'], histSymRoot);
  assert.equal(archRefused.code, 1);
  assert.equal(readdirSync(histOutside).length, 0);

  // P1-11: /.kelin/ migration + .git/info/exclude verification failure
  const giRepo = await mkdtemp(path.join(tmpdir(), 'kelin-gi-'));
  execFileSync('git', ['init', '-q'], { cwd: giRepo });
  await writeFile(path.join(giRepo, '.gitignore'), '/.kelin/\n');
  const giApplied = JSON.parse(run(['setup', '--host', 'codex', '--apply'], giRepo).stdout);
  assert.equal(giApplied.ok, true);
  assert.equal(execFileSync('git', ['check-ignore', '.kelin/state.json'], { cwd: giRepo, encoding: 'utf8' }).trim(), '.kelin/state.json');
  assert.throws(() => execFileSync('git', ['check-ignore', '.kelin/ci/agents-check.mjs'], { cwd: giRepo }));

  const blockedCiRepo = await mkdtemp(path.join(tmpdir(), 'kelin-gi-exclude-'));
  execFileSync('git', ['init', '-q'], { cwd: blockedCiRepo });
  await mkdir(path.join(blockedCiRepo, '.git', 'info'), { recursive: true });
  await writeFile(path.join(blockedCiRepo, '.git', 'info', 'exclude'), '.kelin/\n');
  const giErr = run(['setup', '--host', 'codex', '--apply'], blockedCiRepo);
  assert.equal(giErr.code, 2);
  assert.equal(JSON.parse(giErr.stdout).checks.find((c) => c.id === 'gitignore')?.status, 'error');

  // P1-14: --cross-module and scope.md multi-module require plan-gate.json in design
  const cmRoot = await mkdtemp(path.join(tmpdir(), 'kelin-cm-'));
  assert.equal(run(['init', '--mode', 'feature', '--cross-module'], cmRoot).code, 0);
  assert.equal(run(['advance'], cmRoot).code, 0);
  await artifact(cmRoot, 'scope.md', '影响模块：auth, billing\n');
  assert.equal(run(['advance'], cmRoot).code, 0);
  await artifact(cmRoot, 'goal.md', validGoal);
  await artifact(cmRoot, 'plan.md', validStandardPlan);
  const missingGate = run(['advance'], cmRoot);
  assert.equal(missingGate.code, 1);
  assert.match(missingGate.stdout, /plan-gate\.json/);

  // P1-12: review blocks unresolved P1 and verifies review.json reportHash in Git repos
  const revRepo = await mkdtemp(path.join(tmpdir(), 'kelin-revgate-'));
  execFileSync('git', ['init', '-q'], { cwd: revRepo });
  execFileSync('git', ['config', 'user.email', 'm@example.invalid'], { cwd: revRepo });
  execFileSync('git', ['config', 'user.name', 'm'], { cwd: revRepo });
  await writeFile(path.join(revRepo, '.gitignore'), '.kelin/*\n!.kelin/ci/\n');
  await writeFile(path.join(revRepo, 'a.mjs'), 'export const a = 1;\n');
  execFileSync('git', ['add', '-A'], { cwd: revRepo });
  execFileSync('git', ['commit', '-qm', 'base'], { cwd: revRepo });

  assert.equal(run(['init', '--mode', 'feature'], revRepo).code, 0);
  assert.equal(run(['advance'], revRepo).code, 0);
  await artifact(revRepo, 'scope.md', 'src/a.mjs\n');
  assert.equal(run(['advance'], revRepo).code, 0);
  await artifact(revRepo, 'goal.md', validGoal);
  await writeReviewedPlan(revRepo, validStandardPlan);
  assert.equal(run(['advance'], revRepo).code, 0);
  await artifact(revRepo, 'build.md', '完成\n');
  assert.equal(run(['advance'], revRepo).code, 0);
  await writeValidAcceptance(revRepo);
  assert.equal(run(['advance'], revRepo).code, 0);

  await artifact(revRepo, 'review.md', '# 审查\n- P1: a.mjs:1 空指针风险\n');
  const blockedReview = run(['advance'], revRepo);
  assert.equal(blockedReview.code, 1);
  assert.match(blockedReview.stdout, /unresolved P0\/P1/);

  // Legacy stamp over heading-only review.md must still be blocked by unified evaluateReviewReport gate
  const legacyRaw = '## 审查结论\n';
  await artifact(revRepo, 'review.md', legacyRaw);
  const { fingerprint } = JSON.parse(execFileSync(process.execPath, [reviewCheckScript, '--print'], { cwd: revRepo, encoding: 'utf8' }));
  await artifact(revRepo, 'review.json', JSON.stringify({
    fingerprint,
    verdict: 'clean',
    reportHash: createHash('sha256').update(legacyRaw).digest('hex'),
  }));
  const legacyBlocked = run(['advance'], revRepo);
  assert.equal(legacyBlocked.code, 1, 'heading-only report with matching legacy stamp must be blocked');
  assert.match(legacyBlocked.stdout, /missing-verdict/);

  await artifact(revRepo, 'review.md', '## Review\n- [x] P1: a.mjs:1 fixed\nChecked diff & auth.\nCLEAN\n');
  execFileSync(process.execPath, [reviewCheckScript, '--write'], { cwd: revRepo });
  assert.equal(run(['advance'], revRepo).code, 0, 'English CLEAN report accepted by review-check must also pass mode advance');

  // P2-4: status/route never mutate legacy audit state.json on disk; advance persists migration
  const roDir = await mkdtemp(path.join(tmpdir(), 'kelin-ro-audit-'));
  const rawLegacy = JSON.stringify({ mode: 'audit', phase: 'build', history: [] });
  await artifact(roDir, 'state.json', rawLegacy);
  const stRes = JSON.parse(run(['status'], roDir).stdout);
  assert.equal(stRes.phase, 'audit');
  const rtRes = JSON.parse(run(['route', '--task', '继续'], roDir).stdout);
  assert.equal(rtRes.resume.phase, 'audit');
  assert.equal(await readFile(path.join(roDir, '.kelin', 'state.json'), 'utf8'), rawLegacy);

  // P1-8: routeTask forwards --task and --cross-module into nextArgs
  const crossRoute = JSON.parse(run(['route', '--task', '实现跨模块计费'], await mkdtemp(path.join(tmpdir(), 'kelin-route-cm-'))).stdout);
  assert.ok(crossRoute.nextArgs.includes('--task'));
  assert.ok(crossRoute.nextArgs.includes('--cross-module'));

  // P1-9b: symlinked .kelin/state.json refused by advance and audit migration
  const symStateDir = await mkdtemp(path.join(tmpdir(), 'kelin-symstate-'));
  const outsideStateTarget = await mkdtemp(path.join(tmpdir(), 'kelin-symstate-out-'));
  const targetStateFile = path.join(outsideStateTarget, 'victim.json');
  await writeFile(targetStateFile, JSON.stringify({ runId: 's', mode: 'light', phase: 'intake', history: [] }));
  await mkdir(path.join(symStateDir, '.kelin'), { recursive: true });
  await symlink(targetStateFile, path.join(symStateDir, '.kelin', 'state.json'));
  assert.notEqual(run(['advance'], symStateDir).code, 0);
  assert.equal(JSON.parse(await readFile(targetStateFile, 'utf8')).phase, 'intake');

  // P1-3 & P1-7: wrong-cwd acceptance rejected; ship checks acceptance and review.md even after delete
  const shipGateDir = await mkdtemp(path.join(tmpdir(), 'kelin-ship-gate-'));
  await mkdir(path.join(shipGateDir, 'sub'), { recursive: true });
  await writeFile(path.join(shipGateDir, 'sub', 'verify.json'), JSON.stringify({ checks: [{ id: 'c1', cmd: 'node -e "process.exit(0)"' }] }));
  const wrongAcc = execFileSync(process.execPath, [runAcceptance, path.join(shipGateDir, 'sub', 'verify.json'), '--root', path.join(shipGateDir, 'sub'), '--json'], { encoding: 'utf8' });
  await writeFile(path.join(shipGateDir, 'verify.json'), readFile(path.join(shipGateDir, 'sub', 'verify.json'), 'utf8') ? await readFile(path.join(shipGateDir, 'sub', 'verify.json'), 'utf8') : '');
  assert.equal(run(['init', '--mode', 'light'], shipGateDir).code, 0);
  assert.equal(run(['advance'], shipGateDir).code, 0);
  assert.equal(run(['advance'], shipGateDir).code, 0);
  await artifact(shipGateDir, 'verify.json', await readFile(path.join(shipGateDir, 'sub', 'verify.json'), 'utf8'));
  await artifact(shipGateDir, 'acceptance.json', wrongAcc);
  const wrongCwdAdv = run(['advance'], shipGateDir);
  assert.equal(wrongCwdAdv.code, 1);
  assert.match(wrongCwdAdv.stdout, /cwd mismatch/);
  await artifact(shipGateDir, 'acceptance.json', '{"ok":false}\n');
  const invalidAcc = run(['advance'], shipGateDir);
  assert.equal(invalidAcc.code, 1);
  assert.match(invalidAcc.stdout, /acceptance\.json/);
  await writeValidAcceptance(shipGateDir);
  assert.equal(run(['advance'], shipGateDir).code, 0);
  assert.match(run(['status'], shipGateDir).stdout, /"phase": "done"/);

  // P1-14: feature-map spec.base cannot escape --root
  const escapeMapRoot = await mkdtemp(path.join(tmpdir(), 'kelin-map-esc-'));
  const otherMapSrc = await mkdtemp(path.join(tmpdir(), 'kelin-map-other-'));
  await mkdir(path.join(otherMapSrc, 'src'), { recursive: true });
  await writeFile(path.join(otherMapSrc, 'src', 'x.mjs'), 'export const x = 1;\n');
  assert.equal(run(['init', '--mode', 'legacy'], escapeMapRoot).code, 0);
  assert.equal(run(['advance'], escapeMapRoot).code, 0);
  await artifact(
    escapeMapRoot,
    'feature-map.json',
    JSON.stringify({ base: path.relative(path.join(escapeMapRoot, '.kelin'), otherMapSrc), roots: ['src'], owners: [{ pattern: 'src/**', feature: 'x', verify: 'true' }] }),
  );
  const mapEscAdv = run(['advance'], escapeMapRoot);
  assert.equal(mapEscAdv.code, 1);
  assert.match(mapEscAdv.stdout, /unsafe base/);
});

test('map-check --changed-from maps changed paths to features with verbatim verify text, flags unmapped, and keeps exit codes 0/1/2', async () => {
  const { spawnSync } = await import('node:child_process');
  const mapCheckScript = path.resolve(import.meta.dirname, '..', 'skills', 'kelin-map', 'scripts', 'map-check.mjs');
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-map-changed-'));
  const gitIn = (args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  gitIn(['init', '-q', '-b', 'main']);
  gitIn(['config', 'user.email', 'c@example.invalid']);
  gitIn(['config', 'user.name', 'c']);
  await mkdir(path.join(dir, 'src'), { recursive: true });
  await mkdir(path.join(dir, 'docs'), { recursive: true });
  await writeFile(path.join(dir, 'src', 'core.mjs'), 'export const core = 1;\n');
  await writeFile(path.join(dir, 'docs', 'a.md'), 'doc\n');
  const mapFile = path.join(dir, 'feature-map.json');
  const naturalVerify = 'walk the core upload flow and confirm the exported row (human judgment, not a command)';
  await writeFile(mapFile, JSON.stringify({
    roots: ['src'],
    owners: [{ pattern: 'src/**', feature: 'core-upload', verify: naturalVerify }],
    nonRuntime: ['docs/**'],
  }));
  gitIn(['add', '-A']);
  gitIn(['commit', '-qm', 'init']);

  await writeFile(path.join(dir, 'src', 'core.mjs'), 'export const core = 2;\n');
  await writeFile(path.join(dir, 'misc.txt'), 'unowned\n');
  await writeFile(path.join(dir, 'docs', 'b.md'), 'new doc\n');
  gitIn(['add', '-A']);
  const mixed = spawnSync(process.execPath, [mapCheckScript, mapFile, '--changed-from', 'HEAD'], { cwd: dir, encoding: 'utf8' });
  assert.equal(mixed.status, 1, `unmapped change must exit 1: ${mixed.stdout} ${mixed.stderr}`);
  const mixedPayload = JSON.parse(mixed.stdout);
  assert.deepEqual(
    mixedPayload.matched.map((entry) => ({ path: entry.path, feature: entry.feature, pattern: entry.pattern })),
    [{ path: 'src/core.mjs', feature: 'core-upload', pattern: 'src/**' }],
  );
  assert.equal(mixedPayload.matched[0].verify, naturalVerify, 'verify text must round-trip verbatim');
  assert.deepEqual(mixedPayload.unmapped, ['misc.txt']);
  assert.deepEqual(mixedPayload.nonRuntime, ['docs/b.md']);

  const { rmSync } = await import('node:fs');
  rmSync(path.join(dir, 'misc.txt'));
  rmSync(path.join(dir, 'src', 'core.mjs'));
  await writeFile(path.join(dir, 'docs', 'c.md'), 'docs only\n');
  gitIn(['add', '-A']);
  const docsOnly = spawnSync(process.execPath, [mapCheckScript, mapFile, '--changed-from', 'HEAD'], { cwd: dir, encoding: 'utf8' });
  assert.equal(docsOnly.status, 0, 'deleted runtime paths and nonRuntime-only changes must not block');
  const docsPayload = JSON.parse(docsOnly.stdout);
  assert.deepEqual(docsPayload.matched.map((entry) => entry.path), ['src/core.mjs'], 'deleted runtime path still maps to its feature');
  assert.equal(docsPayload.unmapped.length, 0);
  assert.ok(docsPayload.nonRuntime.includes('docs/c.md'));

  await writeFile(path.join(dir, 'src', 'core.mjs'), 'export const core = 3;\n');
  const defaultMode = spawnSync(process.execPath, [mapCheckScript, mapFile], { cwd: dir, encoding: 'utf8' });
  assert.equal(defaultMode.status, 0, defaultMode.stdout + defaultMode.stderr);
  const defaultPayload = JSON.parse(defaultMode.stdout);
  assert.equal(defaultPayload.ok, true);
  assert.equal(defaultPayload.matched, undefined, 'default coverage output must stay unchanged');

  const badRef = spawnSync(process.execPath, [mapCheckScript, mapFile, '--changed-from', 'no-such-ref'], { cwd: dir, encoding: 'utf8' });
  assert.equal(badRef.status, 2);
  assert.match(badRef.stderr, /no-such-ref|git/);

  const missingValue = spawnSync(process.execPath, [mapCheckScript, mapFile, '--changed-from'], { cwd: dir, encoding: 'utf8' });
  assert.equal(missingValue.status, 2);
  assert.match(missingValue.stderr, /--changed-from/);

  const plain = await mkdtemp(path.join(tmpdir(), 'kelin-map-nogit-'));
  await writeFile(path.join(plain, 'feature-map.json'), JSON.stringify({ roots: ['src'], owners: [{ pattern: 'src/**', feature: 'a', verify: 'true' }] }));
  const noGit = spawnSync(process.execPath, [mapCheckScript, 'feature-map.json', '--changed-from', 'HEAD'], { cwd: plain, encoding: 'utf8' });
  assert.equal(noGit.status, 2);
  assert.match(noGit.stderr, /git|repository/i);
});

test('verify advance treats falsy changed-features.json as corrupt and compares feature ids byte-for-byte (review round 3 T1+T2)', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'kelin-mode-corrupt-'));
  const acceptWith = async (checks) => {
    const verifyFile = path.join(root, '.kelin', 'verify.json');
    await writeFile(verifyFile, JSON.stringify({ checks }));
    const accOut = execFileSync(process.execPath, [runAcceptance, verifyFile, '--json'], { cwd: root, encoding: 'utf8' });
    await writeFile(path.join(root, '.kelin', 'acceptance.json'), accOut);
  };

  await t.test('walk to the verify phase', async () => {
    assert.equal(run(['init', '--mode', 'feature'], root).code, 0);
    assert.equal(run(['advance'], root).code, 0);
    await artifact(root, 'scope.md', '影响范围：src/pay.mjs\n');
    assert.equal(run(['advance'], root).code, 0);
    await artifact(root, 'goal.md', validGoal);
    await writeReviewedPlan(root, validStandardPlan);
    assert.equal(run(['advance'], root).code, 0);
    await artifact(root, 'build.md', '实现单元 1 并加单测\n');
    assert.equal(run(['advance'], root).code, 0);
    assert.match(run(['status'], root).stdout, /"phase": "verify"/);
  });

  await t.test('null/false/0/empty-string/array records are corrupt, not absent', async () => {
    await acceptWith([{ id: 'p', cmd: 'node -e "process.exit(0)"', feature: 'pay  api' }]);
    for (const raw of ['null', 'false', '0', '""', '[]']) {
      await artifact(root, 'changed-features.json', raw);
      const blocked = run(['advance'], root);
      assert.equal(blocked.code, 1, `${raw} must be treated as a corrupt record, not a missing one`);
      assert.match(blocked.stdout, /corrupt coverage record/);
    }
  });

  await t.test('a single-space verify declaration cannot cover a double-space id', async () => {
    await acceptWith([{ id: 'p', cmd: 'node -e "process.exit(0)"', feature: 'pay api' }]);
    await artifact(root, 'changed-features.json', JSON.stringify({
      ref: 'main', sha: 'b'.repeat(40), features: ['pay  api'], missing: [],
    }));
    const blocked = run(['advance'], root);
    assert.equal(blocked.code, 1, 'trim-based comparison must not paper over the whitespace diff');
    assert.match(blocked.stdout, /pay api/);
  });

  await t.test('the exact double-space id on both sides passes', async () => {
    await acceptWith([{ id: 'p', cmd: 'node -e "process.exit(0)"', feature: 'pay  api' }]);
    assert.equal(run(['advance'], root).code, 0);
    assert.match(run(['status'], root).stdout, /"phase": "review"/);
  });
});

test('map docs separate project map from verify-stack registry and document --changed-from consumption', async () => {
  const { readFile: read } = await import('node:fs/promises');
  const mapDoc = await read(path.resolve(import.meta.dirname, '..', 'skills', 'kelin-map', 'SKILL.md'), 'utf8');
  assert.ok(!mapDoc.includes('同一套结构'), 'the false "same registry" claim must be corrected');
  assert.match(mapDoc, /--changed-from/, 'SKILL.md must document the --changed-from usage');
  const routing = await read(path.resolve(import.meta.dirname, '..', 'skills', 'kelin-mode', 'references', 'routing.md'), 'utf8');
  assert.match(routing, /--changed-from/, 'routing verify stage must reference --changed-from coverage');
  assert.match(routing, /skipReason/, 'routing verify stage must point uncovered items to skipReason');
});

test('mode ship enforces preflight in Git repos across subdirs; route handles English read-only review; map-check enforces boundaries cleanly', async () => {
  const { spawnSync } = await import('node:child_process');
  const reviewCheckScript = path.resolve(import.meta.dirname, '..', 'skills', 'kelin-review', 'scripts', 'review-check.mjs');
  const mapCheckScript = path.resolve(import.meta.dirname, '..', 'skills', 'kelin-map', 'scripts', 'map-check.mjs');

  // P2-17: explicit English read-only review routes to audit
  const rtDir = await mkdtemp(path.join(tmpdir(), 'kelin-route-en-'));
  const enReview = JSON.parse(run(['route', '--task', 'Perform an independent read-only code review'], rtDir).stdout);
  assert.equal(enReview.mode, 'audit');

  // P1-9 & P1-10: monorepo pkg subdir ship blocks on main branch, passes on feature branch with pkg review stamp
  const mono = await mkdtemp(path.join(tmpdir(), 'kelin-mode-mono-'));
  const gitIn = (args) => execFileSync('git', args, { cwd: mono, encoding: 'utf8' });
  gitIn(['init', '-q', '-b', 'main']);
  gitIn(['config', 'user.email', 'm@example.invalid']);
  gitIn(['config', 'user.name', 'm']);
  const pkg = path.join(mono, 'pkg');
  await mkdir(pkg, { recursive: true });
  await writeFile(path.join(mono, '.gitignore'), '.kelin/\n**/.kelin/\n');
  await writeFile(path.join(pkg, 'app.mjs'), 'export const x = 1;\n');
  gitIn(['add', '-A']);
  gitIn(['commit', '-qm', 'init']);

  assert.equal(run(['init', '--mode', 'feature'], pkg).code, 0);
  assert.equal(run(['advance'], pkg).code, 0);
  await artifact(pkg, 'scope.md', 'app.mjs\n');
  assert.equal(run(['advance'], pkg).code, 0);
  await artifact(pkg, 'goal.md', validGoal);
  await writeReviewedPlan(pkg, validStandardPlan);
  assert.equal(run(['advance'], pkg).code, 0);
  await artifact(pkg, 'build.md', '完成\n');
  assert.equal(run(['advance'], pkg).code, 0);
  await writeValidAcceptance(pkg);
  assert.equal(run(['advance'], pkg).code, 0);

  await artifact(pkg, 'review.md', '# Review\n结论：无 P0/P1\nCLEAN\n');
  execFileSync(process.execPath, [reviewCheckScript, '--root', pkg, '--write'], { cwd: mono });
  assert.equal(existsSync(path.join(pkg, '.kelin', 'review.json')), true);
  assert.equal(run(['advance'], pkg).code, 0);

  await artifact(pkg, 'refine.md', 'clean\n');
  await writeValidAcceptance(pkg);
  assert.equal(run(['advance'], pkg).code, 0);
  assert.match(run(['status'], pkg).stdout, /"phase": "ship"/);

  await artifact(pkg, 'ship.md', 'ready\n');
  const mainBlocked = run(['advance'], pkg);
  assert.equal(mainBlocked.code, 1);
  assert.match(mainBlocked.stdout, /default-branch/);

  gitIn(['checkout', '-qb', 'feat/pkg']);
  await writeValidAcceptance(pkg);
  execFileSync(process.execPath, [reviewCheckScript, '--root', pkg, '--write'], { cwd: mono });
  assert.equal(run(['advance'], pkg).code, 0);
  assert.match(run(['status'], pkg).stdout, /"phase": "reflect"/);

  // P2-10 & P2-11: map-check supports .kelin/feature-map.json base:"..", blocks escape without --root, handles owners:[null]
  const mapRepo = await mkdtemp(path.join(tmpdir(), 'kelin-map-rel-'));
  const extDir = await mkdtemp(path.join(tmpdir(), 'kelin-map-ext-'));
  await mkdir(path.join(mapRepo, '.kelin'), { recursive: true });
  await mkdir(path.join(mapRepo, 'src'), { recursive: true });
  await mkdir(path.join(extDir, 'src'), { recursive: true });
  await writeFile(path.join(mapRepo, 'src', 'a.mjs'), 'export const a = 1;\n');
  await writeFile(path.join(extDir, 'src', 'x.mjs'), 'export const x = 1;\n');

  const okMap = path.join(mapRepo, '.kelin', 'feature-map.json');
  await writeFile(okMap, JSON.stringify({ base: '..', roots: ['src'], owners: [{ pattern: 'src/**', feature: 'a', verify: 'true' }] }));
  const noRootOk = spawnSync(process.execPath, [mapCheckScript, '.kelin/feature-map.json'], { cwd: mapRepo, encoding: 'utf8' });
  assert.equal(noRootOk.status, 0, noRootOk.stdout + noRootOk.stderr);
  const withRootOk = spawnSync(process.execPath, [mapCheckScript, okMap, '--root', mapRepo], { cwd: mapRepo, encoding: 'utf8' });
  assert.equal(withRootOk.status, 0, withRootOk.stdout + withRootOk.stderr);

  const escMap = path.join(mapRepo, 'feature-map.json');
  await writeFile(escMap, JSON.stringify({ base: path.relative(mapRepo, extDir), roots: ['src'], owners: [{ pattern: 'src/**', feature: 'x', verify: 'true' }] }));
  const escNoRoot = spawnSync(process.execPath, [mapCheckScript, 'feature-map.json'], { cwd: mapRepo, encoding: 'utf8' });
  assert.equal(escNoRoot.status, 1);
  assert.match(escNoRoot.stdout, /unsafe base/);

  await writeFile(escMap, JSON.stringify({ roots: ['src'], owners: [null] }));
  const nullOwner = spawnSync(process.execPath, [mapCheckScript, 'feature-map.json'], { cwd: mapRepo, encoding: 'utf8' });
  assert.equal(nullOwner.status, 1);
  assert.equal(JSON.parse(nullOwner.stdout).ok, false);
});

test('verify advance refuses when changed-features.json features lack non-skipped verify coverage (final review S3)', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'kelin-mode-coverage-'));
  const acceptWith = async (checks) => {
    const verifyFile = path.join(root, '.kelin', 'verify.json');
    await writeFile(verifyFile, JSON.stringify({ checks }));
    let accOut = '';
    try {
      accOut = execFileSync(process.execPath, [runAcceptance, verifyFile, '--json'], { cwd: root, encoding: 'utf8' });
    } catch (error) {
      // 含 skipped 检查时验收判 INCONCLUSIVE 退出 1，回执仍要落盘供 advance 诊断
      accOut = error.stdout || '';
    }
    await writeFile(path.join(root, '.kelin', 'acceptance.json'), accOut);
  };

  await t.test('walk to the verify phase', async () => {
    assert.equal(run(['init', '--mode', 'feature'], root).code, 0);
    assert.equal(run(['advance'], root).code, 0);
    await artifact(root, 'scope.md', '影响范围：src/a.mjs\n');
    assert.equal(run(['advance'], root).code, 0);
    await artifact(root, 'goal.md', validGoal);
    await writeReviewedPlan(root, validStandardPlan);
    assert.equal(run(['advance'], root).code, 0);
    await artifact(root, 'build.md', '实现单元 1 并加单测\n');
    assert.equal(run(['advance'], root).code, 0);
    assert.match(run(['status'], root).stdout, /"phase": "verify"/);
  });

  await t.test('feature absent from verify.json checks blocks advance and names the feature', async () => {
    await acceptWith([{ id: 'docs', cmd: 'node -e "process.exit(0)"' }]);
    await artifact(root, 'changed-features.json', JSON.stringify({
      ref: 'main', sha: 'a'.repeat(40), features: ['product'], missing: [],
    }));
    const blocked = run(['advance'], root);
    assert.equal(blocked.code, 1, 'missing coverage must refuse the advance');
    assert.match(blocked.stdout, /changed-features\.json/);
    assert.match(blocked.stdout, /product/);
  });

  await t.test('coverage only via a skipped check still blocks advance', async () => {
    await acceptWith([
      { id: 'docs', cmd: 'node -e "process.exit(0)"' },
      { id: 'product-skipped', cmd: 'true', feature: 'product', skipped: true, skipReason: 'env unavailable' },
    ]);
    const blocked = run(['advance'], root);
    assert.equal(blocked.code, 1);
    assert.match(blocked.stdout, /product/);
  });

  await t.test('full non-skipped coverage allows the advance', async () => {
    await acceptWith([
      { id: 'docs', cmd: 'node -e "process.exit(0)"' },
      { id: 'product-tests', cmd: 'node -e "process.exit(0)"', feature: 'product' },
    ]);
    assert.equal(run(['advance'], root).code, 0);
    assert.match(run(['status'], root).stdout, /"phase": "review"/);
  });

  await t.test('no changed-features.json keeps the old behavior', async () => {
    const plain = await mkdtemp(path.join(tmpdir(), 'kelin-mode-nocf-'));
    assert.equal(run(['init', '--mode', 'feature'], plain).code, 0);
    assert.equal(run(['advance'], plain).code, 0);
    await artifact(plain, 'scope.md', '影响范围：src/a.mjs\n');
    assert.equal(run(['advance'], plain).code, 0);
    await artifact(plain, 'goal.md', validGoal);
    await writeReviewedPlan(plain, validStandardPlan);
    assert.equal(run(['advance'], plain).code, 0);
    await artifact(plain, 'build.md', '实现单元 1 并加单测\n');
    assert.equal(run(['advance'], plain).code, 0);
    await artifact(plain, 'verify.json', JSON.stringify({ checks: [{ id: 'c1', cmd: 'true' }] }));
    await artifact(plain, 'acceptance.json', '{"ok": true}\n');
    assert.equal(run(['advance'], plain).code, 1, 'unbound receipt must stay blocked');
    await writeValidAcceptance(plain);
    assert.equal(run(['advance'], plain).code, 0, 'without changed-features.json the old gate alone decides');
  });
});

test('mode route enforces read-only guardrail and routes lightweight playbooks (investigate, prototype, resume/pause, babysit)', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'kelin-mode-playbooks-'));
  const route = (task) => JSON.parse(run(['route', '--task', task], root).stdout);

  // Regression: explicit read-only prompts MUST NOT be sent into fix/legacy/feature/setup even if they mention 500/bug/refactor/fix/setup
  const readOnlyCases = [
    '请只读排查一下如何修复登录 500 报错，先别改代码',
    '排查一下怎么修复登录 500 报错，不改文件',
    '先别改，查一下登录 500 报错',
    '只读分析老仓库为什么报错，不要修改任何文件',
    '只读排查一下项目初始化为什么报错，别改代码',
    'Read-only: explain how setup works',
    'Read-only: trace why checkout returns 500 and how to fix it without modifying files',
    'Explain why checkout fails without editing.',
    '先不改代码，只看一下报价单计算逻辑为什么变慢了',
    '查一下 kelin-ship 的合并门是怎么判定的',
    '查一下 merge-lane 是怎么实现的',
    '报价单计算是怎么实现的',
    'explain how quote pricing works',
  ];
  for (const task of readOnlyCases) {
    const res = route(task);
    assert.equal(res.mode, 'investigate', `read-only task misrouted: ${task} -> ${res.mode}`);
    assert.equal(res.playbook, 'investigate');
    assert.equal(res.readOnly, true);
    assert.equal(res.setupArgs, undefined, `read-only route must not chain setup writes: ${task}`);
    assert.equal(res.needsGrill, false);
    assert.ok(!res.companionSkills.includes('kelin-product'), `read-only route must not pull kelin-product: ${task}`);
  }

  // Regression: init --task on read-only setup question must initialize investigate, never silently fall back to feature
  const initRoDir = await mkdtemp(path.join(tmpdir(), 'kelin-init-ro-setup-'));
  const initRo = run(['init', '--task', '只读排查一下项目初始化为什么报错，别改代码'], initRoDir);
  assert.equal(initRo.code, 0, initRo.stdout);
  assert.equal(JSON.parse(initRo.stdout).mode, 'investigate');

  // Contrast: normal write tasks with scoped non-goal constraints MUST NOT be hijacked into read-only investigate
  assert.equal(route('修复报价接口 500 报错，不要改数据库结构').mode, 'fix');
  assert.equal(route('实现导出功能，不要修改现有接口').mode, 'feature');
  assert.equal(route('Fix checkout 500 without modifying public API').mode, 'fix');
  assert.equal(route('Refactor billing without changing database schema').mode, 'legacy');
  assert.equal(route('查一下登录 500 报错并顺手修复').mode, 'fix');
  assert.equal(route('查一下登录 500 报错并顺手修复').readOnly, false);
  assert.equal(route('分析并修复报价接口报错').mode, 'fix');
  assert.equal(route('只审不改全仓体检').mode, 'audit');
  assert.equal(route('只审不改：全仓审查初始化模块').mode, 'audit');
  assert.equal(route('只审不改全仓体检').readOnly, true);
  assert.equal(route('Perform an independent read-only code review').mode, 'audit');

  // Contrast: formal feature/fix mentioning product mockups or demo env MUST NOT be hijacked into throwaway prototype
  assert.equal(route('按产品原型实现报价列表页面').mode, 'feature');
  assert.equal(route('照着原型图做个审批表单').mode, 'feature');
  assert.equal(route('修复 demo 环境的登录 500 报错').mode, 'fix');

  // Prototype playbook (10-line probe / throwaway UI demo)
  const probe = route('先跑个 10 行真探针验证低代码平台接口通不通');
  assert.equal(probe.mode, 'prototype');
  assert.equal(probe.playbook, 'prototype');
  assert.equal(probe.readOnly, false);
  assert.ok(probe.companionSkills.includes('kelin-brief'));
  assert.ok(!probe.companionSkills.includes('kelin-ui'));

  const uiDemo = route('帮我做个最小原型 demo 先验证弹窗页面布局');
  assert.equal(uiDemo.mode, 'prototype');
  assert.ok(uiDemo.companionSkills.includes('kelin-ui'));

  // Babysit playbook (PR/CI watch & branch cleanup)
  const watchPr = route('盯着 PR #12，查一下 CI 为什么挂了');
  assert.equal(watchPr.mode, 'babysit');
  assert.equal(watchPr.playbook, 'babysit');
  assert.equal(watchPr.readOnly, false);
  assert.ok(watchPr.companionSkills.includes('kelin-watch'));
  assert.ok(watchPr.companionSkills.includes('kelin-ship'));

  const cleanBranches = route('看看哪些分支能删，清理一下工作树');
  assert.equal(cleanBranches.mode, 'babysit');

  // Deep research routing attaches kelin-deepsearch only on broad/comparison research, keeps narrow codebase investigation lean, and respects write intent
  for (const deepTask of [
    '帮我深度调研，技术选型对比 SQLite 和 Postgres',
    '帮我做深度调研，对比 SQLite 和 PostgreSQL',
    '深度调研一下三个开源表单工具怎么收费',
    'deep research comparing three React state libraries',
    '只读做个开源建站工具的深度调研',
    '调研一下技术选型：SQLite 和 PostgreSQL 该选哪个',
    '帮我做个市场调研，看看北美汽配售后市场趋势',
    '多渠道调研一下这款开源 CRM 的真实用户口碑和踩坑',
    '帮我做个企业背调：某供应商近年动态与行业口碑',
    '帮我做个深度调研：对比三个开源框架的社区踩坑',
    '调研一下海外独立站建站工具的口碑对比',
    '文献调研一下最近两年语音端到端合成的开源进展',
  ]) {
    const deepRes = route(deepTask);
    assert.equal(deepRes.mode, 'investigate', `deep research misrouted: ${deepTask}`);
    assert.equal(deepRes.readOnly, true);
    assert.equal(deepRes.setupArgs, undefined);
    assert.ok(deepRes.companionSkills.includes('kelin-deepsearch'), `missing kelin-deepsearch: ${deepTask}`);
    assert.ok(deepRes.companionSkills.includes('kelin-unslop'));
  }

  for (const leanRoTask of [
    '讲讲这个登录模块怎么工作的',
    '帮我调研给现场表单加个扫码入口的可行性',
  ]) {
    const leanRes = route(leanRoTask);
    assert.equal(leanRes.mode, 'investigate', `lean read-only misrouted: ${leanRoTask}`);
    assert.equal(leanRes.readOnly, true);
    assert.ok(!leanRes.companionSkills.includes('kelin-deepsearch'), `unexpected kelin-deepsearch: ${leanRoTask}`);
  }

  for (const uiWriteTask of [
    '给技术选型页面加个筛选框',
    '把技术选型对比页面的按钮改成蓝色',
  ]) {
    const uiRes = route(uiWriteTask);
    assert.equal(uiRes.mode, 'feature', `UI write misrouted: ${uiWriteTask}`);
    assert.equal(uiRes.readOnly, false);
    assert.ok(!uiRes.companionSkills.includes('kelin-deepsearch'));
    assert.ok(uiRes.companionSkills.includes('kelin-ui'));
  }

  for (const writeTask of [
    '做个技术选型页面',
    '做个竞品调研页面',
    '做个深度调研的页面',
    '做个企业背调页面',
    '做个页面：用于企业背调',
    '做个市场调研看板并接数据库',
    '做个口碑调研页面',
    '做个报价计算器并调研同类产品',
    '做个报价页面并做竞品的深度调研',
    '技术选型调研后帮我实现缓存模块',
    '做个开源数据库的深度调研后帮我实现缓存模块',
    '做个企业背调后帮我实现供应商风控表单',
  ]) {
    const writeRes = route(writeTask);
    assert.equal(writeRes.mode, 'feature', `write task misrouted: ${writeTask}`);
    assert.equal(writeRes.readOnly, false);
    assert.ok(!writeRes.companionSkills.includes('kelin-deepsearch'));
  }

  // Resume & pause playbooks without active state
  const pickup = route('我们做到哪了，接着上次继续');
  assert.equal(pickup.mode, 'resume');
  assert.equal(pickup.playbook, 'resume');
  assert.ok(pickup.companionSkills.includes('kelin-recall'));
  assert.ok(pickup.companionSkills.includes('kelin-brief'));

  const pauseNoState = route('先暂停一下，帮我留个交接点');
  assert.equal(pauseNoState.mode, 'resume');
  assert.equal(pauseNoState.playbook, 'pause');

  // Legacy handoff phrasing with refactor keywords still routes to legacy
  assert.equal(route('接手一个祖传仓库做重构').mode, 'legacy');

  // Pause & resume with an active feature state preserve the track, suppress needsGrill, and attach kelin-brief
  const featRoot = await mkdtemp(path.join(tmpdir(), 'kelin-active-feat-'));
  assert.equal(run(['init', '--mode', 'feature'], featRoot).code, 0);
  assert.equal(run(['advance'], featRoot).code, 0);
  const pauseFeat = JSON.parse(run(['route', '--task', '安全暂停，留个交接'], featRoot).stdout);
  assert.equal(pauseFeat.mode, 'feature');
  assert.equal(pauseFeat.playbook, 'pause');
  assert.equal(pauseFeat.needsGrill, false);
  assert.ok(pauseFeat.companionSkills.includes('kelin-brief'));
  assert.ok(!pauseFeat.companionSkills.includes('kelin-grill'));
  assert.deepEqual(pauseFeat.nextArgs, ['status', '--root', featRoot]);

  const resumeFeat = JSON.parse(run(['route', '--task', '继续'], featRoot).stdout);
  assert.equal(resumeFeat.mode, 'feature');
  assert.equal(resumeFeat.playbook, 'resume');
  assert.equal(resumeFeat.needsGrill, false);
  assert.ok(resumeFeat.companionSkills.includes('kelin-brief'));
  assert.ok(!resumeFeat.companionSkills.includes('kelin-grill'));
});

test('lightweight playbook modes enforce non-empty artifacts, advance to done, and archive cleanly', async () => {
  const tracks = [
    { mode: 'investigate', phase: 'investigate', file: 'investigation.md', body: '结论：src/a.mjs:1 走只读链路。\n' },
    { mode: 'prototype', phase: 'prototype', file: 'prototype.md', body: '抛弃式探针观察：方案 A 延迟 12ms。\n' },
    { mode: 'resume', phase: 'handoff', file: 'handoff.md', body: '续跑点：feat/demo 已过单测，待补集成测。\n' },
    { mode: 'babysit', phase: 'babysit', file: 'babysit.md', body: 'PR #12 CI 失败已定位为测试环境超时。\n' },
  ];

  for (const track of tracks) {
    const dir = await mkdtemp(path.join(tmpdir(), `kelin-pb-${track.mode}-`));
    assert.equal(run(['init', '--mode', track.mode], dir).code, 0);
    assert.equal(run(['advance'], dir).code, 0);
    assert.match(run(['status'], dir).stdout, new RegExp(`"phase": "${track.phase}"`));

    // Missing and empty artifacts must be blocked
    assert.equal(run(['advance'], dir).code, 1);
    await artifact(dir, track.file, '   \n');
    const emptyRes = run(['advance'], dir);
    assert.equal(emptyRes.code, 1);
    assert.match(emptyRes.stdout, new RegExp(`${track.file.replace('.', '\\.')} \\(empty\\)`));

    await artifact(dir, track.file, track.body);
    assert.equal(run(['advance'], dir).code, 0);
    assert.match(run(['status'], dir).stdout, /"phase": "done"/);

    // Next run archives the playbook artifact cleanly
    const nextInit = run(['init', '--mode', 'light'], dir);
    assert.equal(nextInit.code, 0, nextInit.stdout);
    const archivedDir = path.join(dir, JSON.parse(nextInit.stdout).archived);
    assert.equal(existsSync(path.join(archivedDir, track.file)), true);
    assert.equal(existsSync(path.join(dir, '.kelin', track.file)), false);
  }
});

test('playbook docs, grill opener calibration, and ship PR reviewability guidance stay wired', async () => {
  const modeDoc = await readFile(path.resolve(import.meta.dirname, '..', 'skills', 'kelin-mode', 'SKILL.md'), 'utf8');
  const pbDoc = await readFile(path.resolve(import.meta.dirname, '..', 'skills', 'kelin-mode', 'references', 'playbooks.md'), 'utf8');
  const grillDoc = await readFile(path.resolve(import.meta.dirname, '..', 'skills', 'kelin-grill', 'SKILL.md'), 'utf8');
  const shipDoc = await readFile(path.resolve(import.meta.dirname, '..', 'skills', 'kelin-ship', 'SKILL.md'), 'utf8');
  const uiDoc = await readFile(path.resolve(import.meta.dirname, '..', 'skills', 'kelin-ui', 'SKILL.md'), 'utf8');
  const deepDoc = await readFile(path.resolve(import.meta.dirname, '..', 'skills', 'kelin-deepsearch', 'SKILL.md'), 'utf8');
  const deepChannelsDoc = await readFile(path.resolve(import.meta.dirname, '..', 'skills', 'kelin-deepsearch', 'references', 'channels.md'), 'utf8');

  assert.match(modeDoc, /references\/playbooks\.md/);
  for (const name of ['investigate', 'prototype', 'resume', 'babysit']) {
    assert.match(pbDoc, new RegExp(name));
  }
  assert.match(grillDoc, /开场三步校准/);
  assert.match(grillDoc, /大白话复述/);
  assert.match(shipDoc, /ORIGINAL_TREE/);
  assert.match(shipDoc, /阅读顺序/);
  assert.match(uiDoc, /先看渲染结果，再谈审美/);
  assert.match(uiDoc, /references\/design-craft\.md/);
  assert.match(uiDoc, /分工与防冲突规则/);
  assert.match(uiDoc, /shape/);
  assert.match(uiDoc, /harden/);
  assert.match(deepDoc, /先摸清全貌，再分轨取一手证据/);
  assert.match(deepDoc, /references\/channels\.md/);
  assert.match(deepDoc, /maxSearchAgents/);
  assert.match(deepDoc, /8 个/);
  assert.match(deepDoc, /全机同一时刻只开 1 个浏览器实例/);
  assert.match(deepDoc, /渠道覆盖回执/);
  assert.match(deepDoc, /Tier 1/);
  assert.match(deepDoc, /Tier 2/);
  assert.match(deepChannelsDoc, /开机渠道自检/);
  assert.match(deepChannelsDoc, /六大调研场景渠道套餐/);
  assert.match(deepChannelsDoc, /site:/);
  assert.match(deepChannelsDoc, /RATE_LIMITED/);
  assert.match(deepChannelsDoc, /内外数据隔离/);
  assert.match(modeDoc, /maxSearchAgents/);
});

test('budget.mjs supports up to 8 read-only search subagents while keeping engineering cap at 2', () => {
  const normal = computeBudget({ freeGB: 6.8, swapUsedMB: 2048, load1: 4, cores: 12 });
  assert.equal(normal.ok, true);
  assert.equal(normal.maxAgents, 2);
  assert.equal(normal.maxSearchAgents, 8);
  assert.equal(normal.allowHeavy, true);

  const exactNormal = computeBudget({ freeGB: 4, swapUsedMB: 4096, load1: 12, cores: 12 });
  assert.equal(exactNormal.maxAgents, 2);
  assert.equal(exactNormal.maxSearchAgents, 8);

  const tightCases = [
    computeBudget({ freeGB: 3.9, swapUsedMB: 2048, load1: 4, cores: 12 }),
    computeBudget({ freeGB: 6, swapUsedMB: 4097, load1: 4, cores: 12 }),
    computeBudget({ freeGB: 6, swapUsedMB: 2048, load1: 12.1, cores: 12 }),
  ];
  for (const res of tightCases) {
    assert.equal(res.ok, true);
    assert.equal(res.maxAgents, 1);
    assert.equal(res.maxSearchAgents, 4);
    assert.equal(res.allowHeavy, false);
  }

  const criticalCases = [
    computeBudget({ freeGB: 1.9, swapUsedMB: 2048, load1: 4, cores: 12 }),
    computeBudget({ freeGB: 6, swapUsedMB: 8193, load1: 4, cores: 12 }),
  ];
  for (const res of criticalCases) {
    assert.equal(res.ok, false);
    assert.equal(res.maxAgents, 0);
    assert.equal(res.maxSearchAgents, 0);
    assert.equal(res.allowHeavy, false);
  }

  for (const res of [normal, exactNormal, ...tightCases, ...criticalCases]) {
    assert.match(res.advice, /^[\x20-\x7E]{1,160}$/);
    assert.doesNotMatch(res.advice, /[`<>]/);
  }

  const raw = execFileSync(process.execPath, [budgetScript], { encoding: 'utf8' });
  const parsed = JSON.parse(raw);
  assert.ok([0, 1, 2].includes(parsed.maxAgents));
  assert.equal(parsed.maxSearchAgents, parsed.maxAgents === 2 ? 8 : parsed.maxAgents === 1 ? 4 : 0);
});

test('light mode blocks substantive risk on route/init/build/verify, enforces automatic preflight on verify->done (P2-01), reuses refine fingerprint, and migrates legacy light phases', async () => {
  const { assessLightScope, changedRepoFiles, checkWorkflow, isHighRiskPath } = await import('../skills/kelin-plan/scripts/workflow.mjs');

  // 1. P1-01 + R1 P1 + R1 P2: routeTask upgrades risky small edits (including data deletion/clearing/overwrite and >=2 explicit paths) to feature; init --mode light rejects with exit 2
  const routeDir = await mkdtemp(path.join(tmpdir(), 'kelin-light-risk-'));
  const rCross = JSON.parse(run(['route', '--task', '跨模块小修，修改两个文件的审批权限判断'], routeDir).stdout);
  assert.equal(rCross.mode, 'feature');
  assert.ok(rCross.nextArgs.includes('--cross-module'));
  const rAuth = JSON.parse(run(['route', '--task', '在 src/auth.ts 改一行权限判断'], routeDir).stdout);
  assert.equal(rAuth.mode, 'feature');
  const rOrderDel = JSON.parse(run(['route', '--task', '在 src/orders.ts 改一行，把取消订单改成直接删除订单数据'], routeDir).stdout);
  assert.equal(rOrderDel.mode, 'feature');
  const rOrderDetDel = JSON.parse(run(['route', '--task', '改一行，取消订单时直接删除该订单'], routeDir).stdout);
  assert.equal(rOrderDetDel.mode, 'feature');
  const rCustDetDel = JSON.parse(run(['route', '--task', '小修：删除当前这条客户记录'], routeDir).stdout);
  assert.equal(rCustDetDel.mode, 'feature');
  const rHistOrderClear = JSON.parse(run(['route', '--task', '小修：清空对应历史订单'], routeDir).stdout);
  assert.equal(rHistOrderClear.mode, 'feature');
  const rEnEntityDel = JSON.parse(run(['route', '--task', 'light: delete this user on cancel'], routeDir).stdout);
  assert.equal(rEnEntityDel.mode, 'feature');
  const rBulkOverwrite = JSON.parse(run(['route', '--task', '小修：改为导入时直接覆盖库存数据'], routeDir).stdout);
  assert.equal(rBulkOverwrite.mode, 'feature');
  const rTwoPaths = JSON.parse(run(['route', '--task', '小修：修改 src/a.ts 和 src/b.ts 两处文案'], routeDir).stdout);
  assert.equal(rTwoPaths.mode, 'feature');
  const rMultiDotPaths = JSON.parse(run(['route', '--task', '小修：修改 app.component.ts 和 app.component.html 的文案'], routeDir).stdout);
  assert.equal(rMultiDotPaths.mode, 'feature');
  const rSafe = JSON.parse(run(['route', '--task', '在 src/copy.ts 改一行按钮文案'], routeDir).stdout);
  assert.equal(rSafe.mode, 'light');
  const rSafeDeleteCopy = JSON.parse(run(['route', '--task', '小修：删掉按钮上的多余提示文案'], routeDir).stdout);
  assert.equal(rSafeDeleteCopy.mode, 'light');
  const rSafeDeleteOrderLabel = JSON.parse(run(['route', '--task', '小修：在 src/copy.ts 删掉订单页提示里的错别字'], routeDir).stdout);
  assert.equal(rSafeDeleteOrderLabel.mode, 'light');
  const rSafeDeleteOrderListLabel = JSON.parse(run(['route', '--task', '小修：在 src/copy.ts 删掉订单列表页提示里的错别字'], routeDir).stdout);
  assert.equal(rSafeDeleteOrderListLabel.mode, 'light');
  const rSafeDomain = JSON.parse(run(['route', '--task', '小修：把 src/copy.ts 里的 docs.example.com 链接文案改短'], routeDir).stdout);
  assert.equal(rSafeDomain.mode, 'light');
  const rSafeSameFileTwice = JSON.parse(run(['route', '--task', '小修：把 ./src/copy.ts 里的 v0.31.0 改成 v0.32.0 并顺手润色 src/copy.ts'], routeDir).stdout);
  assert.equal(rSafeSameFileTwice.mode, 'light');

  assert.equal(run(['init', '--mode', 'light', '--cross-module'], routeDir).code, 2);
  assert.equal(run(['init', '--mode', 'light', '--task', '在 src/auth.ts 改一行权限判断'], routeDir).code, 2);
  assert.equal(run(['init', '--mode', 'light', '--task', '跨模块小修，修改两个文件的审批权限判断'], routeDir).code, 2);
  assert.equal(run(['init', '--mode', 'light', '--task', '在 src/orders.ts 改一行，把取消订单改成直接删除订单数据'], routeDir).code, 2);
  assert.equal(run(['init', '--mode', 'light', '--task', '改一行，取消订单时直接删除该订单'], routeDir).code, 2);
  assert.equal(run(['init', '--mode', 'light', '--task', '小修：修改 src/a.ts 和 src/b.ts 两处文案'], routeDir).code, 2);
  assert.equal(run(['init', '--mode', 'light', '--task', '小修：修改 app.component.ts 和 app.component.html 的文案'], routeDir).code, 2);
  assert.equal(existsSync(path.join(routeDir, '.kelin', 'state.json')), false, 'rejected light init must not write state.json');
  assert.equal(assessLightScope(routeDir, { task: '在 src/orders.ts 改一行，把取消订单改成直接删除订单数据' }, path.join(routeDir, 'src', 'orders.ts')).needsPlan, true);
  assert.equal(assessLightScope(routeDir, { task: '改一行，取消订单时直接删除该订单' }, path.join(routeDir, 'src', 'orders.ts')).needsPlan, true);
  assert.equal(assessLightScope(routeDir, { task: '小修：删掉按钮上的多余提示文案' }, path.join(routeDir, 'src', 'copy.ts')).needsPlan, false);
  assert.equal(assessLightScope(routeDir, { task: '小修：在 src/copy.ts 删掉订单列表页提示里的错别字' }, path.join(routeDir, 'src', 'copy.ts')).needsPlan, false);

  // R1 P2: changedRepoFiles must not fall through from up-to-date origin/main (=== HEAD) to a stale local main
  const staleMainRepo = await mkdtemp(path.join(tmpdir(), 'kelin-stale-main-'));
  const gitSm = (args) => execFileSync('git', args, { cwd: staleMainRepo, encoding: 'utf8' });
  gitSm(['init', '-q', '-b', 'main']);
  gitSm(['config', 'user.email', 'm@example.invalid']);
  gitSm(['config', 'user.name', 'm']);
  await writeFile(path.join(staleMainRepo, '.gitignore'), '.kelin/\n');
  await writeFile(path.join(staleMainRepo, 'README.md'), 'v1\n');
  gitSm(['add', '-A']);
  gitSm(['commit', '-qm', 'old main']);
  gitSm(['checkout', '-qb', 'feat/from-origin']);
  await writeFile(path.join(staleMainRepo, 'a.txt'), 'a\n');
  await writeFile(path.join(staleMainRepo, 'b.txt'), 'b\n');
  gitSm(['add', '-A']);
  gitSm(['commit', '-qm', 'upstream commits']);
  const originSha = gitSm(['rev-parse', 'HEAD']).trim();
  gitSm(['update-ref', 'refs/remotes/origin/main', originSha]);
  await writeFile(path.join(staleMainRepo, 'README.md'), 'v2\n');
  assert.deepEqual(changedRepoFiles(staleMainRepo), ['README.md']);
  assert.equal(run(['init', '--mode', 'light', '--task', '改个文案 typo'], staleMainRepo).code, 0);
  assert.equal(run(['advance'], staleMainRepo).code, 0);
  assert.equal(checkWorkflow(staleMainRepo, { target: path.join(staleMainRepo, 'README.md') }).error, undefined);
  assert.equal(run(['advance'], staleMainRepo).code, 0, 'single-file edit off fresh origin/main must not be blocked by stale local main');

  // 2. P1-01 in-flight expansion: single low-risk file allowed; 2nd file or high-risk path blocked in workflow.mjs and mode advance
  const expRepo = await mkdtemp(path.join(tmpdir(), 'kelin-light-expand-'));
  const gitExp = (args) => execFileSync('git', args, { cwd: expRepo, encoding: 'utf8' });
  gitExp(['init', '-q', '-b', 'main']);
  gitExp(['config', 'user.email', 'm@example.invalid']);
  gitExp(['config', 'user.name', 'm']);
  await mkdir(path.join(expRepo, 'src'), { recursive: true });
  await writeFile(path.join(expRepo, '.gitignore'), '.kelin/\n');
  await writeFile(path.join(expRepo, 'src', 'copy.ts'), 'export const label = "old";\n');
  await writeFile(path.join(expRepo, 'src', 'other.ts'), 'export const other = 1;\n');
  await writeFile(path.join(expRepo, 'src', 'auth.ts'), 'export const can = () => true;\n');
  gitExp(['add', '-A']);
  gitExp(['commit', '-qm', 'base']);
  gitExp(['checkout', '-qb', 'feat/light-copy']);

  assert.equal(run(['init', '--mode', 'light', '--task', '改个文案 typo'], expRepo).code, 0);
  assert.equal(run(['advance'], expRepo).code, 0);
  assert.equal(checkWorkflow(expRepo, { target: path.join(expRepo, 'src', 'copy.ts') }).error, undefined);
  assert.match(checkWorkflow(expRepo, { target: path.join(expRepo, 'src', 'auth.ts') }).error || '', /high-risk-path/);

  await writeFile(path.join(expRepo, 'src', 'copy.ts'), 'export const label = "new";\n');
  assert.equal(checkWorkflow(expRepo, { target: path.join(expRepo, 'src', 'copy.ts') }).error, undefined, 're-editing same single file stays allowed');
  assert.match(checkWorkflow(expRepo, { target: path.join(expRepo, 'src', 'other.ts') }).error || '', /multi-file/);

  await writeFile(path.join(expRepo, 'src', 'other.ts'), 'export const other = 2;\n');
  const blockedExpand = run(['advance'], expRepo);
  assert.equal(blockedExpand.code, 1, 'editing >1 file in light build must block advance without plan-gate');
  assert.match(blockedExpand.stdout, /multi-file/);

  // Adding reviewed plan unblocks expanded scope
  await writeReviewedPlan(expRepo, validLightPlan);
  assert.equal(run(['advance'], expRepo).code, 0);
  assert.match(run(['status'], expRepo).stdout, /"phase": "verify"/);

  // 3. P1-03 & P2-01: real light advance verify->done blocks (a) default branch main, (b) staged .xlsx, (c) post-acceptance edit
  const preRepo = await mkdtemp(path.join(tmpdir(), 'kelin-light-preflight-'));
  const gitPre = (args) => execFileSync('git', args, { cwd: preRepo, encoding: 'utf8' });
  gitPre(['init', '-q', '-b', 'main']);
  gitPre(['config', 'user.email', 'm@example.invalid']);
  gitPre(['config', 'user.name', 'm']);
  await writeFile(path.join(preRepo, '.gitignore'), '.kelin/\n');
  await writeFile(path.join(preRepo, 'app.mjs'), 'export const v = 1;\n');
  gitPre(['add', '-A']);
  gitPre(['commit', '-qm', 'base']);

  assert.equal(run(['init', '--mode', 'light'], preRepo).code, 0);
  assert.equal(run(['advance'], preRepo).code, 0);
  await writeFile(path.join(preRepo, 'app.mjs'), 'export const v = 2;\n');
  assert.equal(run(['advance'], preRepo).code, 0);
  assert.match(run(['status'], preRepo).stdout, /"phase": "verify"/);
  await writeValidAcceptance(preRepo);

  // (a) On default branch main -> blocked by automatic preflight
  const mainBlocked = run(['advance'], preRepo);
  assert.equal(mainBlocked.code, 1, 'light verify->done on main must fail preflight');
  assert.match(mainBlocked.stdout, /default-branch/);

  // Switch to feature branch, then (b) staged .xlsx -> blocked by automatic preflight real-data check
  gitPre(['checkout', '-qb', 'feat/light-ok']);
  await writeReviewedPlan(preRepo, validLightPlan);
  await writeFile(path.join(preRepo, 'report.xlsx'), 'spreadsheet\n');
  gitPre(['add', 'report.xlsx']);
  await writeValidAcceptance(preRepo);
  const xlsxBlocked = run(['advance'], preRepo);
  assert.equal(xlsxBlocked.code, 1, 'light verify->done with staged .xlsx must fail preflight');
  assert.match(xlsxBlocked.stdout, /real-data/);

  // Clean .xlsx, re-verify, then (c) edit code after acceptance -> blocked by stale fingerprint
  gitPre(['reset', 'HEAD', '--', 'report.xlsx']);
  const { rm } = await import('node:fs/promises');
  await rm(path.join(preRepo, 'report.xlsx'));
  await writeValidAcceptance(preRepo);
  await writeFile(path.join(preRepo, 'app.mjs'), 'export const v = 3;\n');
  const staleBlocked = run(['advance'], preRepo);
  assert.equal(staleBlocked.code, 1, 'light verify->done after post-acceptance edit must fail');
  assert.match(staleBlocked.stdout, /worktree changed/);

  // Re-run acceptance cleanly -> light verify->done passes!
  await writeValidAcceptance(preRepo);
  assert.equal(run(['advance'], preRepo).code, 0);
  assert.match(run(['status'], preRepo).stdout, /"phase": "done"/);

  // 4. refine worktree fingerprint in Git repo: unchanged code reuses acceptance; edited code forces rerun
  const refRepo = await mkdtemp(path.join(tmpdir(), 'kelin-refine-fp-'));
  const gitRef = (args) => execFileSync('git', args, { cwd: refRepo, encoding: 'utf8' });
  gitRef(['init', '-q', '-b', 'feat/ref']);
  gitRef(['config', 'user.email', 'm@example.invalid']);
  gitRef(['config', 'user.name', 'm']);
  await writeFile(path.join(refRepo, '.gitignore'), '.kelin/\n');
  await writeFile(path.join(refRepo, 'a.mjs'), 'export const a = 1;\n');
  gitRef(['add', '-A']);
  gitRef(['commit', '-qm', 'base']);

  await artifact(refRepo, 'state.json', JSON.stringify({ runId: 'ref1', mode: 'feature', phase: 'refine', history: [] }));
  await writeReviewedPlan(refRepo, validStandardPlan);
  await writeValidAcceptance(refRepo);
  await writeFile(path.join(refRepo, 'a.mjs'), 'export const a = 2;\n');
  const refDirty = run(['advance'], refRepo);
  assert.equal(refDirty.code, 1, 'refine must block when code edited after acceptance');
  assert.match(refDirty.stdout, /worktree changed/);
  await writeValidAcceptance(refRepo);
  assert.equal(run(['advance'], refRepo).code, 0, 'refine reuses fresh acceptance once worktree matches');
  assert.match(run(['status'], refRepo).stdout, /"phase": "ship"/);

  // 5. Legacy light phases (design->build, ship->verify, reflect->done) across status / write / advance / init
  const legDesign = await mkdtemp(path.join(tmpdir(), 'kelin-leg-design-'));
  const rawDesign = JSON.stringify({ runId: 'ld', mode: 'light', phase: 'design', history: [] });
  await artifact(legDesign, 'state.json', rawDesign);
  assert.equal(JSON.parse(run(['status'], legDesign).stdout).phase, 'build');
  assert.equal(await readFile(path.join(legDesign, '.kelin', 'state.json'), 'utf8'), rawDesign, 'status must stay read-only');
  assert.equal(checkWorkflow(legDesign, { target: path.join(legDesign, 'copy.txt') }).error, undefined);
  assert.equal(run(['advance'], legDesign).code, 0);
  assert.equal(JSON.parse(run(['status'], legDesign).stdout).phase, 'verify');

  const legShip = await mkdtemp(path.join(tmpdir(), 'kelin-leg-ship-'));
  const rawShip = JSON.stringify({ runId: 'ls', mode: 'light', phase: 'ship', history: [] });
  await artifact(legShip, 'state.json', rawShip);
  assert.equal(JSON.parse(run(['status'], legShip).stdout).phase, 'verify');
  assert.equal(await readFile(path.join(legShip, '.kelin', 'state.json'), 'utf8'), rawShip);
  assert.equal(checkWorkflow(legShip, { action: 'ship' }).error, undefined);
  await writeValidAcceptance(legShip);
  assert.equal(run(['advance'], legShip).code, 0);
  assert.equal(JSON.parse(run(['status'], legShip).stdout).phase, 'done');

  const legReflect = await mkdtemp(path.join(tmpdir(), 'kelin-leg-reflect-'));
  const rawReflect = JSON.stringify({ runId: 'lr', mode: 'light', phase: 'reflect', history: [] });
  await artifact(legReflect, 'state.json', rawReflect);
  assert.equal(JSON.parse(run(['status'], legReflect).stdout).phase, 'done');
  assert.equal(await readFile(path.join(legReflect, '.kelin', 'state.json'), 'utf8'), rawReflect);
  assert.equal(checkWorkflow(legReflect, { target: path.join(legReflect, 'any.ts') }).error, undefined);
  assert.equal(run(['advance'], legReflect).code, 1, 'already at done after reflect->done migration');
  await artifact(legReflect, 'state.json', rawReflect);
  const reInit = run(['init', '--mode', 'light'], legReflect);
  assert.equal(reInit.code, 0, reInit.stdout);
  assert.match(JSON.parse(reInit.stdout).archived || '', /\.kelin\/history\//, 'init must archive legacy light reflect run');

  // 6. Split mode exports, zero retired activeSkills, and workflow isHighRiskPath coverage for split/dev gate modules
  const modeMod = await import('../skills/kelin-mode/scripts/mode.mjs');
  assert.deepEqual(Object.keys(modeMod).sort(), ['PHASES_BY_MODE', 'PHASE_TABLE', 'phaseMeta', 'resolvePhase', 'routeTask', 'runSetup']);
  const retired = new Set([
    'kelin-goal', 'kelin-blast-radius', 'kelin-tdd', 'kelin-test-audit', 'kelin-loop',
    'kelin-decision-log', 'kelin-verify-stack', 'kelin-health', 'kelin-docs', 'kelin-evals',
  ]);
  for (const [m, phases] of Object.entries(modeMod.PHASES_BY_MODE)) {
    for (const p of phases) {
      for (const s of modeMod.phaseMeta(p, m).activeSkills) {
        assert.equal(retired.has(s), false, `retired skill ${s} found in ${m}/${p}`);
      }
    }
  }
  for (const p of [
    'dev/health.mjs', 'dev/docs/doc-guards.mjs', 'dev/verify-stack/scripts/offline-check.mjs',
    'skills/kelin-mode/scripts/mode-state.mjs', 'skills/kelin-mode/scripts/mode-route.mjs',
    'skills/kelin-mode/scripts/mode-setup.mjs', 'skills/kelin-safety/scripts/shell-parse.mjs',
    'skills/kelin-release/scripts/receipt-verify.mjs',
  ]) {
    assert.equal(isHighRiskPath(p), true, `workflow.mjs must flag ${p} as high-risk`);
  }
});

test('feature/fix map makes scope.md optional while legacy/audit still require feature-map.json', async () => {
  for (const mode of ['feature', 'fix']) {
    const root = await mkdtemp(path.join(tmpdir(), `kelin-opt-scope-${mode}-`));
    const initJson = JSON.parse(run(['init', '--mode', mode], root).stdout);
    assert.equal(initJson.next, 'map');
    assert.deepEqual(initJson.required, []);

    const toMap = run(['advance'], root);
    assert.equal(toMap.code, 0, toMap.stdout);
    const mapPayload = JSON.parse(toMap.stdout);
    assert.equal(mapPayload.phase, 'map');
    assert.equal(mapPayload.advanced, undefined, 'plain advance keeps single-step response shape');

    const mapStatus = JSON.parse(run(['status'], root).stdout);
    assert.equal(mapStatus.ok, true);
    assert.deepEqual(mapStatus.missing, []);

    const toDesign = run(['advance'], root);
    assert.equal(toDesign.code, 0, toDesign.stdout);
    assert.equal(JSON.parse(toDesign.stdout).phase, 'design');
    assert.equal(existsSync(path.join(root, '.kelin', 'scope.md')), false);
  }

  // Empty scope.md in feature is still cleanly caught
  const emptyScopeRoot = await mkdtemp(path.join(tmpdir(), 'kelin-empty-scope-'));
  assert.equal(run(['init', '--mode', 'feature'], emptyScopeRoot).code, 0);
  assert.equal(run(['advance'], emptyScopeRoot).code, 0);
  await artifact(emptyScopeRoot, 'scope.md', '  \n');
  const blockedEmpty = run(['advance'], emptyScopeRoot);
  assert.equal(blockedEmpty.code, 1);
  assert.match(blockedEmpty.stdout, /scope\.md \(empty\)/);

  // legacy and audit strictly require valid feature-map.json + map-check.mjs
  for (const mode of ['legacy', 'audit']) {
    const root = await mkdtemp(path.join(tmpdir(), `kelin-req-map-${mode}-`));
    assert.equal(run(['init', '--mode', mode], root).code, 0);
    assert.equal(run(['advance'], root).code, 0);
    await artifact(root, 'scope.md', 'src/a.mjs\n');
    const blocked = run(['advance'], root);
    assert.equal(blocked.code, 1, `${mode} map must still require feature-map.json`);
    assert.match(blocked.stdout, /feature-map\.json/);
  }
});

test('advance --to supports allowlisted gate-free transitions, records history, supports rewind/resume, and refuses every gated phase', async () => {
  // 1. Happy path: feature intake -> map -> design via --to design, then rewind & resume
  const featRoot = await mkdtemp(path.join(tmpdir(), 'kelin-to-feat-'));
  assert.equal(run(['init', '--mode', 'feature'], featRoot).code, 0);
  const fastDesign = run(['advance', '--to', 'design'], featRoot);
  assert.equal(fastDesign.code, 0, fastDesign.stdout);
  const fastJson = JSON.parse(fastDesign.stdout);
  assert.equal(fastJson.ok, true);
  assert.equal(fastJson.phase, 'design');
  assert.deepEqual(fastJson.advanced, ['map', 'design']);
  const featState = JSON.parse(await readFile(path.join(featRoot, '.kelin', 'state.json'), 'utf8'));
  assert.deepEqual(featState.history.map((h) => h.phase), ['intake', 'map', 'design']);

  const resumed = JSON.parse(run(['route', '--task', '继续'], featRoot).stdout);
  assert.equal(resumed.resume.phase, 'design');
  assert.equal(run(['rewind', '--reason', 'recheck map'], featRoot).code, 0);
  assert.equal(JSON.parse(run(['status'], featRoot).stdout).phase, 'map');
  assert.equal(run(['advance', '--to=design'], featRoot).code, 0);
  assert.equal(JSON.parse(run(['status'], featRoot).stdout).phase, 'design');

  // 2. Happy path: fix intake -> map -> design and reflect -> done (plus legacy/audit reflect -> done)
  const fixRoot = await mkdtemp(path.join(tmpdir(), 'kelin-to-fix-'));
  assert.equal(run(['init', '--mode', 'fix'], fixRoot).code, 0);
  const fixToDesign = run(['advance', '--to', 'design'], fixRoot);
  assert.equal(fixToDesign.code, 0, fixToDesign.stdout);
  assert.deepEqual(JSON.parse(fixToDesign.stdout).advanced, ['map', 'design']);

  for (const mode of ['feature', 'fix', 'legacy', 'audit']) {
    const reflRoot = await mkdtemp(path.join(tmpdir(), `kelin-to-done-${mode}-`));
    await artifact(reflRoot, 'state.json', JSON.stringify({
      runId: `r-${mode}`, mode, phase: 'reflect', history: [{ phase: 'reflect', at: new Date().toISOString() }],
    }));
    const toDone = run(['advance', '--to', 'done'], reflRoot);
    assert.equal(toDone.code, 0, `${mode} reflect --to done failed: ${toDone.stdout}`);
    assert.equal(JSON.parse(toDone.stdout).phase, 'done');
    assert.deepEqual(JSON.parse(toDone.stdout).advanced, ['done']);
    const saved = JSON.parse(await readFile(path.join(reflRoot, '.kelin', 'state.json'), 'utf8'));
    assert.deepEqual(saved.history.map((h) => h.phase), ['reflect', 'done']);
  }

  // Legacy audit state at old 'ship' phase migrates to 'reflect' and advances --to done cleanly
  const migAuditRoot = await mkdtemp(path.join(tmpdir(), 'kelin-to-migaudit-'));
  await artifact(migAuditRoot, 'state.json', JSON.stringify({ runId: 'ra', mode: 'audit', phase: 'ship', history: [] }));
  const migDone = run(['advance', '--to', 'done'], migAuditRoot);
  assert.equal(migDone.code, 0, migDone.stdout);
  assert.equal(JSON.parse(migDone.stdout).phase, 'done');

  // 3. Intermediate inspect() failure stops immediately at map and records only succeeded steps
  const failMidRoot = await mkdtemp(path.join(tmpdir(), 'kelin-to-midfail-'));
  assert.equal(run(['init', '--mode', 'feature'], failMidRoot).code, 0);
  await artifact(failMidRoot, 'scope.md', '   \n');
  const midFail = run(['advance', '--to', 'design'], failMidRoot);
  assert.equal(midFail.code, 1);
  const midJson = JSON.parse(midFail.stdout);
  assert.equal(midJson.ok, false);
  assert.equal(midJson.phase, 'map');
  assert.deepEqual(midJson.advanced, ['map']);
  assert.ok(midJson.missing.some((m) => m.includes('scope.md (empty)')));
  const midState = JSON.parse(await readFile(path.join(failMidRoot, '.kelin', 'state.json'), 'utf8'));
  assert.equal(midState.phase, 'map');
  assert.deepEqual(midState.history.map((h) => h.phase), ['intake', 'map']);

  // 4. Refusal to bypass or skip ANY gated phase in feature (zero state mutation)
  const refuseRoot = await mkdtemp(path.join(tmpdir(), 'kelin-to-refuse-'));
  assert.equal(run(['init', '--mode', 'feature'], refuseRoot).code, 0);
  for (const target of ['build', 'verify', 'review', 'refine', 'ship', 'reflect', 'done']) {
    const res = run(['advance', '--to', target], refuseRoot);
    assert.equal(res.code, 1, `intake --to ${target} must be refused`);
    const payload = JSON.parse(res.stdout);
    assert.equal(payload.ok, false);
    assert.equal(payload.phase, 'intake');
    assert.match(payload.error, /^[\x20-\x7E]{1,160}$/);
    assert.doesNotMatch(payload.error, /[`<>]/);
  }
  assert.equal(JSON.parse(run(['status'], refuseRoot).stdout).phase, 'intake');

  // Even when all artifacts for a gated phase are valid, --to MUST NOT bypass gated phases
  assert.equal(run(['advance', '--to', 'design'], refuseRoot).code, 0);
  await writeReviewedPlan(refuseRoot, validStandardPlan);
  for (const [phase, nextTarget] of [
    ['design', 'build'],
    ['build', 'verify'],
    ['verify', 'review'],
    ['review', 'refine'],
    ['refine', 'ship'],
    ['ship', 'reflect'],
  ]) {
    assert.equal(JSON.parse(run(['status'], refuseRoot).stdout).phase, phase);
    if (phase === 'verify') await writeValidAcceptance(refuseRoot);
    if (phase === 'review') await artifact(refuseRoot, 'review.md', '---\nverdict: clean\n---\n无 P0/P1\n');
    const refusedSingle = run(['advance', '--to', nextTarget], refuseRoot);
    assert.equal(refusedSingle.code, 1, `${phase} --to ${nextTarget} must be refused`);
    const refusedDone = run(['advance', '--to', 'done'], refuseRoot);
    assert.equal(refusedDone.code, 1, `${phase} --to done must be refused`);
    assert.equal(JSON.parse(run(['status'], refuseRoot).stdout).phase, phase);
    assert.equal(run(['advance'], refuseRoot).code, 0, `plain single-step advance must still pass ${phase}`);
  }
  assert.equal(JSON.parse(run(['status'], refuseRoot).stdout).phase, 'reflect');
  assert.equal(run(['advance', '--to', 'done'], refuseRoot).code, 0);
  assert.equal(JSON.parse(run(['status'], refuseRoot).stdout).phase, 'done');

  // 5. Refusal on legacy/audit map, light, and lightweight playbooks
  for (const [mode, target] of [
    ['legacy', 'design'],
    ['legacy', 'map'],
    ['audit', 'audit'],
    ['audit', 'done'],
    ['light', 'verify'],
    ['light', 'done'],
    ['investigate', 'done'],
    ['prototype', 'done'],
    ['resume', 'done'],
    ['babysit', 'done'],
  ]) {
    const dir = await mkdtemp(path.join(tmpdir(), `kelin-to-no-${mode}-`));
    assert.equal(run(['init', '--mode', mode], dir).code, 0);
    const res = run(['advance', '--to', target], dir);
    assert.equal(res.code, 1, `${mode} intake --to ${target} must be refused`);
    assert.equal(JSON.parse(run(['status'], dir).stdout).phase, 'intake');
  }

  // 6. Malformed/invalid --to arguments, backward/same-phase targets, and active background writer on reflect
  const badArgsRoot = await mkdtemp(path.join(tmpdir(), 'kelin-to-badargs-'));
  assert.equal(run(['init', '--mode', 'feature'], badArgsRoot).code, 0);
  assert.equal(run(['advance', '--to'], badArgsRoot).code, 2);
  assert.equal(run(['advance', '--to='], badArgsRoot).code, 2);
  assert.equal(run(['advance', '--to', 'nonexistent'], badArgsRoot).code, 2);
  assert.equal(run(['advance', '--to', 'map', '--to', 'design'], badArgsRoot).code, 2);
  assert.equal(run(['advance', '--to', 'design'], badArgsRoot).code, 0);
  assert.equal(run(['advance', '--to', 'design'], badArgsRoot).code, 1, 'same-phase --to must be refused');
  assert.equal(run(['advance', '--to', 'intake'], badArgsRoot).code, 1, 'backward --to must be refused');

  // Active background writer lock blocks reflect --to done
  const writerRoot = await mkdtemp(path.join(tmpdir(), 'kelin-to-writer-'));
  const fakeHome = await mkdtemp(path.join(tmpdir(), 'kelin-to-home-'));
  const { realpathSync } = await import('node:fs');
  await artifact(writerRoot, 'state.json', JSON.stringify({ runId: 'rw', mode: 'feature', phase: 'reflect', history: [] }));
  const rootHash = createHash('sha256').update(realpathSync(writerRoot)).digest('hex').slice(0, 32);
  const jobDir = path.join(fakeHome, '.kelin', 'jobs', rootHash);
  await mkdir(jobDir, { recursive: true });
  await writeFile(path.join(jobDir, 'writer'), 'a'.repeat(32));
  let writerBlockedCode = 0;
  let writerBlockedOut = '';
  try {
    writerBlockedOut = execFileSync(process.execPath, [script, 'advance', '--to', 'done', '--root', writerRoot], {
      encoding: 'utf8',
      env: { ...process.env, HOME: fakeHome },
    });
  } catch (error) {
    writerBlockedCode = error.status ?? 1;
    writerBlockedOut = `${error.stdout || ''}${error.stderr || ''}`;
  }
  assert.equal(writerBlockedCode, 1, 'active background writer must block reflect --to done');
  assert.match(writerBlockedOut, /Background writer/);
});

test('mode advance (review -> refine -> ship) and preflight --strict-gates --require-review enforce .kelin/review-gate.json end-to-end', async () => {
  const reviewCheckScript = path.resolve(import.meta.dirname, '..', 'skills', 'kelin-review', 'scripts', 'review-check.mjs');
  const preflightScript = path.resolve(import.meta.dirname, '..', 'skills', 'kelin-ship', 'scripts', 'preflight.mjs');
  const root = await mkdtemp(path.join(tmpdir(), 'kelin-mode-review-gate-'));
  const gitIn = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  gitIn(['init', '-q', '-b', 'feat/review-gate-e2e']);
  gitIn(['config', 'user.email', 'm@example.invalid']);
  gitIn(['config', 'user.name', 'm']);
  await writeFile(path.join(root, '.gitignore'), '.kelin/*\n!.kelin/ci/\n');
  await writeFile(path.join(root, 'a.mjs'), 'export const a = 1;\n');
  gitIn(['add', '-A']);
  gitIn(['commit', '-qm', 'init']);

  assert.equal(run(['init', '--mode', 'feature'], root).code, 0);
  assert.equal(run(['advance', '--to', 'design'], root).code, 0);
  await writeReviewedPlan(root, validStandardPlan);
  assert.equal(run(['advance'], root).code, 0);
  assert.equal(run(['advance'], root).code, 0);
  await writeValidAcceptance(root);
  assert.equal(run(['advance'], root).code, 0);
  assert.equal(JSON.parse(run(['status'], root).stdout).phase, 'review');

  // Missing gate reports review-gate.json
  const missingGate = run(['advance'], root);
  assert.equal(missingGate.code, 1);
  assert.match(missingGate.stdout, /review-gate\.json/);

  // Open P1 blocks review->refine
  await artifact(root, 'review-gate.json', JSON.stringify({
    verdict: 'findings',
    intent: 'e2e review gate',
    reviewers: [{ name: 'codex', status: 'findings', model: null }],
    findings: [{ id: 'F1', severity: 'P1', file: 'a.mjs', line: 1, summary: 'crash on null', status: 'open', resolution: null }],
    checked: ['tests'],
    report: null,
  }));
  const p1Blocked = run(['advance'], root);
  assert.equal(p1Blocked.code, 1);
  assert.match(p1Blocked.stdout, /blocking-finding/);

  // Closed P1 without resolution blocks fail-closed
  await artifact(root, 'review-gate.json', JSON.stringify({
    verdict: 'clean',
    intent: 'e2e review gate',
    reviewers: [{ name: 'codex', status: 'clean', model: null }],
    findings: [{ id: 'F1', severity: 'P1', file: 'a.mjs', line: 1, summary: 'crash on null', status: 'fixed', resolution: null }],
    checked: ['tests'],
    report: null,
  }));
  const noResBlocked = run(['advance'], root);
  assert.equal(noResBlocked.code, 1);
  assert.match(noResBlocked.stdout, /missing-resolution/);

  // Valid findings gate (P1 fixed with resolution, P2 open) + --write --render -> advances review -> refine -> ship -> reflect -> done!
  await artifact(root, 'review-gate.json', JSON.stringify({
    verdict: 'findings',
    intent: 'e2e review gate',
    reviewers: [{ name: 'codex', status: 'findings', model: null }],
    findings: [
      { id: 'F1', severity: 'P1', file: 'a.mjs', line: 1, summary: 'crash on null', status: 'fixed', resolution: 'added null guard and unit test' },
      { id: 'F2', severity: 'P2', file: 'a.mjs', line: 1, summary: 'minor naming nit', status: 'open', resolution: null },
    ],
    checked: ['unit tests', 'security'],
    report: '.kelin/review.md',
  }));
  const stampOut = execFileSync(process.execPath, [reviewCheckScript, '--root', root, '--write', '--render'], { cwd: root, encoding: 'utf8' });
  const stampJson = JSON.parse(stampOut);
  assert.equal(stampJson.status, 'CURRENT');
  assert.equal(stampJson.sourceKind, 'json-gate');
  assert.deepEqual(stampJson.openCounts, { p0: 0, p1: 0, p2: 1, p3: 0 });

  // Editing rendered companion review.md blocks advance as stale
  await artifact(root, 'review.md', '# Tampered prose\n');
  const staleMd = run(['advance'], root);
  assert.equal(staleMd.code, 1);
  assert.match(staleMd.stdout, /companion report changed/);

  // Re-render & re-stamp cleanly -> advance review -> refine -> ship -> preflight passes -> reflect -> done
  execFileSync(process.execPath, [reviewCheckScript, '--root', root, '--write', '--render'], { cwd: root, encoding: 'utf8' });
  assert.equal(JSON.parse(run(['advance'], root).stdout).phase, 'refine');
  assert.equal(JSON.parse(run(['advance'], root).stdout).phase, 'ship');

  const preflightOut = execFileSync(process.execPath, [preflightScript, '--root', root, '--strict-gates', '--require-review'], { cwd: root, encoding: 'utf8' });
  const preflightJson = JSON.parse(preflightOut);
  assert.equal(preflightJson.ok, true, preflightOut);
  assert.equal(preflightJson.review.status, 'CURRENT');

  assert.equal(JSON.parse(run(['advance'], root).stdout).phase, 'reflect');
  assert.equal(JSON.parse(run(['advance'], root).stdout).phase, 'done');

  // Next init archives review-gate.json into .kelin/history/
  const nextInit = JSON.parse(run(['init', '--mode', 'light'], root).stdout);
  assert.equal(existsSync(path.join(root, nextInit.archived, 'review-gate.json')), true);
  assert.equal(existsSync(path.join(root, '.kelin', 'review-gate.json')), false);
});

test('mode advance in non-Git repo accepts pure JSON .kelin/review-gate.json with free-form review.md and blocks invalid JSON', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'kelin-mode-nogit-gate-'));
  assert.equal(run(['init', '--mode', 'feature'], root).code, 0);
  assert.equal(run(['advance', '--to', 'design'], root).code, 0);
  await writeReviewedPlan(root, validStandardPlan);
  assert.equal(run(['advance'], root).code, 0);
  assert.equal(run(['advance'], root).code, 0);
  await writeValidAcceptance(root);
  assert.equal(run(['advance'], root).code, 0);

  await artifact(root, 'review-gate.json', '{broken');
  const badJson = run(['advance'], root);
  assert.equal(badJson.code, 1);
  assert.match(badJson.stdout, /invalid JSON/);

  await artifact(root, 'review.md', '# Recap\n上轮 P1 全部修完，此处自由提及 P1 不再触发误报。\n');
  await artifact(root, 'review-gate.json', JSON.stringify({
    verdict: 'clean',
    intent: 'non-git gate check',
    reviewers: [{ name: 'subagent', status: 'ok', model: null }],
    findings: [{ id: 'R1', severity: 'P1', summary: 'old issue', status: 'fixed', resolution: 'verified fixed' }],
    checked: ['logic'],
    report: '.kelin/review.md',
  }));
  assert.equal(JSON.parse(run(['advance'], root).stdout).phase, 'refine');
});
