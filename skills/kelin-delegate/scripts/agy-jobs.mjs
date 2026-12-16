// Short-lived detached supervisor. No shell, task queue, raw event log or saved prompt.
import { execFileSync, fork, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync,
  realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { workflowRoot } from '../../kelin-plan/scripts/workflow.mjs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const hash = input => createHash('sha256').update(input).digest('hex').slice(0, 32);
const valid = id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
const live = pid => {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; }
};
const pending = status => ['STARTING', 'RUNNING'].includes(status);
const stopped = state => !live(state.worker_pid) && !live(state.runner_pid);
const hint = '核对旧进程、工作目录和已完成部分。确认已停止后，只续做剩余工作。';

function scope(workspace, create = false) {
  let root = realpathSync(workspace);
  try {
    root = realpathSync(execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: root, encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim());
  } catch (error) {
    // Do not fall back to a narrower lock scope on a failed Git probe inside a repository.
    for (let d = root; path.dirname(d) !== d; d = path.dirname(d)) {
      if (existsSync(path.join(d, '.git'))) throw new Error('Cannot resolve Git workspace: ' + (error.code || error.status));
    }
    root = workflowRoot(root) || root;
  }
  let dir = homedir();
  for (const item of ['.kelin', 'jobs', hash(root)]) {
    dir = path.join(dir, item);
    if (create) {
      try { mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    const st = lstatSync(dir, { throwIfNoEntry: false });
    if (st && !st.isDirectory()) throw new Error('Expected a private job directory');
  }
  const project = workflowRoot(realpathSync(workspace)) || root;
  const workflow = path.join(project, '.kelin', 'state.json');
  const plan = path.join(project, '.kelin', 'plan.md');
  const run = existsSync(workflow) ? JSON.parse(readFileSync(workflow, 'utf8')).runId : null;
  return { dir, run: typeof run === 'string' ? hash(run) : null, plan };
}

function read(dir, job) {
  if (!valid(job)) throw new Error('Invalid job id');
  const file = path.join(dir, job + '.json');
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error('Job not found in this workspace');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  if (state.job !== job) throw new Error('Job record mismatch');
  if (pending(state.status) && !live(state.worker_pid)) {
    state.status = live(state.runner_pid) ? 'UNTRACKED' : 'INTERRUPTED';
    state.ok = false;
    state.hint = hint;
  }
  return state;
}

function summary(state) {
  const { response, ...info } = state;
  if (pending(info.status)) {
    info.elapsed_ms = Date.now() - info.started_ms;
    info.quiet_ms = Date.now() - info.updated_ms;
  }
  return info;
}

export function queryJob(workspace, job, result = false) {
  const { dir } = scope(workspace);
  if (job || result) {
    const state = read(dir, job);
    return result ? { ...state, ok: state.status === 'SUCCESS' } : summary(state);
  }
  const jobs = (existsSync(dir) ? readdirSync(dir) : [])
    .filter(f => /^[0-9a-f]{32}\.json$/.test(f))
    .map(f => summary(read(dir, f.slice(0, 32))))
    .sort((a, b) => b.started_ms - a.started_ms);
  return { ok: true, jobs: jobs.filter((j, i) => i < 20 || pending(j.status) || j.status === 'UNTRACKED') };
}

export function activeWriter(workspace) {
  const { dir } = scope(workspace);
  const file = path.join(dir, 'writer');
  try {
    const job = readFileSync(file, 'utf8');
    if (!valid(job)) throw new Error('Check job lock before starting work');
    return job;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return null;
  }
}

export function recoverable(workspace, job, confirm, prompt) {
  if (!confirm || !prompt?.trim()) throw new Error('Use --confirm-stopped and --prompt with only the remaining work');
  const { dir, run } = scope(workspace);
  const state = read(dir, job);
  if (state.foreground || state.status === 'RELEASED') throw new Error('Job cannot be resumed. Check status');
  if (state.run !== run || state.cwd !== hash(realpathSync(workspace))) throw new Error('Workflow or working directory changed');
  if (state.status === 'SUCCESS' || pending(state.status) || state.status === 'UNTRACKED'
      || (state.status === 'INTERRUPTED' && !stopped(state))) throw new Error('Job is not ready to resume');
  if (existsSync(path.join(dir, job + '.continued'))) throw new Error('Already resumed. Check status');
  return state;
}

// A stopped job may belong to a previous workflow. Never replay it just to clear its lock.
export function releaseStopped(workspace, job, confirm) {
  if (!confirm || !valid(job)) throw new Error('Use --job ID and --confirm-stopped after checking the workspace');
  const { dir } = scope(workspace);
  const state = read(dir, job);
  if (!stopped(state) || state.role !== 'implement' || activeWriter(workspace) !== job) {
    throw new Error('Cannot release an active process or a different writer');
  }
  // Compete with resume on the same exclusive claim. Only the winner may unlock.
  const claim = path.join(dir, job + '.continued');
  writeFileSync(claim, 'released', { mode: 0o600, flag: 'wx' });
  try {
    if (activeWriter(workspace) !== job) throw new Error('Writer changed');
    const temp = path.join(dir, randomUUID() + '.tmp');
    const marked = { ...state, ok: false, status: 'RELEASED', prior_status: state.status, updated_ms: Date.now() };
    writeFileSync(temp, JSON.stringify(marked), { mode: 0o600, flag: 'wx' });
    renameSync(temp, path.join(dir, job + '.json'));
    unlinkSync(path.join(dir, 'writer'));
  } catch (error) {
    unlinkSync(claim);
    throw error;
  }
  return { ok: true, job, status: 'RELEASED' };
}

export function withForegroundWriter(workspace, runner, invoke) {
  const handle = reserve({ workspace, role: 'implement', key: randomUUID(), foreground: runner });
  if (handle.reply) return handle.reply;
  try { return invoke(); }
  finally {
    handle.release();
    handle.discard();
  }
}

export async function startJob(request) {
  const worker = fork(fileURLToPath(import.meta.url), ['--worker'], {
    detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: [],
  });
  return new Promise((resolve, reject) => {
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('Job startup failed. Check status before retrying')));
    worker.once('message', response => {
      worker.unref();
      resolve(response);
    });
    worker.send(request);
  });
}

