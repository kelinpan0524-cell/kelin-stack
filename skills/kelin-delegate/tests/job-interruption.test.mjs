import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const cli = path.resolve(import.meta.dirname, '../scripts/delegate.mjs');
const bgBuild = ['run', '--stage', 'build', '--runner', 'antigravity', '--background'];
const hash = input => createHash('sha256').update(input).digest('hex').slice(0, 32);

function isGone(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return e.code === 'ESRCH';
  }
}

function deadPid() {
  for (const candidate of [999999, 999998, 999997, 888888, 777777]) {
    if (isGone(candidate)) return candidate;
  }
  for (let i = 0; i < 5; i++) {
    const p = spawnSync(process.execPath, ['-e', ''], { stdio: 'ignore' });
    if (Number.isSafeInteger(p.pid) && p.pid > 0 && isGone(p.pid)) return p.pid;
  }
  assert.fail('could not allocate a non-running pid');
}

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'kelin-interrupt-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const bin = path.join(root, 'bin');
  const workspace = path.join(root, 'workspace');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  mkdirSync(bin, { recursive: true, mode: 0o700 });
  mkdirSync(workspace, { recursive: true, mode: 0o700 });

  const realWorkspace = realpathSync(workspace);
  const scopeHash = hash(realWorkspace);
  const jobDir = path.join(home, '.kelin', 'jobs', scopeHash);
  mkdirSync(jobDir, { recursive: true, mode: 0o700 });

  const callsFile = path.join(root, 'agy-calls.jsonl');
  writeFileSync(path.join(bin, 'agy'), [
    '#!/usr/bin/env node',
    'const fs = require("node:fs");',
    'const args = process.argv.slice(2);',
    `fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify({ cwd: process.cwd(), args }) + "\\n");`,
    'const idx = args.indexOf("--conversation");',
    'const sid = idx >= 0 && args[idx + 1] ? args[idx + 1] : "sid-new";',
    'console.log(JSON.stringify({ event: "init", conversation_id: sid }));',
    'console.log(JSON.stringify({ event: "result", result: { status: "SUCCESS", conversation_id: sid, response: "RESUMED_OK" } }));',
  ].join('\n'), { mode: 0o700 });

  const env = {
    ...process.env,
    HOME: home,
    PATH: [bin, path.dirname(process.execPath), process.env.PATH].filter(Boolean).join(path.delimiter),
  };
  for (const key of [
    'HERMES_PLUGIN_ROOT', 'HERMES_SESSION_ID', 'KELIN_HOST',
    'ZCODE_PLUGIN_ROOT', 'CODEBUDDY_PLUGIN_ROOT', 'WORKBUDDY_PLUGIN_ROOT',
    'PLUGIN_ROOT', 'CODEX_THREAD_ID', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR',
  ]) delete env[key];

  const run = (...args) => {
    const p = spawnSync(process.execPath, [cli, ...args], { cwd: workspace, env, encoding: 'utf8', timeout: 7000 });
    assert.ok(p.stdout, p.stderr || String(p.error));
    return { exitCode: p.status, data: JSON.parse(p.stdout) };
  };

  const wait = async (id, ready = j => !['STARTING', 'RUNNING'].includes(j.status)) => {
    for (let n = 0; n < 50; n++) {
      const { data } = run('status', '--job', id);
      if (ready(data)) return data;
      await delay(50);
    }
    assert.fail('job did not reach expected state');
  };

  const seedJob = (id, overrides = {}) => {
    const record = {
      ok: true,
      job: id,
      status: 'RUNNING',
      runner: 'antigravity',
      role: 'implement',
      stage: 'build',
      run: null,
      cwd: scopeHash,
      previous: null,
      timeout_sec: 120,
      session_id: 'sid-seed',
      started_ms: Date.now() - 5000,
      updated_ms: Date.now() - 1000,
      ...overrides,
    };
    writeFileSync(path.join(jobDir, `${id}.json`), JSON.stringify(record) + '\n', { mode: 0o600 });
    writeFileSync(path.join(jobDir, 'writer'), id, { mode: 0o600 });
    return record;
  };

  const readCalls = () => (existsSync(callsFile)
    ? readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    : []);

  return { realWorkspace, jobDir, run, wait, seedJob, readCalls };
}

test('disappeared supervisor with live runner reports UNTRACKED and blocks duplicate dispatch', t => {
  const { jobDir, run, seedJob, readCalls } = fixture(t);
  const jobId = hash('untracked-job');
  // Reuse current test pid as a live runner without spawning or killing any process.
  seedJob(jobId, { session_id: 'sid-live-1', worker_pid: deadPid(), runner_pid: process.pid });

  const single = run('status', '--job', jobId);
  assert.notEqual(single.exitCode, 0);
  assert.equal(single.data.ok, false);
  assert.equal(single.data.status, 'UNTRACKED');
  assert.equal(single.data.job, jobId);
  assert.equal(single.data.session_id, 'sid-live-1');
  assert.ok(single.data.hint);

  const listed = run('status');
  assert.equal(listed.data.ok, true);
  assert.equal(listed.data.jobs.find(j => j.job === jobId)?.status, 'UNTRACKED');

  const res = run('result', '--job', jobId);
  assert.equal(res.data.ok, false);
  assert.equal(res.data.status, 'UNTRACKED');

  const bgDup = run(...bgBuild, '--prompt', 'duplicate background task');
  assert.notEqual(bgDup.exitCode, 0);
  assert.equal(bgDup.data.ok, false);
  assert.equal(bgDup.data.status, 'BUSY');
  assert.equal(bgDup.data.job, jobId);

  const syncDup = run('run', '--stage', 'build', '--runner', 'antigravity', '--prompt', 'duplicate sync task');
  assert.notEqual(syncDup.exitCode, 0);
  assert.equal(syncDup.data.ok, false);
  assert.equal(syncDup.data.status, 'BUSY');
  assert.equal(syncDup.data.job, jobId);

  assert.equal(run('release','--job',jobId,'--confirm-stopped').data.ok,false);
  const blockedResume = run('resume', '--job', jobId, '--confirm-stopped', '--prompt', 'cannot resume live runner');
  assert.notEqual(blockedResume.exitCode, 0);
  assert.equal(blockedResume.data.ok, false);
  assert.equal(blockedResume.data.status, 'ERROR');
  assert.match(blockedResume.data.error, /not ready to resume/i);

  assert.equal(readCalls().length, 0);
  assert.equal(readFileSync(path.join(jobDir, 'writer'), 'utf8'), jobId);
  assert.equal(existsSync(path.join(jobDir, `${jobId}.continued`)), false);
});

