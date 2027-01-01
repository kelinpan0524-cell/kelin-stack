import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PHASE_TABLE } from '../../kelin-mode/scripts/mode.mjs';
import { CODEX_DEFAULT_REASONING_EFFORT, defaultCodexEffort, resolveStage } from '../scripts/stages.mjs';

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
  assert.equal(preview.stages['plan-review'].reasoning_effort, 'high');
  config(['accept']);
  assert.equal(call('mode', ['init', '--mode', 'feature']).askStagePreferences, false);
  assert.equal(call('mode', ['advance']).phase, 'map');
  writeFileSync(path.join(root, '.kelin', 'scope.md'), 'src/a.mjs\n');
  const design = call('mode', ['advance']);
  assert.equal(design.phase, 'design');
  assert.equal(design.assignment.runner, 'host');
  assert.equal(design.planReview.runner, 'codex');
  assert.equal(design.planReview.reasoning_effort, 'high');
  assert.equal(call('mode', ['route', '--task', '只读调研原理，不改代码']).planReview, undefined);
  config(['set', 'plan-review', '--model', 'demo-v1', '--reasoning-effort', 'max']);
  config(['set', 'plan-review', '--reasoning-effort', 'medium']);
  assert.equal(call('mode', ['status']).planReview.model, 'demo-v1');
  assert.equal(call('mode', ['route', '--task', '继续']).planReview.reasoning_effort, 'medium');
  assert.equal(config(['show']).stages.review.runner, 'antigravity');
  config(['reset', 'plan-review']);
  const resetPlan = call('mode', ['status']).planReview;
  assert.equal(resetPlan.model, 'gpt-6.3-astra');
  assert.equal(resetPlan.reasoning_effort, 'high');
  config(['set', 'build', '--runner', 'antigravity']);
  env.HERMES_PLUGIN_ROOT = root;
  assert.equal(config(['show']).stages.build.runner, 'antigravity');
  assert.equal(config(['set', 'build', '--host', 'hermes', '--runner', 'antigravity']).stages.build.runner, 'antigravity');
  assert.equal(config(['reset', 'build', '--host', 'hermes']).stages.build.runner, 'antigravity');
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
  assert.ok(args.includes('read-only') && args.includes('demo-v1'));
  assert.equal(args[args.indexOf('--effort') + 1], 'high');
  assert.equal(args.includes('-c'), false);
  assert.equal(args.some((a) => a.includes('model_reasoning_effort')), false);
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

test('Hermes can dispatch development to agy, and read-only stages cannot escalate', (t) => {
  const { root, env, run, config, stub, call } = fixture(t);
  const marker = path.join(root, 'ran');
  stub('agy', "require('node:fs').writeFileSync('ran', 'yes'); console.log(JSON.stringify({response:'ok'}))");
  assert.equal(run(['--host', 'hermes', '--runner', 'antigravity', '--role', 'implement']).response, 'ok');
  assert.equal(existsSync(marker), true);
  rmSync(marker);
  config(['set', 'build', '--runner', 'antigravity']);
  env.HERMES_PLUGIN_ROOT = root;
  assert.equal(run(['--stage', 'build']).response, 'ok');
  assert.equal(run(['--stage', 'refine', '--runner', 'antigravity']).response, 'ok');
  assert.equal(run(['--stage', 'build', '--runner', 'host'], 13).status, 'USE_HOST');
  rmSync(marker);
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
  const revDry = run(['--role', 'review', '--dry-run']);
  assert.equal(revDry.runner, 'codex');
  assert.equal(revDry.reasoning_effort, 'xhigh');
  assert.deepEqual(revDry.sandbox, ['-s', 'read-only']);
  const diagDry = run(['--role', 'diagnose', '--dry-run']);
  assert.equal(diagDry.runner, 'codex');
  assert.equal(diagDry.reasoning_effort, 'high');
  assert.deepEqual(diagDry.sandbox, ['-s', 'read-only']);
  assert.ok(diagDry.notes.some((n) => n.includes('antigravity')));
});

