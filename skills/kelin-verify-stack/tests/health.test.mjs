import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const script = path.resolve(import.meta.dirname, '..', '..', 'kelin-health', 'scripts', 'health.mjs');

const project = async (exitCode) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-health-'));
  await mkdir(path.join(dir, 'skills', 'kelin-verify-stack', 'scripts'), { recursive: true });
  await mkdir(path.join(dir, 'skills', 'kelin-verify-stack', 'tests'), { recursive: true });
  await mkdir(path.join(dir, 'skills', 'kelin-other', 'tests'), { recursive: true });
  await writeFile(path.join(dir, 'skills', 'kelin-verify-stack', 'scripts', 'offline-check.mjs'), `console.log(JSON.stringify({ ok: ${exitCode === 0} }));\nprocess.exit(${exitCode});\n`);
  await writeFile(path.join(dir, 'skills', 'kelin-verify-stack', 'tests', 'sample.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => assert.equal(1, 1));\n");
  await writeFile(path.join(dir, 'skills', 'kelin-other', 'tests', 'extra.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('extra', () => assert.equal(2, 2));\n");
  return dir;
};

const run = (dir) => spawnSync(process.execPath, [script, '--root', dir], { encoding: 'utf8' });

test('runs available checks across all skills/*/tests and reports a clean panel', async () => {
  const dir = await project(0);
  const result = run(dir);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.ok, true);
  assert.deepEqual(payload.failed, []);
  assert.equal(payload.checks.find((check) => check.id === 'offline').ok, true);
  const unit = payload.checks.find((check) => check.id === 'unit-tests');
  assert.equal(unit.ok, true);
  assert.match(unit.command, /skills\/kelin-other\/tests\/extra\.test\.mjs/);
  assert.match(unit.command, /skills\/kelin-verify-stack\/tests\/sample\.test\.mjs/);
});

test('reports failed checks without fixing anything', async () => {
  const dir = await project(1);
  const result = run(dir);
  assert.equal(result.status, 1);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.ok, false);
  assert.deepEqual(payload.failed, ['offline']);
});

test('fails closed when a non-stack repo has zero matching health checks', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-health-empty-'));
  await writeFile(path.join(dir, 'README.md'), '# Ordinary app repo\n');
  const result = run(dir);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.ok, false);
  assert.equal(payload.total, 0);
  assert.deepEqual(payload.failed, ['no-checks-found']);
  assert.ok(payload.error && payload.error.length <= 160);
});
