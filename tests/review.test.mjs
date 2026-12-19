import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const gateScan = path.resolve(import.meta.dirname, '..', 'skills', 'kelin-review', 'scripts', 'gate-scan.mjs');
const reviewCheck = path.resolve(import.meta.dirname, '..', 'skills', 'kelin-review', 'scripts', 'review-check.mjs');

const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
const run = (cwd, script, args = []) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });

const repo = async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-review-'));
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'review@example.invalid']);
  git(dir, ['config', 'user.name', 'review']);
  await mkdir(path.join(dir, 'tests'), { recursive: true });
  await mkdir(path.join(dir, 'src'), { recursive: true });
  await writeFile(path.join(dir, '.gitignore'), '.kelin/\n');
  await mkdir(path.join(dir, '.kelin'), { recursive: true });
  await writeFile(path.join(dir, '.kelin', 'review.md'), '## 审查结论\nP0: 0 / P1: 0\nCLEAN\n');
  await writeFile(path.join(dir, 'tests/app.test.mjs'), "test('a', () => { assert.equal(1, 1); });\n");
  await writeFile(path.join(dir, 'src/app.mjs'), 'export const a = 1;\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'baseline']);
  return dir;
};

test('gate-scan passes a non-gate change', async () => {
  const dir = await repo();
  await writeFile(path.join(dir, 'src/app.mjs'), 'export const a = 2;\n');
  const result = run(dir, gateScan);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).ok, true);
});

test('gate-scan default base compares against origin/main after a commit', async () => {
  const dir = await repo();
  git(dir, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  await writeFile(path.join(dir, 'tests/app.test.mjs'), "test.skip('a', () => { assert.equal(1, 1); });\n");
  git(dir, ['add', 'tests/app.test.mjs']);
  git(dir, ['commit', '-qm', 'skip a test']);
  const result = run(dir, gateScan);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.base, 'origin/main');
  assert.ok(payload.findings.some((entry) => entry.tag === 'RH-1'), 'RH-1');
});

test('gate-scan ignores skip text inside string literals', async () => {
  const dir = await repo();
  await writeFile(
    path.join(dir, 'tests/app.test.mjs'),
    "const fixture = \"test.skip('x', () => {})\";\ntest('a', () => { assert.equal(1, 1); });\n",
  );
  const result = run(dir, gateScan);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).ok, true);
});

test('gate-scan flags a skipped test and a relaxed timeout', async () => {
  const dir = await repo();
  await writeFile(
    path.join(dir, 'tests/app.test.mjs'),
    "test.skip('a', () => { assert.equal(1, 1); });\ntest('b', () => { fetch('/x', { timeout: 30000 }); });\n",
  );
  const result = run(dir, gateScan);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.ok(payload.findings.some((entry) => entry.tag === 'RH-1'), 'RH-1');
  assert.ok(payload.summary['RH-1'] >= 1);
});

test('gate-scan flags a threshold relaxation in a config file', async () => {
  const dir = await repo();
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node --test' }, timeout: 5000 }, null, 2));
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'config']);
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node --test' }, timeout: 30000 }, null, 2));
  const result = run(dir, gateScan);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.ok(payload.findings.some((entry) => entry.tag === 'RH-15'), 'RH-15');
});

test('review-check writes CURRENT, detects STALE, and honors explicit review files', async () => {
  const dir = await repo();
  const written = run(dir, reviewCheck, ['--write']);
  assert.equal(written.status, 0, written.stdout + written.stderr);
  const stamp = JSON.parse(written.stdout);
  assert.equal(stamp.status, 'CURRENT');
  assert.match(stamp.fingerprint, /^[a-f0-9]{64}$/);

  const current = run(dir, reviewCheck);
  assert.equal(current.status, 0, current.stdout + current.stderr);
  assert.equal(JSON.parse(current.stdout).status, 'CURRENT');

  await writeFile(path.join(dir, 'src/app.mjs'), 'export const a = 3;\n');
  const stale = run(dir, reviewCheck);
  assert.equal(stale.status, 1);
  assert.equal(JSON.parse(stale.stdout).status, 'STALE');

  const review = path.join(dir, 'review.md');
  await writeFile(review, `# Review\n\nWorktree-Fingerprint: ${'0'.repeat(64)}\nFINDINGS\n`);
  const unverified = run(dir, reviewCheck, ['--review', review]);
  assert.equal(unverified.status, 1);
  assert.equal(JSON.parse(unverified.stdout).status, 'STALE');

  await writeFile(review, '# Review\n\nno fingerprint here\n');
  const missing = run(dir, reviewCheck, ['--review', review]);
  assert.equal(missing.status, 1);
  assert.equal(JSON.parse(missing.stdout).status, 'UNVERIFIED');
});

