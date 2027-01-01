import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const cli = path.resolve(import.meta.dirname, '../scripts/delegate.mjs');
const start = ['run', '--stage', 'build', '--runner', 'antigravity', '--background'];
function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'kelin-jobs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, HOME: root, PATH: root + ':' + process.env.PATH };
  for (const k of ['HERMES_PLUGIN_ROOT','HERMES_SESSION_ID','KELIN_HOST']) delete env[k];
  writeFileSync(path.join(root, 'agy'), [
    '#!/usr/bin/env node',
    'const fs = require("node:fs"), args = process.argv.slice(2);',
    'const say = data => console.log(JSON.stringify(data));',
    'fs.appendFileSync("calls", JSON.stringify(args.filter(s => !s.startsWith("-p=")))+"\\n");',
    'const has = key => args.some(s=>s.startsWith("-p=" + key));',
    'say({event:"init",conversation_id:"sid-7"});',
    'say({event:"step_update",step_update:{step_index:1,text_delta:"raw-hidden"}});',
    'if (has("timeout")) { fs.writeFileSync("partial","ok"); console.error("AGY_ERROR: print_timeout"); process.exitCode=3; }',
    'else if (has("empty")) say({event:"result",result:{status:"SUCCESS",response:" "}});',
    'else if (has("partial")) process.exitCode=0;',
    'else if (has("bad")) { console.log("bad"); say({event:"result",result:{status:"SUCCESS",response:"CLEAN"}}); }',
    'else if (has("error")) say({event:"result",result:{status:"ERROR",response:"CLEAN"}});',
    'else setTimeout(()=>say({event:"result",result:{status:"SUCCESS",response:"CLEAN"}}),has("private")?1200:10);',
  ].join('\n'), { mode: 0o700 });
  const run = (...args) => {
    const p = spawnSync(process.execPath, [cli, ...args], { cwd: root, env, encoding: 'utf8', timeout: 7000 });
    assert.ok(p.stdout, p.stderr || String(p.error));
    return JSON.parse(p.stdout);
  };
  const wait = async (id, ready = j => !['STARTING','RUNNING'].includes(j.status)) => {
    for (let n = 0; n < 50; n++) {
      const j = run('status', '--job', id);
      if (ready(j)) return j;
      await delay(50);
    }
    assert.fail('job did not reach expected state');
  };
  return { root, run, wait, env, calls: () => readFileSync(path.join(root, 'calls'), 'utf8') };
}

test('detached agy keeps early session, result and idempotency across invocations', async t => {
  const { root, run, wait, calls } = fixture(t);
  const first = run(...start, '--prompt', 'private');
  assert.equal(first.status, 'STARTED');
  const live = await wait(first.job, j => !!j.session_id);
  assert.equal(live.status, 'RUNNING');
  assert.equal(live.session_id, 'sid-7');
  assert.equal(run('status').jobs[0].job, first.job);
  assert.equal(run(...start, '--prompt', 'private').job, first.job);
  assert.equal(run(...start, '--prompt', 'other').status, 'BUSY');
  assert.equal(run('resume', '--job', first.job, '--confirm-stopped', '--prompt', 'other').ok, false);
  assert.equal((await wait(first.job)).status, 'SUCCESS');
  assert.equal(run('result', '--job', first.job).response, 'CLEAN');
  assert.equal(run(...start, '--prompt', 'private').job, first.job);
  assert.equal(calls().trim().split('\n').length, 1);
  assert.match(calls(), /stream-json/);
  const dir = path.join(root, '.kelin/jobs');
  for (const f of readdirSync(dir, { recursive: true }).filter(f => f.endsWith('.json'))) {
    assert.doesNotMatch(readFileSync(path.join(dir, f), 'utf8'), /raw-hidden|private/);
  }
});

test('timeout preserves edits, requires explicit recovery, resumes only once', async t => {
  const { root, run, wait, calls } = fixture(t);
  const { job } = run(...start, '--prompt', 'timeout');
  assert.ok(job);
  assert.equal((await wait(job)).status, 'AGY_TIMEOUT');
  assert.equal(readFileSync(path.join(root, 'partial'), 'utf8'), 'ok');
  assert.equal(run('resume', '--job', job, '--prompt', 'finish').ok, false);
  const next = run('resume', '--job', job, '--confirm-stopped', '--prompt', 'finish');
  assert.equal(next.status, 'STARTED');
  assert.equal((await wait(next.job)).status, 'SUCCESS');
  assert.match(calls(), /"--conversation","sid-7"/);
  assert.equal(run('resume', '--job', job, '--confirm-stopped', '--prompt', 'repeat').ok, false);
  assert.equal(calls().trim().split('\n').length, 2);
});

test('dry-run and bad job ids do not launch work, while Hermes can launch background agy jobs', async t => {
  const { root, run, wait } = fixture(t);
  assert.equal(run(...start, '--dry-run', '--prompt', 'x').status, 'DRY_RUN');
  assert.equal(run('result','--job','../delegate').ok, false);
  assert.equal(existsSync(path.join(root,'calls')), false);
  const started = run(...start, '--host', 'hermes', '--prompt', 'ok');
  assert.equal(started.status, 'STARTED');
  assert.equal((await wait(started.job)).status, 'SUCCESS');
});

test('incomplete, malformed, empty or failed review never reports success', async t => {
  const { run, wait, calls } = fixture(t);
  for (const task of ['partial','bad','error','empty']) {
    const j = run('run','--background','--stage','review','--runner','antigravity','--prompt',task,'--no-review-policy');
    assert.ok(j.job);
    assert.equal((await wait(j.job)).ok, false);
    assert.notEqual(run('result','--job',j.job).verdict, 'CLEAN');
  }
  assert.match(calls(), /"--mode","plan"/);
});

test('foreground writes reserve the same scope before starting the runner', async t => {
  const { root, run, env, calls } = fixture(t);
  const child = spawn(process.execPath, [cli, 'run', '--stage','build','--runner','antigravity','--prompt','private'], {
    cwd: root, env, stdio: 'ignore',
  });
  const finished = new Promise(resolve => child.once('close', resolve));
  for (let n=0; n<100 && !existsSync(path.join(root,'calls')); n++) await delay(20);
  const contender = run(...start, '--prompt', 'other');
  const sync = run('run','--stage','build','--runner','antigravity','--prompt','other');
  await finished;
  assert.equal(contender.status, 'BUSY');
  assert.equal(sync.status, 'BUSY');
  assert.equal(calls().trim().split('\n').length,1);
  assert.equal(run('status').jobs.length,0);
});

test('a non-Git workflow shares job inventory and write exclusion across subdirectories', async t => {
  const { root, run, wait } = fixture(t);
  const dir = path.join(root, '.kelin');
  mkdirSync(dir, {recursive:true});
  mkdirSync(path.join(root,'sub'));
  writeFileSync(path.join(dir,'state.json'), JSON.stringify({mode:'prototype',phase:'prototype',runId:'test'}));
  const first = run(...start,'--workspace','sub','--prompt','private');
  assert.equal(first.status,'STARTED');
  try {
    assert.equal(run('status').jobs[0]?.job, first.job);
    assert.equal(run(...start,'--prompt','other').status, 'BUSY');
    assert.equal((await wait(first.job)).status,'SUCCESS');
  } finally {
    for (let n=0; n<45; n++) {
      if (!['STARTING','RUNNING'].includes(run('status','--job',first.job,'--workspace','sub').status)) break;
      await delay(50);
    }
  }
});