function reserve(request) {
  const { workspace, role, stage, previous, prompt, session, key, model, effort, timeoutSec, foreground } = request;
  const { dir, run, plan } = scope(workspace, true);
  const revision = existsSync(plan) ? hash(readFileSync(plan)) : null;
  const cwd = hash(realpathSync(workspace));
  const job = hash(JSON.stringify([run, cwd, role, stage, previous, revision, key ?? [session, prompt]]));
  const file = path.join(dir, job + '.json');
  const lock = path.join(dir, 'writer');
  const claim = previous && path.join(dir, previous + '.continued');
  const exclusive = (name, text) => writeFileSync(name, text, { mode: 0o600, flag: 'wx' });
  const state = {
    ok: true, job, status: foreground ? 'RUNNING' : 'STARTING', runner: foreground || 'antigravity',
    foreground: Boolean(foreground), role, stage, run, cwd, previous,
    model, reasoning_effort: effort, timeout_sec: timeoutSec, session_id: session || null,
    worker_pid: process.pid, started_ms: Date.now(),
  };
  const save = (patch, first = false) => {
    Object.assign(state, patch, { updated_ms: Date.now() });
    const temp = path.join(dir, randomUUID() + '.tmp');
    exclusive(temp, JSON.stringify(state) + '\n');
    if (first) {
      try { linkSync(temp, file); } finally { unlinkSync(temp); }
    } else renameSync(temp, file);
  };
  if (existsSync(file)) return { reply: { ...summary(read(dir, job)), duplicate: true } };
  let claimed = false, locked = false, recorded = false;
  const release = () => { if (locked) unlinkSync(lock); };
  try {
    if (claim) {
      recoverable(workspace, previous, true, prompt);
      exclusive(claim, job);
      claimed = true;
    }
    save({}, true);
    recorded = true;
    if (role === 'implement') {
      const current = activeWriter(workspace);
      if (current && current === previous) {
        const old = read(dir, current);
        if (!stopped(old)) throw new Error('Previous worker still active');
        unlinkSync(lock);
      }
      const temp = path.join(dir, randomUUID() + '.tmp');
      exclusive(temp, job);
      try {
        linkSync(temp, lock);
        locked = true;
      } finally { unlinkSync(temp); }
    }
    return { state, save, release, discard: () => unlinkSync(file) };
  } catch (e) {
    release();
    if (recorded) unlinkSync(file);
    if (claimed) unlinkSync(claim);
    if (e.code !== 'EEXIST') throw e;
    if (existsSync(file)) return { reply: { ...summary(read(dir, job)), duplicate: true } };
    return { reply: { ok: false, status: 'BUSY', job: activeWriter(workspace) || job, hint } };
  }
}