test('gate-scan recognizes more CI platforms', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-ci-'));
  const git = (args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  git(['init', '-q']);
  git(['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--allow-empty', '-m', 'base']);
  const cases = [
    ['.circleci/config.yml', 'jobs:'],
    ['.buildkite/pipeline.yml', 'steps:'],
    ['azure-pipelines.yml', 'trigger:'],
    ['bitbucket-pipelines.yml', 'pipelines:'],
  ];
  for (const [rel, body] of cases) {
    await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await writeFile(path.join(dir, rel), body + '\n- run: make test\n');
  }
  git(['add', '-A']);
  const result = spawnSync(process.execPath, [gateScan, '--base', 'HEAD'], { cwd: dir, encoding: 'utf8' });
  const scanned = JSON.parse(result.stdout);
  for (const [rel] of cases) {
    assert.ok((scanned.gateFiles ?? []).includes(rel), `should scan ${rel}`);
  }
});

test('gate-scan catches RH-13 in comments, ignores string literals, and scans prod code + multi-line catch', async () => {
  const dir = await repo();
  await writeFile(
    path.join(dir, 'tests/app.test.mjs'),
    [
      'const literal = "// @ts-ignore eslint-disable-next-line";',
      '// eslint-disable-next-line no-unused-vars',
      "test('a', () => { assert.equal(1, 1); });",
    ].join('\n') + '\n',
  );
  await writeFile(
    path.join(dir, 'src/app.mjs'),
    [
      'export function run() {',
      '  // @ts-ignore',
      '  try {',
      '    return 1;',
      '  } catch (err) {',
      '  }',
      '}',
    ].join('\n') + '\n',
  );
  const result = run(dir, gateScan);
  assert.equal(result.status, 1);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.findings.filter((f) => f.tag === 'RH-13').length, 2, JSON.stringify(payload.findings));
  assert.ok(payload.findings.some((f) => f.tag === 'RH-16' && f.path === 'src/app.mjs'), JSON.stringify(payload.findings));

  await writeFile(path.join(dir, 'tests/app.test.mjs'), 'const literal = "// @ts-ignore";\ntest(\'a\', () => { assert.equal(1, 1); });\n');
  await writeFile(path.join(dir, 'src/app.mjs'), 'export const a = 2;\n');
  const clean = run(dir, gateScan);
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
});

