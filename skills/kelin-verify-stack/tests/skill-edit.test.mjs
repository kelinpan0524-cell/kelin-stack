import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const bill = path.resolve(import.meta.dirname, '..', '..', 'kelin-evals', 'scripts', 'skill-bill.mjs');
const drift = path.resolve(import.meta.dirname, '..', '..', 'kelin-evals', 'scripts', 'drift-check.mjs');
const skillEval = path.resolve(import.meta.dirname, '..', '..', 'kelin-evals', 'scripts', 'skill-eval.mjs');

const run = (script, args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

test('drift-check verifies every referenced script exists', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-drift-'));
  await mkdir(path.join(dir, 'skills', 'a', 'scripts'), { recursive: true });
  await writeFile(path.join(dir, 'skills', 'a', 'scripts', 'x.mjs'), 'export {};\n');
  await writeFile(path.join(dir, 'skills', 'a', 'SKILL.md'), 'Run `node "$SKILL_DIR"/scripts/x.mjs`.\n');

  const clean = run(drift, ['--root', dir]);
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);

  await writeFile(path.join(dir, 'skills', 'a', 'SKILL.md'), 'Run `node "$SKILL_DIR"/scripts/missing.mjs`.\n');
  const broken = run(drift, ['--root', dir]);
  assert.equal(broken.status, 1);
  assert.match(broken.stdout, /missing\.mjs/);

  await writeFile(path.join(dir, 'skills', 'a', 'SKILL.md'), 'Run `node skills/a/scripts/x.mjs`.\n');
  const repoRelative = run(drift, ['--root', dir]);
  assert.equal(repoRelative.status, 1);
  assert.match(repoRelative.stdout, /repo-relative invocation/);
});

test('skill-bill flags a skill that grew more than 10 percent', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-bill-'));
  await mkdir(path.join(dir, 'skills', 'a'), { recursive: true });
  const file = path.join(dir, 'skills', 'a', 'SKILL.md');
  await writeFile(file, 'x'.repeat(100));
  const git = (args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  git(['init', '-q']);
  git(['config', 'user.email', 'bill@example.invalid']);
  git(['config', 'user.name', 'bill']);
  git(['add', '-A']);
  git(['commit', '-qm', 'baseline']);

  await writeFile(file, 'x'.repeat(200));
  const result = run(bill, ['--root', dir, '--check']);
  assert.equal(result.status, 1);
  const payload = JSON.parse(result.stdout);
  assert.ok(payload.due.includes('a'));
  assert.ok(payload.rows.find((row) => row.name === 'a').deltaPct > 10);
});

test('skill-bill compares a committed branch against origin/main', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-bill-branch-'));
  await mkdir(path.join(dir, 'skills', 'a'), { recursive: true });
  const file = path.join(dir, 'skills', 'a', 'SKILL.md');
  await writeFile(file, 'x'.repeat(100));
  const git = (args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  git(['init', '-q']);
  git(['config', 'user.email', 'bill@example.invalid']);
  git(['config', 'user.name', 'bill']);
  git(['add', '-A']);
  git(['commit', '-qm', 'baseline']);
  git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  git(['checkout', '-qb', 'feat/x']);

  await writeFile(file, 'x'.repeat(200));
  git(['add', '-A']);
  git(['commit', '-qm', 'grow']);
  const result = run(bill, ['--root', dir, '--check']);
  assert.equal(result.status, 1);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.base, 'origin/main');
  assert.ok(payload.due.includes('a'));
});

test('skill-eval validates positive cues, negativeCases schema, and static cue zero-collision', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-eval-neg-'));
  await mkdir(path.join(dir, 'skills', 'kelin-demo'), { recursive: true });
  await mkdir(path.join(dir, 'evals'), { recursive: true });
  await writeFile(
    path.join(dir, 'skills', 'kelin-demo', 'SKILL.md'),
    '---\nname: kelin-demo\ndescription: 用于演示验收断言流程\ndisable-model-invocation: true\n---\n\n# Demo\n',
  );
  const triggerPath = path.join(dir, 'evals', 'trigger-evals.json');

  await writeFile(
    triggerPath,
    JSON.stringify({
      cases: [{ query: '帮我跑一下验收断言', expect: 'kelin-demo', cues: ['验收断言'] }],
      negativeCases: [{ query: 'HTTP 429 是什么意思', expect: null, reason: 'concept only' }],
    }),
  );
  const clean = run(skillEval, ['--root', dir]);
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  const cleanJson = JSON.parse(clean.stdout);
  assert.equal(cleanJson.positiveCases, 1);
  assert.equal(cleanJson.negativeCases, 1);
  assert.match(cleanJson.note, /does not replace live host trigger verification/i);

  await writeFile(
    triggerPath,
    JSON.stringify({
      cases: [{ query: '帮我跑一下验收断言', expect: 'kelin-demo', cues: ['验收断言'] }],
      negativeCases: [{ query: '讲一下什么是验收断言概念', expect: null, reason: 'collides' }],
    }),
  );
  const collided = run(skillEval, ['--root', dir]);
  assert.equal(collided.status, 1);
  assert.match(collided.stdout, /negative-cue-collision/);

  await writeFile(
    triggerPath,
    JSON.stringify({
      cases: [{ query: '帮我跑一下验收断言', expect: 'kelin-demo', cues: ['验收断言'] }],
      negativeCases: [{ query: '随便问个问题', expect: 'kelin-demo', reason: '' }],
    }),
  );
  const badSchema = run(skillEval, ['--root', dir]);
  assert.equal(badSchema.status, 1);
  assert.match(badSchema.stdout, /negative-expect-not-null/);
  assert.match(badSchema.stdout, /negative-missing-reason/);
});
