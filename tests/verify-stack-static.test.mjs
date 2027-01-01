import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

function isolated(t) {
  const home = mkdtempSync(path.join(tmpdir(), 'verify-static-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  symlinkSync(process.execPath, path.join(home, 'node'));
  const trap = path.join(home, 'trap.mjs');
  writeFileSync(trap, String.raw`import { appendFileSync } from 'node:fs'; appendFileSync(process.env.HOME + '/called', process.argv[2] + '\n'); process.exit(1);`);
  const env = { HOME: home, TMPDIR: home, PATH: `${home}:/usr/bin:/bin`, ZCODE_BIN: trap };
  const run = (name, ...args) => spawnSync(process.execPath, ['dev/verify-stack/scripts/verify-stack.mjs', ...args, '--output', path.join(home, name)], { env, encoding: 'utf8' });
  const json = file => JSON.parse(readFileSync(path.join(home, file), 'utf8'));
  return { home, run, json, env };
}

test('run --all verifies disk evidence without invoking ZCode', t => {
  const { home, run, json } = isolated(t);
  const result = run('out', 'run', '--all');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(path.join(home, 'called')), false);
  const receipt = json('out/receipt.json');
  assert.equal(receipt.ok, true);
  assert.equal(receipt.sessionsRun, 0);
  assert.equal(receipt.zcodeVersion, null);
  assert.ok(receipt.skippedLive.length);
  const checks = json('out/doctor/doctor.json').checks;
  assert.ok(checks.some(c => c.id === 'git' && c.ok));
  assert.ok(!checks.some(c => c.id === 'login'));
  const assertions = receipt.observations.flatMap(o => o.assertions);
  assert.ok(assertions.some(a => a.id === 'manifest-consistent' && a.ok));
  assert.ok(assertions.some(a => a.id === 'skills-present' && a.ok));
  assert.ok(!assertions.some(a => a.id.startsWith('cli-')));
});

test('doctor, probe and live still require ZCode; blocked probe starts no session', t => {
  const { home, run, json } = isolated(t);
  for (const [name, ...args] of [
    ['diagnose', 'doctor'], ['probe', 'run', '--all', '--probe'],
    ['live', 'run', '--feature', 'zcode:skill-invocation:kelin-principles'],
  ]) {
    assert.equal(run(name, ...args).status, 1);
    const report = json(name + (name === 'diagnose' ? '/doctor.json' : '/doctor/doctor.json'));
    assert.equal(report.result, 'blocked');
    assert.ok(report.checks.some(c => c.id === 'login' && !c.ok));
    assert.ok(report.checks.some(c => c.id === 'zcode-cli' && !c.ok));
  }
  assert.notEqual(run('explicit', 'run', '--feature', 'zcode:manifest', '--live').status, 0);
  assert.doesNotMatch(readFileSync(path.join(home, 'called'), 'utf8'), /^-p$/m);
});

test('missing git and missing manifests independently block static verification', t => {
  const { home, run, json, env } = isolated(t);
  const empty = path.join(home, 'empty');
  mkdirSync(empty);
  assert.equal(run('bad', 'run', '--plugin', empty, '--feature', 'zcode:manifest').status, 1);
  assert.equal(json('bad/receipt.json').observations[0].ok, false);
  assert.equal(run('targeted', 'run', '--plugin', empty, '--changed', '.codebuddy-plugin/marketplace.json').status, 1);
  assert.match(json('targeted/receipt.json').failure, /manifest-present/);
  env.PATH = home;
  assert.equal(run('nogit', 'run', '--all').status, 1);
  assert.match(json('nogit/receipt.json').failure, /git:/);
});