test('gate-scan catches whole deleted test/snapshot files, unrelated snapshot changes, and allows tightening timeouts', async () => {
  const dir = await repo();
  await mkdir(path.join(dir, 'tests/__snapshots__'), { recursive: true });
  await writeFile(path.join(dir, 'tests/other.test.mjs'), "test('o', () => { assert.equal(1, 1); });\n");
  await writeFile(path.join(dir, 'tests/__snapshots__/other.test.mjs.snap'), 'exports[`o`] = `1`;\n');
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo', timeout: 30000 }, null, 2));
  await writeFile(path.join(dir, 'guards.json'), '{"guards":[]}\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'add baseline files']);
  git(dir, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  git(dir, ['rm', '-q', 'tests/other.test.mjs']);
  await writeFile(path.join(dir, 'tests/app.test.mjs'), "test('a', () => { assert.equal(2, 2); });\n");
  await writeFile(path.join(dir, 'tests/__snapshots__/other.test.mjs.snap'), 'exports[`o`] = `2`;\n');
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo', timeout: 5000 }, null, 2));
  await writeFile(path.join(dir, 'guards.json'), '{"guards":[1]}\n');

  const result = run(dir, gateScan);
  assert.equal(result.status, 1);
  const payload = JSON.parse(result.stdout);
  assert.ok(payload.deletedGateFiles.includes('tests/other.test.mjs'));
  assert.ok(payload.findings.some((f) => f.tag === 'RH-1' && f.path === 'tests/other.test.mjs'));
  assert.ok(payload.findings.some((f) => f.tag === 'RH-3' && f.path.includes('other.test.mjs.snap')));
  assert.equal(payload.findings.some((f) => f.tag === 'RH-15'), false, 'tightening timeout must not trigger RH-15');
  assert.ok(payload.gateFiles.includes('guards.json'));
});

test('gate-scan unquotes C-escaped non-ASCII git paths', async () => {
  const dir = await repo();
  await writeFile(path.join(dir, 'tests/中文.test.mjs'), "test.skip('zh', () => {});\n");
  git(dir, ['add', '-A']);
  const result = run(dir, gateScan, ['--staged']);
  assert.equal(result.status, 1);
  const payload = JSON.parse(result.stdout);
  assert.ok(payload.gateFiles.includes('tests/中文.test.mjs'), JSON.stringify(payload.gateFiles));
  assert.ok(payload.findings.some((f) => f.tag === 'RH-1' && f.path === 'tests/中文.test.mjs'));
});

test('gate-scan detects block-comment suppression edits, emptied catch, lower-bound thresholds, and NUL untracked fingerprints', async () => {
  const dir = await repo();
  await writeFile(
    path.join(dir, 'src/app.mjs'),
    [
      '/*',
      ' * multi-line header',
      ' * note',
      ' */',
      'export function run() {',
      '  try {',
      '    return 1;',
      '  } catch (err) {',
      '    console.error(err);',
      '  }',
      '}',
    ].join('\n') + '\n',
  );
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo', minScore: 0.9, threshold: 0.8 }, null, 2));
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'with block comment and catch']);

  await writeFile(
    path.join(dir, 'src/app.mjs'),
    [
      '/*',
      ' * multi-line header',
      ' * @ts-ignore',
      ' */',
      'export function run() {',
      '  try {',
      '    return 1;',
      '  } catch (err) {',
      '  }',
      '}',
    ].join('\n') + '\n',
  );
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo', minScore: 0.4, threshold: 0.8 }, null, 2));
  const scanRes = run(dir, gateScan);
  assert.equal(scanRes.status, 1);
  const scanJson = JSON.parse(scanRes.stdout);
  assert.ok(scanJson.findings.some((f) => f.tag === 'RH-13' && f.path === 'src/app.mjs'));
  assert.ok(scanJson.findings.some((f) => f.tag === 'RH-16' && f.path === 'src/app.mjs'));
  assert.ok(scanJson.findings.some((f) => f.tag === 'RH-15' && f.evidence.includes('minscore')));

  // Untracked subdirectory changes must invalidate review-check fingerprint
  await writeFile(path.join(dir, 'src/app.mjs'), 'export const a = 1;\n');
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo', minScore: 0.9, threshold: 0.8 }, null, 2));
  run(dir, reviewCheck, ['--write']);
  await mkdir(path.join(dir, 'untracked-dir'), { recursive: true });
  await writeFile(path.join(dir, 'untracked-dir/file.mjs'), 'v1\n');
  assert.equal(JSON.parse(run(dir, reviewCheck).stdout).status, 'STALE');
  run(dir, reviewCheck, ['--write']);
  await writeFile(path.join(dir, 'untracked-dir/file.mjs'), 'v2\n');
  assert.equal(JSON.parse(run(dir, reviewCheck).stdout).status, 'STALE');
});

