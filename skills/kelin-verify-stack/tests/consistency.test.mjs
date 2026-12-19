import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';

const repo = path.resolve(import.meta.dirname, '../../..');
const mode = 'skills/kelin-mode/scripts/mode.mjs';
const delegate = 'skills/kelin-delegate/scripts/delegate.mjs';
const preflight = 'skills/kelin-ship/scripts/preflight.mjs';
const hosts = ['codex', 'hermes', 'antigravity', 'zcode', 'workbuddy'];

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'kelin-consistent-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, '.kelin'));
  mkdirSync(path.join(root, 'src'));
  const env = { ...process.env, HOME: root, KELIN_SAFETY: 'off' };
  for (const name of ['HERMES_PLUGIN_ROOT', 'KELIN_HOST', 'HERMES_SESSION_ID', 'ZCODE_PROJECT_DIR', 'PLUGIN_ROOT', 'WORKBUDDY_PROJECT_DIR', 'CODEBUDDY_PROJECT_DIR']) delete env[name];
  writeFileSync(path.join(root,'codex'),'#!/bin/sh\nexit 9\n',{ mode: 0o700 });
  env.PATH = root + ':' + env.PATH;
  const run = (script, args, input) => {
    const p = spawnSync(process.execPath, [path.join(repo, script), ...args], { cwd: root, env, input, encoding: 'utf8' });
    assert.ok(p.status === 0 || p.status === 1, p.stderr);
    return p.stdout ? JSON.parse(p.stdout) : {};
  };
  const write = (name, data) => writeFileSync(path.join(root,'.kelin',name), typeof data === 'string' ? data : JSON.stringify(data));
  const state = (phase, kind='feature') => write('state.json',{mode:kind, phase, history:[]});
  const plan = (severity='P2',reviewer='codex') => {
    write('plan.md','plan v1');
    write('plan-gate.json', {
      planHash:createHash('sha256').update('plan v1').digest('hex'), decisions:[],
      lenses:['product','engineering'].map(name=>({name,reviewer,summary:'checked',verdict:'changes-requested',
        findings:[{severity,trigger:'example',impact:'broken',evidence:'test'}]})),
    });
  };
  const dispatch = host => run(delegate, ['run','--stage','build','--runner','codex','--host',host,'--workspace','src','--prompt','test','--dry-run']);
  const hook = (host, target) => {
    const input = host === 'antigravity'
      ? { cwd:root, toolCall:{name:'write_to_file',args:{TargetFile:target}} }
      : { cwd:root, tool_name:host==='hermes'?'write_file':'Edit', tool_input:{path:target} };
    const j = run('hooks/pre-tool-use.mjs', ['--host',host], JSON.stringify(input));
    return j.decision === 'deny' || j.hookSpecificOutput?.permissionDecision === 'deny';
  };
  return { root, run, write, state, plan, dispatch, hook };
}

test('all five hosts: missing or obsolete reviews stop delegation, suggestions pass', t => {
  const {dispatch, state, plan, write} = fixture(t);
  assert.equal(dispatch('codex').status,'DRY_RUN');
  state('design');
  for (const host of hosts) assert.equal(dispatch(host).status,'PLAN_BLOCKED');
  state('build');
  for (const host of hosts) {
    plan('P1');
    assert.equal(dispatch(host).status,'PLAN_BLOCKED');
    plan('P2','self');
    assert.equal(dispatch(host).status,'PLAN_BLOCKED');
    plan('P2');
    assert.equal(dispatch(host).status,'DRY_RUN');
    write('plan.md','plan v2');
    assert.equal(dispatch(host).status,'PLAN_BLOCKED');
  }
});

test('native writes check the plan independently of safety preferences, exempt single-file low-risk light edits, and allow receipts', t => {
  const {root, state, plan, hook, write} = fixture(t);
  for (const host of hosts.slice(1)) {
    rmSync(path.join(root, '.kelin', 'plan.md'), { force: true });
    rmSync(path.join(root, '.kelin', 'plan-gate.json'), { force: true });
    state('design','feature');
    assert.equal(hook(host,'src/main.js'),true,host);
    assert.equal(hook(host,'.kelin/plan-gate.json'),false,host);
    state('intake','light');
    assert.equal(hook(host,'src/main.js'),true,host);
    state('build','light');
    assert.equal(hook(host,'src/main.js'),false,host);
    assert.equal(hook(host,'src/auth.ts'),true,host);
    plan('P3');
    assert.equal(hook(host,'src/main.js'),false,host);
    assert.equal(hook(host,'src/auth.ts'),false,host);
    write('plan.md','revised');
    assert.equal(hook(host,'src/main.js'),true,host);
    state('done','light');
    assert.equal(hook(host,'src/main.js'),false,host);
  }
});

test('post-design advancement and preflight revalidate plan, acceptance and review', t => {
  const {root,state,plan,write,run} = fixture(t);
  execFileSync('git',['init','-q','-b','feat/test'],{cwd:root});
  execFileSync('git',['-c','user.name=test','-c','user.email=test@example.invalid','commit','--allow-empty','-qm','fixture'],{cwd:root});
  state('build');
  plan();
  write('build.md','done');
  write('plan.md','new');
  assert.match(JSON.stringify(run(mode,['advance'])),/stale-plan-hash/);
  state('ship');
  const ship = () => run(preflight, ['--no-review']);
  assert.equal(ship().ok,false);
  plan();
  assert.match(JSON.stringify(ship()),/acceptance|verify\.json/);
  write('verify.json',{checks:[{id:'test',cmd:'node -v'}]});
  const receipt = run('skills/kelin-verify/scripts/run-acceptance.mjs',['.kelin/verify.json','--json']);
  assert.equal(receipt.ok,true);
  write('acceptance.json',receipt);
  assert.match(JSON.stringify(ship()),/review-missing/);
  state('verify','light');
  assert.equal(ship().ok,true);
  state('ship','light');
  assert.equal(ship().ok,true);
  writeFileSync(path.join(root,'app.js'),'changed');
  assert.equal(ship().ok,false);
});

test('route distinguishes a positional task from host and root option values', t => {
  const {run, root} = fixture(t);
  const args = ['route','--root',root,'--host','hermes'];
  assert.equal(run(mode,[...args,'修复导出 bug']).mode,'fix');
});