async function execute(request, handle) {
  const { state, save } = handle;
  const { workspace, session, model, effort, role, prompt, timeoutSec } = request;
  const args = ['--mode', role === 'implement' ? 'accept-edits' : 'plan',
    '--output-format', 'stream-json', '--print-timeout', timeoutSec + 's'];
  if (session) args.push('--conversation', session);
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  const proc = spawn('agy', [...args, '-p=' + prompt], { cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'] });
  save({ status: 'RUNNING', runner_pid: proc.pid });
  let invalid = false, failed = false, expired = false, watchdog = false, response = '', seen = false;
  let buffer = '', stderr = '', dropping = false;
  const maxLine = 4 * 1024 * 1024;
  const event = line => {
    if (!line.trim()) return;
    try {
      const data = JSON.parse(line);
      const sid = data.conversation_id || data.step_update?.conversation_id || data.result?.conversation_id;
      if (typeof sid === 'string' && /^[\w.:-]{1,180}$/.test(sid) && sid !== state.session_id) save({ session_id: sid });
      if (data.event === 'step_update' && Date.now() - state.updated_ms > 1000) {
        const step = data.step_update?.step_index;
        save(Number.isInteger(step) ? { step } : {});
      }
      if (data.event === 'error' || data.error || data.is_error) failed = true;
      if (data.event === 'result') {
        const r = data.result;
        if (seen || r?.status !== 'SUCCESS' || r.error || r.is_error || r.ok === false) failed = true;
        if (/timeout|DEADLINE_EXCEEDED/i.test(String(r?.status))) expired = true;
        seen = true;
        if (typeof r?.response === 'string') response = r.response.trim();
      }
    } catch { invalid = true; }
  };
  proc.stdout.setEncoding('utf8').on('data', chunk => {
    for (const part of chunk.split(/(?<=\n)/)) {
      if (!dropping) buffer += part;
      if (buffer.length > maxLine) { invalid = true; dropping = true; buffer = ''; }
      if (part.endsWith('\n')) {
        if (!dropping) event(buffer);
        buffer = '';
        dropping = false;
      }
    }
  });
  proc.stderr.setEncoding('utf8').on('data', chunk => {
    stderr = (stderr + chunk).slice(-8192);
    if (/AGY_ERROR:|^\[agy\] print timeout/im.test(stderr)) failed = true;
    if (/\[agy\] print timeout|AGY_ERROR:.*(?:print_timeout|DEADLINE_EXCEEDED)/i.test(stderr)) expired = true;
  });
  const timer = setTimeout(() => {
    watchdog = true;
    proc.kill('SIGTERM');
    // Never claim completion or release a writer while its process is live.
    save({ stopping: true });
  }, timeoutSec * 1000 + 30000);
  proc.on('error', () => { failed = true; });
  const [code, signal] = await new Promise(resolve => proc.once('close', (...args) => resolve(args)));
  clearTimeout(timer);
  if (buffer) event(buffer);
  const status = watchdog ? 'WATCHDOG_TIMEOUT' : expired ? 'AGY_TIMEOUT'
    : failed || code !== 0 ? 'RUNNER_ERROR' : invalid || !seen || !response ? 'INVALID_RESULT' : 'SUCCESS';
  const ok = status === 'SUCCESS';
  const meta = { ok, status, exit_code: code, signal, elapsed_ms: Date.now() - state.started_ms };
  if (ok) {
    if (role === 'review') meta.verdict = (await import('./delegate.mjs')).extractVerdict(response);
    meta.response = response.length > 16000 ? response.slice(0, 14000) + '\n…\n' + response.slice(-2000) : response;
  } else {
    if (role === 'review') meta.verdict = 'MISSING';
    meta.hint = hint;
  }
  save(meta);
}

if (process.argv[2] === '--worker' && process.send && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.once('message', async request => {
    let handle;
    try {
      handle = reserve(request);
      if (process.connected) process.send(handle.reply || { ok: true, status: 'STARTED', job: handle.state.job },
        () => { if (process.connected) process.disconnect(); });
      if (!handle.reply) await execute(request, handle);
    } catch {
      if (!handle?.state && process.connected) process.send({ ok: false, status: 'START_FAILED', hint });
      if (handle?.state) handle.save({ ok: false, status: 'INTERRUPTED', hint });
    } finally {
      if (handle?.state && !live(handle.state.runner_pid)) handle.release();
    }
  });
}