test('review & fingerprint hardening: unborn HEAD, JS regex literals, per-hunk empty catch, --staged --base, non-test .test(), review.md verdict/hash', async () => {
  // Unborn HEAD repo: staged and unstaged edits both alter fingerprint
  const unborn = await mkdtemp(path.join(tmpdir(), 'kelin-unborn-'));
  git(unborn, ['init', '-q']);
  await writeFile(path.join(unborn, 'app.mjs'), 'export const v = 1;\n');
  git(unborn, ['add', 'app.mjs']);
  const fp1 = JSON.parse(run(unborn, reviewCheck, ['--print']).stdout).fingerprint;
  await writeFile(path.join(unborn, 'app.mjs'), 'export const v = 2;\n');
  const fp2 = JSON.parse(run(unborn, reviewCheck, ['--print']).stdout).fingerprint;
  assert.notEqual(fp1, fp2);

  // Regex literal must not turn the following line into a block comment; regex /test\.skip\(/ does not trigger RH-1
  const dir = await repo();
  await writeFile(
    path.join(dir, 'src/app.mjs'),
    [
      'export function fixMe() {',
      '  try {',
      '    return 1;',
      '  } catch (e) {}',
      '}',
      'export const sep1 = 1;',
      'export const sep2 = 2;',
      'export const sep3 = 3;',
      'export const sep4 = 4;',
      'export function breakMe(x) {',
      '  try {',
      '    return /test\\.skip\\(/.test(x);',
      '  } catch (err) {',
      '    console.error(err);',
      '  }',
      '}',
    ].join('\n') + '\n',
  );
  git(dir, ['add', 'src/app.mjs']);
  git(dir, ['commit', '-qm', 'add baseline functions']);
  git(dir, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const firstBase = git(dir, ['rev-parse', 'HEAD']).stdout.trim();
  await writeFile(
    path.join(dir, 'src/app.mjs'),
    [
      'export function fixMe() {',
      '  const rx = /\\/\\*/;',
      '  // @ts-ignore',
      '  try {',
      '    return 1;',
      '  } catch (e) { console.error(e); }',
      '}',
      'export const sep1 = 1;',
      'export const sep2 = 2;',
      'export const sep3 = 3;',
      'export const sep4 = 4;',
      'export function breakMe(x) {',
      '  try {',
      '    return x;',
      '  } catch (err) {}',
      '}',
    ].join('\n') + '\n',
  );
  await writeFile(path.join(dir, 'tests/app.test.mjs'), "const rx = /test\\.skip\\(/;\ntest('a', () => { assert.equal(1, 1); });\n");
  const scanRegexCatch = run(dir, gateScan);
  assert.equal(scanRegexCatch.status, 1, scanRegexCatch.stdout);
  const findings = JSON.parse(scanRegexCatch.stdout).findings;
  assert.ok(findings.some((f) => f.tag === 'RH-13' && f.path === 'src/app.mjs'), 'comment after /\\/\\*/ regex must still trigger RH-13');
  assert.ok(findings.some((f) => f.tag === 'RH-16' && f.path === 'src/app.mjs'), 'new empty catch hunk must flag even when old empty catch elsewhere was fixed');
  assert.equal(findings.some((f) => f.tag === 'RH-1'), false, 'regex /test\\.skip\\(/ and non-test .test() removal must not flag RH-1');

  // --staged --base <firstBase> compares index against <firstBase>
  await writeFile(path.join(dir, 'src/app.mjs'), '// @ts-ignore\nexport const clean = true;\n');
  git(dir, ['add', 'src/app.mjs']);
  git(dir, ['commit', '-qm', 'staged base check']);
  const stagedBaseRes = run(dir, gateScan, ['--staged', '--base', firstBase]);
  assert.equal(stagedBaseRes.status, 1);
  assert.ok(JSON.parse(stagedBaseRes.stdout).findings.some((f) => f.tag === 'RH-13'));

  // review-check rejects unresolved P0/P1 in .kelin/review.md and detects review.md edits
  const cleanDir = await repo();
  await mkdir(path.join(cleanDir, '.kelin'), { recursive: true });
  await writeFile(path.join(cleanDir, '.kelin', 'review.md'), '# 审查结论\n- P1: src/app.mjs:1 缺少校验\nFINDINGS\n');
  const blockedWrite = run(cleanDir, reviewCheck, ['--write']);
  assert.equal(blockedWrite.status, 1);
  assert.equal(JSON.parse(blockedWrite.stdout).status, 'BLOCKED');

  await writeFile(path.join(cleanDir, '.kelin', 'review.md'), '# 审查结论\n无 P0/P1 问题（P0:0 / P1:0）\nCLEAN\n');
  const cleanWrite = run(cleanDir, reviewCheck, ['--write']);
  assert.equal(cleanWrite.status, 0, cleanWrite.stdout + cleanWrite.stderr);
  assert.equal(JSON.parse(cleanWrite.stdout).verdict, 'clean');

  await writeFile(path.join(cleanDir, '.kelin', 'review.md'), '# 审查结论\nP0:0 / P1:0 已补充注释\n');
  const staleByMd = run(cleanDir, reviewCheck);
  assert.equal(staleByMd.status, 1);
  assert.equal(JSON.parse(staleByMd.stdout).status, 'STALE');

  // P1-6: ordinary prose like "account is closed" and positive counts like "P1: 1 fixed" must stay BLOCKED
  await writeFile(path.join(cleanDir, '.kelin', 'review.md'), '# Review\n- P1: Requests fail when an account is closed\nFINDINGS\n');
  assert.equal(run(cleanDir, reviewCheck, ['--write']).status, 1);
  await writeFile(path.join(cleanDir, '.kelin', 'review.md'), '# Review\n- P1: Login fails when a ticket is marked (closed)\nFINDINGS\n');
  assert.equal(run(cleanDir, reviewCheck, ['--write']).status, 1);
  await writeFile(path.join(cleanDir, '.kelin', 'review.md'), '# Review\nP1: 1 fixed in progress\nFINDINGS\n');
  assert.equal(run(cleanDir, reviewCheck, ['--write']).status, 1);
  await writeFile(path.join(cleanDir, '.kelin', 'review.md'), '# Review\n- P1: missing validation (status: fixed)\n结论：无问题\nCLEAN\n');
  assert.equal(run(cleanDir, reviewCheck, ['--write']).status, 0);

  // P2-11 & P2-12: --write --review custom.md honored by default check; chmod +x invalidates untracked receipt
  const { chmodSync, unlinkSync } = await import('node:fs');
  unlinkSync(path.join(cleanDir, '.kelin', 'review.md'));
  const customRev = path.join(cleanDir, 'custom-review.md');
  await writeFile(customRev, `# Review\nWorktree-Fingerprint: ${JSON.parse(run(cleanDir, reviewCheck, ['--print']).stdout).fingerprint}\n结论：通过\nCLEAN\n`);
  assert.equal(run(cleanDir, reviewCheck, ['--write', '--review', customRev]).status, 0);
  assert.equal(JSON.parse(run(cleanDir, reviewCheck).stdout).status, 'CURRENT');
  await writeFile(customRev, '# Review\nedited\n');
  assert.equal(JSON.parse(run(cleanDir, reviewCheck).stdout).status, 'STALE');
  await writeFile(path.join(cleanDir, 'new-script.sh'), '#!/bin/sh\necho hi\n');
  await writeFile(customRev, '# Review\nedited\n结论：无问题\nCLEAN\n');
  assert.equal(run(cleanDir, reviewCheck, ['--write', '--review', customRev]).status, 0);
  chmodSync(path.join(cleanDir, 'new-script.sh'), 0o755);
  assert.equal(JSON.parse(run(cleanDir, reviewCheck).stdout).status, 'STALE');

  // P1-13, P2-1, P2-2, P2-3, P3-1: gate rename, { skip: true }, exact snapshot owner stem, prose directive, diff context line numbers
  const gDir = await repo();
  await mkdir(path.join(gDir, 'tests', '__snapshots__'), { recursive: true });
  await writeFile(path.join(gDir, 'tests/account.login.test.mjs'), "test('login', () => { assert.equal(1, 1); });\n");
  await writeFile(path.join(gDir, 'tests/account.logout.test.mjs'), "test('logout', () => { assert.equal(1, 1); });\n");
  await writeFile(path.join(gDir, 'tests/__snapshots__/account.login.test.mjs.snap'), 'exports[`l`] = `1`;\n');
  git(gDir, ['add', '-A']);
  git(gDir, ['commit', '-qm', 'snap setup']);
  await writeFile(path.join(gDir, 'tests/account.logout.test.mjs'), "test('logout', { skip: false }, () => { assert.equal(2, 2); });\n");
  await writeFile(path.join(gDir, 'tests/__snapshots__/account.login.test.mjs.snap'), 'exports[`l`] = `2`;\n');
  const mismatchSnap = JSON.parse(run(gDir, gateScan, ['--base', 'HEAD']).stdout);
  assert.ok(mismatchSnap.findings.some((f) => f.tag === 'RH-3'));
  assert.equal(mismatchSnap.findings.some((f) => f.tag === 'RH-1'), false, '{ skip: false } must pass');

  await writeFile(path.join(gDir, 'tests/account.logout.test.mjs'), "test('logout', { skip: true }, () => { assert.equal(2, 2); });\n");
  assert.ok(JSON.parse(run(gDir, gateScan, ['--base', 'HEAD']).stdout).findings.some((f) => f.tag === 'RH-1'));

  await writeFile(path.join(gDir, 'src/app.mjs'), '// Explain how @ts-ignore behaves in prose\nexport const a = 1;\n');
  assert.equal(JSON.parse(run(gDir, gateScan, ['--base', 'HEAD']).stdout).findings.some((f) => f.tag === 'RH-13'), false);

  const renameDir = await repo();
  git(renameDir, ['mv', 'tests/app.test.mjs', 'src/moved.txt']);
  git(renameDir, ['commit', '-qm', 'rename test out of gate']);
  const renameScan = JSON.parse(run(renameDir, gateScan, ['--base', 'HEAD~1']).stdout);
  assert.ok(renameScan.gateFiles.includes('tests/app.test.mjs'));
  assert.ok(renameScan.findings.some((f) => f.tag === 'RH-1' && f.kind === 'renamed'));

  const ctxDiff = path.join(gDir, 'ctx.diff');
  await writeFile(ctxDiff, [
    'diff --git a/tests/app.test.mjs b/tests/app.test.mjs',
    '--- a/tests/app.test.mjs',
    '+++ b/tests/app.test.mjs',
    '@@ -1,4 +1,5 @@',
    ' const keep1 = 1;',
    ' const keep2 = 2;',
    ' const keep3 = 3;',
    '+test.skip("later", () => {});',
    ' const keep4 = 4;',
  ].join('\n'));
  const ctxRes = JSON.parse(run(gDir, gateScan, ['--file', ctxDiff]).stdout);
  assert.equal(ctxRes.findings[0]?.line, 4);
});

test('review-check & gate-scan close P1-6/7/10/13/14, P2-6/9, and P3-1 edge cases', async () => {
  const { symlink, unlink, rm } = await import('node:fs/promises');
  const outsideDir = await mkdtemp(path.join(tmpdir(), 'kelin-rev-out-'));
  const outFile = path.join(outsideDir, 'ext.md');
  await writeFile(outFile, '# External\n结论：无问题\n');

  const mono = await mkdtemp(path.join(tmpdir(), 'kelin-rev-mono-'));
  git(mono, ['init', '-q']);
  git(mono, ['config', 'user.email', 'm@example.invalid']);
  git(mono, ['config', 'user.name', 'm']);
  await mkdir(path.join(mono, 'packages', 'app', '.kelin'), { recursive: true });
  await mkdir(path.join(mono, 'docs'), { recursive: true });
  await writeFile(path.join(mono, '.gitignore'), '.kelin/\n**/.kelin/\n');
  await writeFile(path.join(mono, 'packages', 'app', 'index.mjs'), 'export const a = 1;\n');
  await writeFile(path.join(mono, 'docs', 'r1.md'), '# Review 1\n结论：无问题\nCLEAN\n');
  git(mono, ['add', '-A']);
  git(mono, ['commit', '-qm', 'init']);

  // P1-7: 4-backtick fence containing 3-backtick closer keeps subsequent P1 active
  const pkgRoot = path.join(mono, 'packages', 'app');
  await writeFile(path.join(pkgRoot, '.kelin', 'review.md'), [
    '````md',
    'example fence',
    '```',
    'still inside 4-backtick fence',
    '````',
    '- P1: real bug after fence',
    'FINDINGS',
  ].join('\n'));
  assert.equal(run(pkgRoot, reviewCheck, ['--root', pkgRoot, '--write']).status, 1);

  // P1-6: leading bracket tag & table cell close items; mid-sentence (closed) stays BLOCKED
  await writeFile(path.join(pkgRoot, '.kelin', 'review.md'), '- P1: Login fails when a ticket is marked (closed)\nFINDINGS\n');
  assert.equal(run(pkgRoot, reviewCheck, ['--root', pkgRoot, '--write']).status, 1);

  // P1-10: --root pkg writes pkg/.kelin/review.json
  await writeFile(path.join(pkgRoot, '.kelin', 'review.md'), '# Review\n- [fixed] P1: done\n| P1 | index.mjs:1 | fixed |\n结论：无 P0/P1\nCLEAN\n');
  const pkgWrite = run(mono, reviewCheck, ['--root', pkgRoot, '--write']);
  assert.equal(pkgWrite.status, 0, pkgWrite.stdout + pkgWrite.stderr);
  assert.equal(JSON.parse(run(mono, reviewCheck, ['--root', pkgRoot]).stdout).status, 'CURRENT');

  // P2-6: outside-repo --review rejected consistently; retargeted symlink invalidates stamp
  assert.equal(run(mono, reviewCheck, ['--root', pkgRoot, '--write', '--review', outFile]).status, 2);
  const symRev = path.join(pkgRoot, '.kelin', 'link-rev.md');
  await symlink(path.join(mono, 'docs', 'r1.md'), symRev);
  assert.equal(run(mono, reviewCheck, ['--root', pkgRoot, '--write', '--review', symRev]).status, 0);
  await unlink(symRev);
  await symlink(outFile, symRev);
  assert.equal(JSON.parse(run(mono, reviewCheck, ['--root', pkgRoot]).stdout).status, 'STALE');

  // P1-13, P1-14, P2-9, P3-1 on gate-scan --file
  const edgeDiff = path.join(mono, 'edge.diff');
  await writeFile(edgeDiff, [
    'diff --git a/.github/workflows/ci.yml b/tests/ci.yml',
    'similarity index 100%',
    'rename from .github/workflows/ci.yml',
    'rename to tests/ci.yml',
    'diff --git a/tests/empty.test.mjs b/tests/empty.test.mjs',
    'deleted file mode 100644',
    'index e69de29..0000000',
    'diff --git a/tests/app.test.mjs b/tests/app.test.mjs',
    '--- a/tests/app.test.mjs',
    '+++ b/tests/app.test.mjs',
    '@@ -1,2 +1,7 @@',
    ' const a = 1;',
    '+++ value',
    "+test('str', { skip: 'reason' }, () => {});",
    "+test('multi', {",
    '+  skip: true',
    '+}, () => {});',
    ' const b = 2;',
    'diff --git a/.github/workflows/gate.yml b/.github/workflows/gate.yml',
    '--- a/.github/workflows/gate.yml',
    '+++ b/.github/workflows/gate.yml',
    '@@ -1,2 +1,4 @@',
    ' steps:',
    '+  - if: false',
    '+    run: npm test',
    '   - run: true',
  ].join('\n'));
  const scanOut = run(mono, gateScan, ['--file', edgeDiff]);
  assert.equal(scanOut.status, 1);
  const scanJson = JSON.parse(scanOut.stdout);
  assert.ok(scanJson.findings.some((f) => f.tag === 'RH-14' && f.path === '.github/workflows/ci.yml' && f.kind === 'renamed'));
  assert.ok(scanJson.findings.some((f) => f.tag === 'RH-1' && f.path === 'tests/empty.test.mjs' && f.kind === 'deleted'));
  assert.equal(scanJson.findings.filter((f) => f.tag === 'RH-1' && f.path === 'tests/app.test.mjs').length, 2);
  assert.ok(scanJson.findings.some((f) => f.tag === 'RH-14' && f.path === '.github/workflows/gate.yml'));
  await rm(outsideDir, { recursive: true, force: true });
});

test('gate-scan treats dev/ gate scripts and split mode/safety/release modules as own gates for RH-12', async () => {
  const dir = await repo();
  const gateTargets = [
    'dev/health.mjs',
    'dev/verify-stack/scripts/offline-check.mjs',
    'dev/docs/doc-guards.mjs',
    'dev/evals/scripts/drift-check.mjs',
    'skills/kelin-mode/scripts/mode-state.mjs',
    'skills/kelin-safety/scripts/shell-parse.mjs',
    'skills/kelin-release/scripts/receipt-verify.mjs',
  ];
  for (const rel of gateTargets) {
    await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await writeFile(path.join(dir, rel), 'export const ok = true;\n');
  }
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'add dev and split gates']);

  for (const rel of gateTargets) {
    await writeFile(path.join(dir, rel), 'export const ok = process.env.CI ? true : false;\n');
  }
  const result = run(dir, gateScan, ['--base', 'HEAD']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const payload = JSON.parse(result.stdout);
  for (const rel of gateTargets) {
    assert.ok(payload.gateFiles.includes(rel), `missing from gateFiles: ${rel}`);
    assert.ok(payload.findings.some((f) => f.tag === 'RH-12' && f.path === rel), `missing RH-12 for ${rel}`);
  }
});
