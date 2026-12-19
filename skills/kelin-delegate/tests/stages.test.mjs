import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PHASE_TABLE } from '../../kelin-mode/scripts/mode.mjs';

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'kelin-stages-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, HOME: root, PATH: root + path.delimiter + process.env.PATH };
  for (const key of ['HERMES_PLUGIN_ROOT', 'HERMES_SESSION_ID', 'KELIN_HOST']) delete env[key];
  const file = path.join(root, '.kelin', 'delegate.json');
  const call = (name, args, status = 0) => {
    const script = path.join(import.meta.dirname, '../../kelin-' + (name === 'mode' ? 'mode' : 'delegate'), 'scripts', name + '.mjs');
    const r = spawnSync(process.execPath, [script, ...args], { cwd: root, env, encoding: 'utf8', timeout: 8000 });
    assert.equal(r.status, status, r.stdout + r.stderr);
    return JSON.parse(r.stdout);
  };
  const run = (args, status) => call('delegate', ['run', '--prompt', 'work', ...args], status);
  const config = (args, status) => call('stages', args, status);
  const stub = (name, body) => writeFileSync(path.join(root, name), '#!/usr/bin/env node\n' + body, { mode: 0o755 });
  return { file, root, call, run, config, stub, env };
}

test('first use asks once, preserves old roles, edits one stage live and resets it', (t) => {
  const { root, call, config, file, env } = fixture(t);
  assert.equal(call('mode', ['route', '--task', 'fix bug']).askStagePreferences, true);
  assert.equal(existsSync(file), false);
  mkdirSync(path.dirname(file));
  const roles = { review: 'antigravity', diagnose: ['codex', 'antigravity'] };
  writeFileSync(file, JSON.stringify({ roles, custom: 1 }));
  const preview = config(['show']);
  assert.deepEqual(Object.keys(preview.stages).sort(), [...Object.keys(PHASE_TABLE).filter(k => k !== 'done'), 'plan-review'].sort());
  assert.equal(preview.stages.review.runner, 'antigravity');
  assert.equal(preview.stages['plan-review'].runner, 'codex');
  config(['accept']);
  assert.equal(call('mode', ['init', '--mode', 'feature']).askStagePreferences, false);
  assert.equal(call('mode', ['advance']).phase, 'map');
  writeFileSync(path.join(root, '.kelin', 'scope.md'), 'src/a.mjs\n');
  const design = call('mode', ['advance']);
  assert.equal(design.phase, 'design');
  assert.equal(design.assignment.runner, 'host');
  assert.equal(design.planReview.runner, 'codex');
  assert.equal(call('mode', ['route', '--task', '只读调研原理，不改代码']).planReview, undefined);
  config(['set', 'plan-review', '--model', 'demo-v1', '--reasoning-effort', 'high']);
  config(['set', 'plan-review', '--reasoning-effort', 'medium']);
  assert.equal(call('mode', ['status']).planReview.model, 'demo-v1');
  assert.equal(call('mode', ['route', '--task', '继续']).planReview.reasoning_effort, 'medium');
  assert.equal(config(['show']).stages.review.runner, 'antigravity');
  config(['reset', 'plan-review']);
  assert.equal(call('mode', ['status']).planReview.model, 'gpt-6.3-astra');
  config(['set', 'build', '--runner', 'antigravity']);
  env.HERMES_PLUGIN_ROOT = root;
  assert.equal(config(['show']).stages.build.runner, 'host');
  assert.deepEqual(JSON.parse(readFileSync(file)).roles, roles);
  assert.equal(JSON.parse(readFileSync(file)).custom, 1);
});

test('dispatch actually uses stage model, effort and limits without persisting overrides', (t) => {
  const { stub, config, run } = fixture(t);
  stub('codex', "const a=process.argv.slice(2); require('node:fs').writeFileSync(a[a.indexOf('-o')+1],JSON.stringify(a))");
  stub('agy', "console.log(JSON.stringify({response:JSON.stringify(process.argv.slice(2))}))");
  config(['set', 'plan-review', '--runner', 'codex', '--model', 'demo-v1', '--reasoning-effort', 'high']);
  const review = run(['--stage', 'plan-review']);
  assert.equal(review.role, 'critique');
  const args = JSON.parse(review.response);
  assert.ok(args.includes('read-only') && args.includes('demo-v1') && args.includes('model_reasoning_effort="high"'));
  assert.match(args.at(-1), /P2.*P3.*放行/);
  assert.equal(run(['--stage', 'plan-review', '--model', 'v2', '--dry-run']).model, 'v2');
  assert.equal(run(['--stage', 'plan-review', '--dry-run']).model, 'demo-v1');
  config(['set', 'plan-review', '--runner', 'antigravity']);
  const switched = run(['--stage', 'plan-review', '--dry-run']);
  assert.equal(switched.model, undefined);
  assert.equal(switched.timeout_sec, 1800);
  config(['set', 'build', '--runner', 'antigravity', '--model', 'demo-v2', '--reasoning-effort', 'high']);
  const build = JSON.parse(run(['--stage', 'build']).response);
  assert.equal(build[build.indexOf('--model') + 1], 'demo-v2');
  assert.equal(build[build.indexOf('--effort') + 1], 'high');
  assert.ok(build.includes('accept-edits') && build.includes('3600s'));
  config(['set', 'build', '--timeout', '2400']);
  assert.equal(run(['--stage', 'build', '--dry-run']).timeout_sec, 2400);
  assert.equal(run(['--stage', 'build', '--timeout', '25', '--dry-run']).timeout_sec, 25);
});