test('defaultCodexEffort and stage resolution tier plan-review=high, review=xhigh, and respect override precedence', (t) => {
  assert.equal(CODEX_DEFAULT_REASONING_EFFORT, 'high');
  assert.equal(defaultCodexEffort('plan-review'), 'high');
  assert.equal(defaultCodexEffort('review'), 'xhigh');
  assert.equal(defaultCodexEffort('audit'), 'high');
  assert.equal(defaultCodexEffort('build'), 'high');
  assert.equal(defaultCodexEffort(null, 'critique'), 'high');
  assert.equal(defaultCodexEffort(null, 'diagnose'), 'high');
  assert.equal(defaultCodexEffort(null, 'implement'), 'high');
  assert.equal(defaultCodexEffort(null, 'review'), 'xhigh');
  assert.equal(defaultCodexEffort('toString', '__proto__'), 'high');

  assert.equal(resolveStage({ roles: {} }, 'plan-review').reasoning_effort, 'high');
  assert.equal(resolveStage({ roles: {} }, 'review').reasoning_effort, 'xhigh');
  assert.equal(resolveStage({ roles: {} }, 'audit', 'codex', { runner: 'codex' }).reasoning_effort, 'high');
  assert.equal(resolveStage({ roles: {} }, 'build', 'codex', { runner: 'codex' }).reasoning_effort, 'high');

  const { stub, config, run, call } = fixture(t);
  stub('codex', "const a=process.argv.slice(2); require('node:fs').writeFileSync(a[a.indexOf('-o')+1],JSON.stringify(a)+'\\nCLEAN'); console.log(JSON.stringify({thread_id:'sess-stage-1'}))");

  const defaults = config(['show']).stages;
  assert.equal(defaults['plan-review'].reasoning_effort, 'high');
  assert.equal(defaults.review.reasoning_effort, 'xhigh');

  const planRun = run(['--stage', 'plan-review']);
  assert.equal(planRun.reasoning_effort, 'high');
  const planArgs = JSON.parse(planRun.response.split('\n')[0]);
  assert.equal(planArgs[planArgs.indexOf('--effort') + 1], 'high');
  assert.equal(planArgs[planArgs.indexOf('-s') + 1], 'read-only');
  assert.equal(planArgs.includes('-c'), false);

  const reviewRun = run(['--stage', 'review']);
  assert.equal(reviewRun.reasoning_effort, 'xhigh');
  const reviewArgs = JSON.parse(reviewRun.response.split('\n')[0]);
  assert.equal(reviewArgs[reviewArgs.indexOf('--effort') + 1], 'xhigh');
  assert.equal(reviewArgs[reviewArgs.indexOf('-s') + 1], 'read-only');
  assert.equal(reviewArgs.includes('-c'), false);

  const reviewResume = run(['--stage', 'review', '--session', 'sess-stage-1']);
  assert.equal(reviewResume.reasoning_effort, 'xhigh');
  const resumeArgs = JSON.parse(reviewResume.response.split('\n')[0]);
  assert.ok(resumeArgs.indexOf('--effort') < resumeArgs.indexOf('resume'));
  assert.equal(resumeArgs[resumeArgs.indexOf('--effort') + 1], 'xhigh');
  assert.equal(resumeArgs[resumeArgs.indexOf('resume') + 1], 'sess-stage-1');
  assert.equal(resumeArgs.includes('-c'), false);

  config(['set', 'audit', '--runner', 'codex']);
  const auditRun = run(['--stage', 'audit']);
  assert.equal(auditRun.reasoning_effort, 'high');
  const auditArgs = JSON.parse(auditRun.response.split('\n')[0]);
  assert.equal(auditArgs[auditArgs.indexOf('--effort') + 1], 'high');
  assert.equal(auditArgs[auditArgs.indexOf('-s') + 1], 'read-only');

  config(['set', 'review', '--reasoning-effort', 'medium']);
  assert.equal(run(['--stage', 'review', '--host', 'codex', '--dry-run']).reasoning_effort, 'medium');
  config(['set', 'review', '--host', 'workbuddy', '--reasoning-effort', 'max']);
  assert.equal(run(['--stage', 'review', '--host', 'workbuddy', '--dry-run']).reasoning_effort, 'max');
  assert.equal(run(['--stage', 'review', '--host', 'codex', '--dry-run']).reasoning_effort, 'medium');

  const cliEscalated = run(['--stage', 'plan-review', '--reasoning-effort', 'max']);
  assert.equal(cliEscalated.reasoning_effort, 'max');
  const escalatedArgs = JSON.parse(cliEscalated.response.split('\n')[0]);
  assert.equal(escalatedArgs[escalatedArgs.indexOf('--effort') + 1], 'max');
  assert.equal(run(['--stage', 'plan-review', '--dry-run']).reasoning_effort, 'high');

  const cliOverHost = run(['--stage', 'review', '--host', 'workbuddy', '--reasoning-effort', 'high']);
  assert.equal(cliOverHost.reasoning_effort, 'high');
  assert.equal(run(['--stage', 'review', '--host', 'workbuddy', '--dry-run']).reasoning_effort, 'max');

  config(['reset', 'review', '--host', 'workbuddy']);
  assert.equal(run(['--stage', 'review', '--host', 'workbuddy', '--dry-run']).reasoning_effort, 'medium');
  config(['reset', 'review']);
  assert.equal(run(['--stage', 'review', '--dry-run']).reasoning_effort, 'xhigh');

  call('delegate', ['config', '--set-role', 'critique=codex']);
  assert.equal(run(['--role', 'critique', '--dry-run']).reasoning_effort, 'high');
  assert.equal(run(['--role', 'critique', '--reasoning-effort', 'max', '--dry-run']).reasoning_effort, 'max');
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