test('stopped interrupted job resumes original session with --confirm-stopped', async t => {
  const { realWorkspace, jobDir, run, wait, seedJob, readCalls } = fixture(t);
  const jobId = hash('interrupted-job');
  const gone = deadPid();
  seedJob(jobId, { session_id: 'sid-interrupted-42', worker_pid: gone, runner_pid: gone });

  const before = run('status', '--job', jobId);
  assert.notEqual(before.exitCode, 0);
  assert.equal(before.data.ok, false);
  assert.equal(before.data.status, 'INTERRUPTED');
  assert.equal(before.data.job, jobId);
  assert.equal(before.data.session_id, 'sid-interrupted-42');
  assert.ok(before.data.hint);

  const blindRun = run(...bgBuild, '--prompt', 'blind restart');
  assert.equal(blindRun.data.ok, false);
  assert.equal(blindRun.data.status, 'BUSY');
  assert.equal(blindRun.data.job, jobId);

  const missingConfirm = run('resume', '--job', jobId, '--prompt', 'finish remaining work');
  assert.equal(missingConfirm.data.ok, false);
  assert.equal(missingConfirm.data.status, 'ERROR');
  assert.match(missingConfirm.data.error, /--confirm-stopped/);
  assert.equal(readCalls().length, 0);

  const resumed = run('resume', '--job', jobId, '--confirm-stopped', '--prompt', 'finish remaining work');
  assert.equal(resumed.exitCode, 0);
  assert.equal(resumed.data.ok, true);
  assert.equal(resumed.data.status, 'STARTED');
  assert.ok(resumed.data.job && resumed.data.job !== jobId);

  const done = await wait(resumed.data.job);
  assert.equal(done.ok, true);
  assert.equal(done.status, 'SUCCESS');
  assert.equal(done.previous, jobId);
  assert.equal(done.session_id, 'sid-interrupted-42');

  const finalResult = run('result', '--job', resumed.data.job);
  assert.equal(finalResult.exitCode, 0);
  assert.equal(finalResult.data.ok, true);
  assert.equal(finalResult.data.status, 'SUCCESS');
  assert.equal(finalResult.data.response, 'RESUMED_OK');

  for (let n = 0; n < 50 && existsSync(path.join(jobDir, 'writer')); n++) await delay(50);
  assert.equal(existsSync(path.join(jobDir, 'writer')), false);
  assert.equal(readFileSync(path.join(jobDir, `${jobId}.continued`), 'utf8'), resumed.data.job);

  const calls = readCalls();
  assert.equal(calls.length, 1);
  assert.equal(realpathSync(calls[0].cwd), realWorkspace);
  const convIdx = calls[0].args.indexOf('--conversation');
  assert.ok(convIdx >= 0);
  assert.equal(calls[0].args[convIdx + 1], 'sid-interrupted-42');
  assert.ok(calls[0].args.includes('--mode') && calls[0].args.includes('accept-edits'));
  assert.ok(calls[0].args.includes('-p=finish remaining work'));

  const repeat = run('resume', '--job', jobId, '--confirm-stopped', '--prompt', 'second resume');
  assert.equal(repeat.data.ok, false);
  assert.match(repeat.data.error, /Already resumed/i);
  assert.equal(readCalls().length, 1);

  for (const file of readdirSync(jobDir).filter(f => f.endsWith('.json'))) {
    assert.doesNotMatch(readFileSync(path.join(jobDir, file), 'utf8'), /finish remaining work/);
  }
});

test('confirmed release works after a run change without resubmitting or deleting the record', t => {
  const { run, seedJob, realWorkspace, readCalls } = fixture(t);
  const job = hash('old-run');
  seedJob(job, {worker_pid: deadPid(),runner_pid: deadPid()});
  mkdirSync(path.join(realWorkspace,'.kelin'), {recursive:true});
  writeFileSync(path.join(realWorkspace,'.kelin','state.json'), JSON.stringify({mode:'feature',phase:'intake',runId:'next'}));
  assert.equal(run('release','--job',job).data.ok,false);
  assert.equal(run('release','--confirm-stopped','--job',hash('wrong')).data.ok,false);
  assert.equal(run('release','--confirm-stopped','--job',job).data.status,'RELEASED');
  assert.equal(run('release','--confirm-stopped','--job',job).data.ok,false);
  assert.equal(run('status','--job',job).data.status,'RELEASED');
  assert.equal(readCalls().length,0);
});