test('Hermes does not dispatch development to agy, and read-only stages cannot escalate', (t) => {
  const { root, env, run, config, stub, call } = fixture(t);
  const marker = path.join(root, 'ran');
  stub('agy', "require('node:fs').writeFileSync('ran', 'yes')");
  assert.equal(run(['--host', 'hermes', '--runner', 'antigravity', '--role', 'implement'], 13).status, 'USE_HOST');
  config(['set', 'build', '--runner', 'antigravity']);
  env.HERMES_PLUGIN_ROOT = root;
  assert.equal(run(['--stage', 'build'], 13).status, 'USE_HOST');
  assert.equal(run(['--stage', 'refine', '--runner', 'antigravity'], 13).status, 'USE_HOST');
  run(['--stage', 'plan-review', '--role', 'implement', '--runner', 'antigravity'], 1);
  run(['--stage', 'typo', '--runner', 'antigravity'], 1);
  config(['set', 'review', '--runner', 'zcode'], 1);
  config(['set', 'design', '--runner', 'host', '--model', 'fake'], 1);
  config(['set', 'design', '--runner', 'codex', '--model', '-bad'], 1);
  call('delegate', ['config', '--set-role', 'diagnose=zcode']);
  assert.match(run(['--role', 'diagnose'], 1).error, /zcode/);
  assert.equal(existsSync(marker), false);
});

test('broken or redirected preferences are never overwritten', (t) => {
  const { config, root, file } = fixture(t);
  mkdirSync(path.dirname(file));
  writeFileSync(file, '{broken');
  config(['accept'], 1);
  assert.equal(readFileSync(file, 'utf8'), '{broken');
  rmSync(file);
  const target = path.join(root, 'target');
  writeFileSync(target, '{}');
  symlinkSync(target, file);
  config(['set', 'review', '--runner', 'codex'], 1);
  assert.equal(readFileSync(target, 'utf8'), '{}');
});

test('agy reports internal timeout and rejects partial, empty or invalid responses even on exit 0', (t) => {
  const { run, stub } = fixture(t);
  const invoke = () => run(['--runner', 'antigravity', '--role', 'implement'], 1);
  stub('agy', `console.log(JSON.stringify({response:'partial'}));
    console.error('AGY_ERROR: {"status":"DEADLINE_EXCEEDED","reason":"print_timeout"}');process.exit(3)`);
  const timeout = invoke();
  assert.equal(timeout.timed_out, true);
  assert.equal(timeout.exit_code, 3);
  assert.match(timeout.error, /timeout/i);
  assert.match(timeout.hint, /核对/);
  for (const body of ["console.log('invalid')", "console.log(JSON.stringify({response:'   '}))",
    "console.log(JSON.stringify({response:'ok',error:'failure'}))",
    "console.log(JSON.stringify({response:'partial'})); console.error('AGY_ERROR: {}')"]) {
    stub('agy', body);
    assert.equal(invoke().status, 'ERROR');
  }
});

test('one host can customize an assignment without changing another host or account', (t) => {
  const { config, run, call, stub } = fixture(t);
  stub('codex', 'process.exit(1)');
  config(['set', 'review', '--runner', 'codex', '--model', 'base-model']);
  config(['set', 'review', '--host', 'workbuddy', '--model', 'other-model']);
  config(['accept', '--host', 'workbuddy']);
  assert.equal(call('mode', ['route', '--host', 'workbuddy', '--task', 'fix bug']).askStagePreferences, false);
  assert.equal(config(['show', '--host', 'codex']).askStagePreferences, true);
  assert.equal(run(['--stage', 'review', '--host', 'workbuddy', '--dry-run']).model, 'other-model');
  assert.equal(run(['--stage', 'review', '--host', 'codex', '--dry-run']).model, 'base-model');
  assert.equal(fixture(t).config(['show', '--host', 'workbuddy']).stages.review.model, 'gpt-6.3-astra');
  config(['reset', 'review', '--host', 'workbuddy']);
  assert.equal(config(['show', '--host', 'workbuddy']).stages.review.model, 'base-model');
});

test('config --set-role preserves backward-compatible writes with migration note', (t) => {
  const { call, run, file, stub } = fixture(t);
  stub('codex', 'process.exit(0)');
  const single = call('delegate', ['config', '--set-role', 'review=codex']);
  assert.equal(single.ok, true);
  assert.equal(single.action, 'set-role');
  assert.equal(single.value, 'codex');
  assert.match(single.note || '', /stages\.mjs set/);

  const multi = call('delegate', ['config', '--set-role', 'diagnose=codex,antigravity']);
  assert.equal(multi.ok, true);
  assert.deepEqual(multi.value, ['codex', 'antigravity']);
  assert.match(multi.note || '', /stages\.mjs set/);

  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(saved.roles.review, 'codex');
  assert.deepEqual(saved.roles.diagnose, ['codex', 'antigravity']);
  assert.equal(run(['--role', 'review', '--dry-run']).runner, 'codex');
  const diagDry = run(['--role', 'diagnose', '--dry-run']);
  assert.equal(diagDry.runner, 'codex');
  assert.ok(diagDry.notes.some((n) => n.includes('antigravity')));
});

test('delegate.mjs keeps all 11 runtime ESM exports', async () => {
  const mod = await import('../scripts/delegate.mjs');
  const expected = [
    'CODEX_DEFAULT_MODEL',
    'CODEX_DEFAULT_REASONING_EFFORT',
    'ROLES',
    'RUNNERS',
    'attachReviewPolicy',
    'buildCodexArgs',
    'extractVerdict',
    'loadReviewPolicy',
    'parseCliArgs',
    'resolveRole',
    'sandboxFor',
  ];
  assert.deepEqual(Object.keys(mod).sort(), expected);
});
