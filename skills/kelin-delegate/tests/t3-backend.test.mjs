import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildT3Args,
  isPrivateOrTailnetIp,
  resolveMachineEntry,
  resolveT3Model,
  validateWakeUrl,
  wakeMachine,
} from '../scripts/t3-backend.mjs';

const delegateScript = path.resolve(import.meta.dirname, '..', 'scripts', 'delegate.mjs');
const stagesScript = path.resolve(import.meta.dirname, '..', 'scripts', 'stages.mjs');

function runAsync(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [delegateScript, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

function startHttpServer(handler) {
  return new Promise((resolve, reject) => {
    const server = createServer(handler);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

async function setupPendingPlanWorkspace(dir) {
  const kelin = path.join(dir, '.kelin');
  await mkdir(kelin, { recursive: true });
  await writeFile(path.join(kelin, 'state.json'), JSON.stringify({
    mode: 'feature',
    phase: 'design',
  }));
}

async function setupApprovedWorkspace(dir) {
  const kelin = path.join(dir, '.kelin');
  await mkdir(kelin, { recursive: true });
  const planText = '# Plan\n- ok\n';
  const planHash = createHash('sha256').update(planText).digest('hex');
  await writeFile(path.join(kelin, 'plan.md'), planText);
  await writeFile(path.join(kelin, 'state.json'), JSON.stringify({
    mode: 'feature',
    phase: 'build',
  }));
  await writeFile(path.join(kelin, 'plan-gate.json'), JSON.stringify({
    plan: 'plan.md',
    planHash,
    decisions: [],
    lenses: [
      {
        name: 'product',
        verdict: 'approved',
        reviewer: 'codex',
        summary: 'approved',
        findings: [],
      },
      {
        name: 'engineering',
        verdict: 'approved',
        reviewer: 'codex',
        summary: 'approved',
        findings: [],
      },
    ],
  }));
}

async function createT3Env(baseDir, { stubDelayMs = 0, stubMode = 'ok' } = {}) {
  const fakeHome = path.join(baseDir, 'home');
  const t3Home = path.join(baseDir, 't3');
  const binDir = path.join(baseDir, 'bin');
  const logFile = path.join(baseDir, 't3-invocations.jsonl');
  await mkdir(path.join(fakeHome, '.kelin'), { recursive: true });
  await mkdir(path.join(t3Home, 'caches'), { recursive: true });
  await mkdir(path.join(t3Home, 'userdata'), { recursive: true });
  await mkdir(binDir, { recursive: true });

  await writeFile(path.join(t3Home, 'caches', 'codex.json'), JSON.stringify({
    status: 'ready',
    models: [{ slug: 'gpt-6.3-astra', isDefault: true }],
  }));
  await writeFile(path.join(t3Home, 'caches', 'antigravity.json'), JSON.stringify({
    status: 'ready',
    models: [{ slug: 'gemini-3-pro', isDefault: true }],
  }));
  await writeFile(path.join(t3Home, 'caches', 'hermes.json'), JSON.stringify({
    status: 'ready',
    models: [
      { slug: 'nous:hermes-4', isDefault: true },
      { slug: 'openai-codex:gpt-5.4', isDefault: false },
    ],
  }));
  await writeFile(path.join(t3Home, 'caches', 'pi.json'), JSON.stringify({
    status: 'ready',
    models: [{ slug: 'gpt-5.4', isDefault: true }],
  }));
  await writeFile(path.join(t3Home, 'userdata', 'settings.json'), JSON.stringify({
    providerModelPreferences: {
      hermes: { hiddenModels: ['nous:hermes-4'] },
    },
  }));

  const stub = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const stdinText = fs.readFileSync(0, 'utf8');
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ args, stdin: stdinText }) + '\\n');
const finish = () => {
  const mode = process.env.STUB_T3_MODE || ${JSON.stringify(stubMode)};
  if (mode === 'failed-status') {
    process.stdout.write(JSON.stringify({ threadId: 'thr-fail', status: 'failed', error: 'agent crashed' }));
    process.exit(0);
  }
  if (mode === 'bad-json') {
    process.stdout.write('not-json');
    process.exit(0);
  }
  if (mode === 'missing-status') {
    process.stdout.write(JSON.stringify({ threadId: 'thr-nostatus', reply: 'reply without status' }));
    process.exit(0);
  }
  if (mode === 'nonzero') {
    process.stderr.write('t3 server unreachable\\n');
    process.exit(1);
  }
  const threadId = args[0] === 'thread' && args[1] === 'send' ? args[2] : 'thr-new-123';
  process.stdout.write(JSON.stringify({ threadId, status: 'completed', reply: 'T3_STUB_OK:' + stdinText.trim() }));
};
const delay = Number(process.env.STUB_T3_DELAY_MS || ${stubDelayMs});
if (delay > 0) setTimeout(finish, delay); else finish();
`;
  const stubPath = path.join(binDir, 't3');
  await writeFile(stubPath, stub);
  await chmod(stubPath, 0o755);

  const env = {
    ...process.env,
    HOME: fakeHome,
    T3CODE_HOME: t3Home,
    PATH: `${binDir}:${process.env.PATH || ''}`,
  };
  return { fakeHome, t3Home, binDir, logFile, env };
}

test('isPrivateOrTailnetIp and validateWakeUrl strictly enforce loopback/RFC1918/Tailnet allowlist', () => {
  for (const okIp of ['127.0.0.1', '10.0.0.5', '172.16.0.1', '172.31.255.254', '192.168.18.252', '100.64.0.1', '100.127.255.254', '::1', '::ffff:100.100.1.2', 'fd7a:115c:a1e0::1']) {
    assert.equal(isPrivateOrTailnetIp(okIp), true, `expected private/tailnet: ${okIp}`);
  }
  for (const badIp of ['8.8.8.8', '1.1.1.1', '169.254.169.254', '172.15.0.1', '172.32.0.1', '100.63.255.255', '100.128.0.1', '2001:4860:4860::8888', 'not-an-ip']) {
    assert.equal(isPrivateOrTailnetIp(badIp), false, `expected rejected: ${badIp}`);
  }

  assert.equal(validateWakeUrl('http://127.0.0.1:9999/__wake?json=1').sanitizedUrl, 'http://127.0.0.1:9999/__wake');
  assert.equal(validateWakeUrl('https://box.tail0000.ts.net:10000/__wake').host, 'box.tail0000.ts.net');
  assert.equal(validateWakeUrl('http://workstation.lan/__wake').host, 'workstation.lan');
  assert.equal(validateWakeUrl('http://[::1]:8080/__wake').host, '::1');

  for (const badUrl of [
    '',
    'file:///etc/passwd',
    'ftp://127.0.0.1/wake',
    'http://user:pass@127.0.0.1/__wake',
    'https://1.1.1.1/__wake',
    'http://169.254.169.254/latest/meta-data',
    'https://example.com/__wake',
    'https://.ts.net/__wake',
  ]) {
    assert.throws(() => validateWakeUrl(badUrl), `expected throw for ${badUrl}`);
  }
});

test('wakeMachine rejects public DNS resolution, redirects, HTTP errors, and awake=false; succeeds on 200 ok', async () => {
  const pubDns = await wakeMachine(
    { machine: 'box', wake: validateWakeUrl('https://box.tail0000.ts.net/__wake'), wakeTimeoutSec: 5 },
    { lookupFn: async () => [{ address: '93.184.216.34', family: 4 }] },
  );
  assert.equal(pubDns.ok, false);
  assert.match(pubDns.error, /not loopback\/private\/tailnet/);

  let mode = 'redirect';
  const srv = await startHttpServer((req, res) => {
    if (mode === 'redirect') {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest' });
      res.end();
      return;
    }
    if (mode === '503') {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'wol timeout' }));
      return;
    }
    if (mode === 'not-awake') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, awake: false }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, awake: true }));
  });
  try {
    const resolved = { machine: 'local-box', wake: validateWakeUrl(`${srv.url}/__wake`), wakeTimeoutSec: 5 };

    const redirRes = await wakeMachine(resolved);
    assert.equal(redirRes.ok, false);

    mode = '503';
    const errRes = await wakeMachine(resolved);
    assert.equal(errRes.ok, false);
    assert.match(errRes.error, /HTTP 503/);

    mode = 'not-awake';
    const asleepRes = await wakeMachine(resolved);
    assert.equal(asleepRes.ok, false);
    assert.match(asleepRes.error, /awake=false/);

    mode = 'ok';
    const okRes = await wakeMachine(resolved);
    assert.equal(okRes.ok, true);
    assert.equal(okRes.woke, true);

    // P1 #5: body read error after HTTP 200 header must fail closed
    const bodyErr = await wakeMachine(resolved, {
      fetchFn: async () => ({
        ok: true,
        status: 200,
        text: async () => { throw new Error('body read timeout'); },
      }),
    });
    assert.equal(bodyErr.ok, false);
    assert.match(bodyErr.error, /Failed to read wake response/);
  } finally {
    await srv.close();
  }
});

test('resolveT3Model respects hiddenModels and buildT3Args constructs start/send args', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-t3-model-'));
  try {
    const { t3Home } = await createT3Env(dir);
    assert.equal(resolveT3Model('hermes', undefined, t3Home), 'openai-codex:gpt-5.4');
    assert.equal(resolveT3Model('hermes', 'explicit:model', t3Home), 'explicit:model');
    assert.equal(resolveT3Model('pi', undefined, t3Home), 'gpt-5.4');

    const startArgs = buildT3Args({ workspace: '/repo', runner: 'hermes', effort: 'high', baseDir: t3Home });
    assert.deepEqual(startArgs, [
      'thread', 'start', '--base-dir', t3Home,
      '--provider', 'hermes', '--model', 'openai-codex:gpt-5.4',
      '--option', 'reasoning_effort=high',
      '--wait', '--json', '/repo', '-',
    ]);

    const sendArgs = buildT3Args({ workspace: '/repo', runner: 'hermes', session: 'thr-1', baseDir: t3Home });
    assert.deepEqual(sendArgs, ['thread', 'send', '--base-dir', t3Home, 'thr-1', '--wait', '--json', '-']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('stages.mjs validates backend t3 (implement-only) and leaves default CLI shape untouched', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-t3-stages-'));
  try {
    const env = { ...process.env, HOME: dir };

    const showDefault = spawnSync(process.execPath, [stagesScript, 'show'], { env, encoding: 'utf8' });
    assert.equal(showDefault.status, 0, showDefault.stderr);
    const defJson = JSON.parse(showDefault.stdout);
    assert.equal('backend' in defJson.stages.build, false);
    assert.equal('machine' in defJson.stages.build, false);

    // ENG-01: read-only stages reject backend=t3
    for (const st of ['review', 'plan-review', 'investigate', 'verify']) {
      const bad = spawnSync(process.execPath, [stagesScript, 'set', st, '--runner', 'codex', '--backend', 't3'], { env, encoding: 'utf8' });
      assert.equal(bad.status, 1, `expected reject for ${st}`);
      assert.match(bad.stdout, /cannot enforce read-only sandbox/);
    }

    // hermes / pi rejected on cli backend
    const badCliHermes = spawnSync(process.execPath, [stagesScript, 'set', 'build', '--runner', 'hermes'], { env, encoding: 'utf8' });
    assert.equal(badCliHermes.status, 1);
    assert.match(badCliHermes.stdout, /requires --backend t3/);

    // implement + t3 accepts hermes / pi and optional machine
    const setBuild = spawnSync(process.execPath, [stagesScript, 'set', 'build', '--runner', 'pi', '--backend', 't3', '--machine', 'workstation'], { env, encoding: 'utf8' });
    assert.equal(setBuild.status, 0, setBuild.stdout + setBuild.stderr);
    const setBuildJson = JSON.parse(setBuild.stdout);
    assert.equal(setBuildJson.stages.build.runner, 'pi');
    assert.equal(setBuildJson.stages.build.backend, 't3');
    assert.equal(setBuildJson.stages.build.machine, 'workstation');

    // switching back to cli clears backend and machine
    const backCli = spawnSync(process.execPath, [stagesScript, 'set', 'build', '--runner', 'codex', '--backend', 'cli'], { env, encoding: 'utf8' });
    assert.equal(backCli.status, 0, backCli.stdout + backCli.stderr);
    const backJson = JSON.parse(backCli.stdout);
    assert.equal('backend' in backJson.stages.build, false);
    assert.equal('machine' in backJson.stages.build, false);

    // P1 #4 & R2 regressions: explicit --backend cli overrides global/host t3 (even when currentHost has cli),
    // --stage build --runner codex inherits global t3 when stage has no saved runner,
    // explicit --machine on a CLI stage is rejected (never silently dropped), and test uses stub binaries (CI-safe).
    const stubBin = path.join(dir, 'stub-bin');
    await mkdir(stubBin, { recursive: true });
    for (const binName of ['codex', 't3']) {
      const p = path.join(stubBin, binName);
      await writeFile(p, '#!/usr/bin/env node\nprocess.exit(0);\n');
      await chmod(p, 0o755);
    }
    const stubEnv = { ...env, PATH: `${stubBin}:/usr/bin:/bin`, KELIN_HOST: 'antigravity' };
    const t3StubHome = path.join(dir, 't3-stub');
    await mkdir(path.join(t3StubHome, 'caches'), { recursive: true });
    await writeFile(path.join(t3StubHome, 'caches', 'codex.json'), JSON.stringify({
      status: 'ready',
      models: [{ slug: 'gpt-6.3-astra', isDefault: true }],
    }));

    await mkdir(path.join(dir, '.kelin'), { recursive: true });
    await writeFile(path.join(dir, '.kelin', 'delegate.json'), JSON.stringify({
      backend: 't3',
      hosts: { antigravity: { backend: 'cli' } },
      roles: {},
    }));
    const workRepo = path.join(dir, 'repo');
    await mkdir(workRepo, { recursive: true });

    // R2 #2a: global backend:"t3" with no saved build runner -> --stage build --runner codex inherits t3
    const inheritStage = spawnSync(process.execPath, [
      delegateScript, 'run', '--stage', 'build', '--runner', 'codex', '--dry-run', '--workspace', workRepo, '--prompt', 'inherit',
    ], { env: { ...stubEnv, KELIN_HOST: 'codex', T3CODE_HOME: t3StubHome }, encoding: 'utf8' });
    assert.equal(inheritStage.status, 0, inheritStage.stdout + inheritStage.stderr);
    assert.equal(JSON.parse(inheritStage.stdout).backend, 't3');

    // R2 #2b: global backend:"t3" + currentHost backend:"cli" -> saving global build --backend cli persists explicit "cli"
    const overrideCli = spawnSync(process.execPath, [stagesScript, 'set', 'build', '--runner', 'codex', '--backend', 'cli'], { env: stubEnv, encoding: 'utf8' });
    assert.equal(overrideCli.status, 0, overrideCli.stdout + overrideCli.stderr);
    const overrideJson = JSON.parse(overrideCli.stdout);
    assert.equal('backend' in overrideJson.stages.build, false);
    const savedCfg = JSON.parse(await readFile(path.join(dir, '.kelin', 'delegate.json'), 'utf8'));
    assert.equal(savedCfg.stages.build.backend, 'cli');

    // Other host (codex, without host cli override) still respects saved build backend:"cli"
    const dryCli = spawnSync(process.execPath, [
      delegateScript, 'run', '--stage', 'build', '--dry-run', '--workspace', workRepo, '--prompt', 'test',
    ], { env: { ...stubEnv, KELIN_HOST: 'codex' }, encoding: 'utf8' });
    assert.equal(dryCli.status, 0, dryCli.stdout + dryCli.stderr);
    const dryCliJson = JSON.parse(dryCli.stdout);
    assert.equal('backend' in dryCliJson, false);
    assert.deepEqual(dryCliJson.sandbox, ['-s', 'workspace-write']);

    // R2 #1: explicit --machine on a CLI stage MUST be rejected (never silently dropped into local CLI)
    const cliWithMachine = spawnSync(process.execPath, [
      delegateScript, 'run', '--stage', 'build', '--machine', 'remoteBox', '--dry-run', '--workspace', workRepo, '--prompt', 'nope',
    ], { env: { ...stubEnv, KELIN_HOST: 'codex' }, encoding: 'utf8' });
    assert.equal(cliWithMachine.status, 1, `expected reject when --machine passed to CLI stage: ${cliWithMachine.stdout}`);
    assert.match(cliWithMachine.stdout, /--machine requires --backend t3/);

    // R3 regression: inherited global backend:"t3" + saved machine (even without explicit stage backend) survives switching --runner
    await writeFile(path.join(dir, '.kelin', 'delegate.json'), JSON.stringify({
      backend: 't3',
      roles: {},
      stages: { build: { runner: 'antigravity', machine: 'remoteBox' } },
      machines: { remoteBox: { environmentId: 'env-remote-1' } },
    }));
    const switchRunnerKeepMachine = spawnSync(process.execPath, [
      delegateScript, 'run', '--stage', 'build', '--runner', 'codex', '--dry-run', '--workspace', workRepo, '--prompt', 'switch',
    ], { env: { ...stubEnv, KELIN_HOST: 'codex', T3CODE_HOME: t3StubHome }, encoding: 'utf8' });
    assert.equal(switchRunnerKeepMachine.status, 1, `expected remote machine kept and rejected: ${switchRunnerKeepMachine.stdout}`);
    assert.match(switchRunnerKeepMachine.stdout, /refusing silent local fallback/i);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('stages.mjs backend and machine CLI subcommands manage global/host defaults and machine inventory safely', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-t3-cli-mgmt-'));
  try {
    const env = { ...process.env, HOME: dir };
    for (const k of [
      'HERMES_PLUGIN_ROOT', 'HERMES_SESSION_ID', 'KELIN_HOST',
      'CODEX_THREAD_ID', 'PLUGIN_ROOT', 'ZCODE_PLUGIN_ROOT',
      'CODEBUDDY_PLUGIN_ROOT', 'WORKBUDDY_PLUGIN_ROOT',
    ]) delete env[k];
    const runStages = (args, expectStatus = 0) => {
      const r = spawnSync(process.execPath, [stagesScript, ...args], { env, encoding: 'utf8' });
      assert.equal(r.status, expectStatus, `stages ${args.join(' ')} -> ${r.stdout}${r.stderr}`);
      return JSON.parse(r.stdout);
    };

    // Initial backend & machines
    assert.equal(runStages(['backend', 'show']).backend, 'cli');
    assert.deepEqual(runStages(['machine', 'list']).machines, {});

    // Machine set rejects public wakeUrl, invalid name, conflicting flags, and empty entries
    assert.match(runStages(['machine', 'set', 'badBox', '--wake-url', 'https://example.com/__wake'], 1).error, /wakeUrl hostname/);
    assert.match(runStages(['machine', 'set', '../evil', '--local'], 1).error, /Use machine set/);
    assert.match(runStages(['machine', 'set', 'box', '--local', '--remote'], 1).error, /Cannot combine --local and --remote/);
    assert.match(runStages(['machine', 'set', 'box', '--wake-timeout', '30'], 1).error, /must configure at least one/);

    // P1-1: --remote requires an environmentId so a machine cannot silently fall back to local T3
    runStages(['machine', 'set', 'localProfile', '--local', '--base-dir', '/tmp/t3-profile']);
    assert.match(runStages(['machine', 'set', 'localProfile', '--remote'], 1).error, /--remote requires --env-id/);
    runStages(['machine', 'remove', 'localProfile']);

    // Machine set merges fields cleanly, supports --local -> --remote and --clear-wake-url
    const added = runStages([
      'machine', 'set', 'workstation',
      '--env-id', 'env-ws-1',
      '--wake-url', 'https://ws.tail0000.ts.net:10000/__wake?json=1',
      '--wake-timeout', '45',
    ]);
    assert.equal(added.action, 'machine:set');
    assert.equal(added.entry.environmentId, 'env-ws-1');
    assert.equal(added.entry.wakeTimeoutSec, 45);

    const updated = runStages(['machine', 'set', 'workstation', '--local']);
    assert.equal(updated.entry.environmentId, 'env-ws-1');
    assert.equal(updated.entry.local, true);

    const remoteCleared = runStages(['machine', 'set', 'workstation', '--remote', '--clear-wake-url']);
    assert.equal('local' in remoteCleared.entry, false);
    assert.equal('wakeUrl' in remoteCleared.entry, false);
    assert.equal('wakeTimeoutSec' in remoteCleared.entry, false);
    assert.equal(remoteCleared.entry.environmentId, 'env-ws-1');

    // P1-2: explicit host cli saved BEFORE global t3 must survive switching global backend to t3
    const preHostCli = runStages(['backend', 'cli', '--host', 'codex']);
    assert.equal(preHostCli.backend, 'cli');
    assert.equal(runStages(['backend', 'show', '--host', 'codex']).hostBackend, 'cli');

    const setGlobalT3 = runStages(['backend', 't3']);
    assert.equal(setGlobalT3.backend, 't3');
    assert.equal(runStages(['backend', 'show']).globalBackend, 't3');
    assert.equal(runStages(['backend', 'show', '--host', 'codex']).backend, 'cli');
    assert.equal(runStages(['backend', 'show', '--host', 'antigravity']).backend, 't3');

    // Inside a Codex host session (CODEX_THREAD_ID set), codex keeps explicit cli while globalBackend is t3
    const codexSessionShow = JSON.parse(spawnSync(process.execPath, [stagesScript, 'backend', 'show'], {
      env: { ...env, CODEX_THREAD_ID: 'codex-session-1' },
      encoding: 'utf8',
    }).stdout);
    assert.equal(codexSessionShow.globalBackend, 't3');
    assert.equal(codexSessionShow.backend, 'cli');

    // backend reset --host codex restores inheritance from global t3
    assert.equal(runStages(['backend', 'reset', '--host', 'codex']).backend, 't3');
    assert.equal(runStages(['backend', 'cli', '--host', 'codex']).backend, 'cli');

    // Stage with T3-only runner+machine pins backend=t3 so host cli override (codex) never crashes
    runStages(['set', 'build', '--runner', 'pi', '--machine', 'workstation']);
    assert.equal(runStages(['show', '--host', 'codex']).stages.build.backend, 't3');

    // Cannot remove machine still referenced by a stage
    assert.match(runStages(['machine', 'remove', 'workstation'], 1).error, /still referenced by stage\(s\): build/);

    // Hand-edited stage relying solely on inherited global t3 blocks backend cli before save
    await writeFile(path.join(dir, '.kelin', 'delegate.json'), JSON.stringify({
      backend: 't3',
      roles: {},
      stages: { build: { runner: 'pi', machine: 'workstation' } },
      machines: { workstation: { environmentId: 'env-ws-1' } },
    }));
    assert.match(runStages(['backend', 'cli'], 1).error, /requires --backend t3/);
    assert.equal(runStages(['backend', 'show']).globalBackend, 't3');

    // Reset build stage, then both machine remove and backend reset succeed cleanly
    runStages(['reset', 'build']);
    const removed = runStages(['machine', 'remove', 'workstation']);
    assert.deepEqual(removed.machines, {});
    assert.match(runStages(['machine', 'remove', 'workstation'], 1).error, /Unknown machine/);

    runStages(['backend', 'reset']);
    assert.equal(runStages(['backend', 'show']).globalBackend, 'cli');
    const finalCfg = JSON.parse(await readFile(path.join(dir, '.kelin', 'delegate.json'), 'utf8'));
    assert.equal('backend' in finalCfg, false);
    assert.equal('machines' in finalCfg, false);
    assert.equal('stages' in finalCfg, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('delegate.mjs enforces ENG-01 read-only block, PLAN_BLOCKED, implement execution, resume, and onboard --scan', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-t3-delegate-'));
  try {
    const workDir = path.join(dir, 'repo');
    await mkdir(workDir, { recursive: true });
    const { logFile, env } = await createT3Env(dir);

    // onboard --scan reports t3_backend when t3 is on PATH
    const scan = spawnSync(process.execPath, [delegateScript, 'onboard', '--scan'], { env, encoding: 'utf8' });
    assert.equal(scan.status, 0, scan.stderr);
    const scanJson = JSON.parse(scan.stdout);
    assert.equal(scanJson.t3_backend?.available, true);
    assert.deepEqual(scanJson.t3_backend?.roles, ['implement']);

    // ENG-01: all 3 read-only roles rejected (including --session and --dry-run) without spawning t3
    for (const args of [
      ['run', '--role', 'review', '--runner', 'codex', '--backend', 't3', '--workspace', workDir, '--prompt', 'review this'],
      ['run', '--role', 'critique', '--runner', 'codex', '--backend', 't3', '--workspace', workDir, '--prompt', 'critique plan'],
      ['run', '--role', 'diagnose', '--runner', 'codex', '--backend', 't3', '--workspace', workDir, '--prompt', 'diagnose bug'],
      ['run', '--stage', 'review', '--runner', 'codex', '--backend', 't3', '--workspace', workDir, '--session', 'thr-old', '--prompt', 'continue'],
      ['run', '--role', 'review', '--runner', 'codex', '--backend', 't3', '--workspace', workDir, '--dry-run', '--prompt', 'dry'],
    ]) {
      const res = spawnSync(process.execPath, [delegateScript, ...args], { env, encoding: 'utf8' });
      assert.equal(res.status, 1, `expected reject for ${args.join(' ')}`);
      assert.match(res.stdout, /cannot enforce read-only sandbox/);
    }
    await assert.rejects(() => readFile(logFile, 'utf8'));

    // PLAN_BLOCKED when workflow is still in design phase
    await setupPendingPlanWorkspace(workDir);
    const blocked = spawnSync(process.execPath, [
      delegateScript, 'run', '--role', 'implement', '--runner', 'hermes', '--backend', 't3',
      '--workspace', workDir, '--prompt', 'build x',
    ], { env, encoding: 'utf8' });
    assert.equal(blocked.status, 1);
    assert.equal(JSON.parse(blocked.stdout).status, 'PLAN_BLOCKED');

    // Approve plan, then test --background rejection (ENG-03) and empty prompt rejection
    await setupApprovedWorkspace(workDir);
    const bgRes = spawnSync(process.execPath, [
      delegateScript, 'run', '--role', 'implement', '--runner', 'antigravity', '--backend', 't3', '--background',
      '--workspace', workDir, '--prompt', 'build x',
    ], { env, encoding: 'utf8' });
    assert.equal(bgRes.status, 1);
    assert.match(bgRes.stdout, /--background is not supported with --backend t3/);

    const emptyPrompt = spawnSync(process.execPath, [
      delegateScript, 'run', '--role', 'implement', '--runner', 'hermes', '--backend', 't3',
      '--workspace', workDir, '--session', 'thr-1',
    ], { env, encoding: 'utf8' });
    assert.equal(emptyPrompt.status, 1);
    assert.match(emptyPrompt.stdout, /non-empty --prompt/);

    // Successful implement via hermes (hiddenModels skipped -> openai-codex:gpt-5.4) and pi
    for (const [runner, expectedModel] of [['hermes', 'openai-codex:gpt-5.4'], ['pi', 'gpt-5.4'], ['antigravity', 'gemini-3-pro'], ['codex', 'gpt-6.3-astra']]) {
      const ok = spawnSync(process.execPath, [
        delegateScript, 'run', '--role', 'implement', '--runner', runner, '--backend', 't3',
        '--workspace', workDir, '--prompt', `task for ${runner}`,
      ], { env, encoding: 'utf8' });
      assert.equal(ok.status, 0, `${runner} failed: ${ok.stdout} ${ok.stderr}`);
      const payload = JSON.parse(ok.stdout);
      assert.equal(payload.ok, true);
      assert.equal(payload.status, 'SUCCESS');
      assert.equal(payload.backend, 't3');
      assert.equal(payload.model, expectedModel);
      assert.equal(payload.session_id, 'thr-new-123');
      assert.equal(payload.resumable, true);
      assert.equal(payload.response, `T3_STUB_OK:task for ${runner}`);
    }

    // Resume via --session sends `t3 thread send <id> --wait --json -`
    const resumed = spawnSync(process.execPath, [
      delegateScript, 'run', '--role', 'implement', '--runner', 'hermes', '--backend', 't3',
      '--workspace', workDir, '--session', 'thr-resume-9', '--prompt', 'follow up',
    ], { env, encoding: 'utf8' });
    assert.equal(resumed.status, 0, resumed.stdout + resumed.stderr);
    assert.equal(JSON.parse(resumed.stdout).session_id, 'thr-resume-9');

    const lines = (await readFile(logFile, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    const lastCall = lines[lines.length - 1];
    assert.deepEqual(lastCall.args.slice(0, 3), ['thread', 'send', 'thr-resume-9']);
    assert.equal(lastCall.stdin, 'follow up');

    // Non-completed status, missing status, and invalid JSON fail closed
    for (const mode of ['failed-status', 'missing-status', 'bad-json', 'nonzero']) {
      const fail = spawnSync(process.execPath, [
        delegateScript, 'run', '--role', 'implement', '--runner', 'pi', '--backend', 't3',
        '--workspace', workDir, '--prompt', 'fail check',
      ], { env: { ...env, STUB_T3_MODE: mode }, encoding: 'utf8' });
      assert.equal(fail.status, 1, `expected fail-closed for mode=${mode}`);
      assert.equal(JSON.parse(fail.stdout).status, 'ERROR');
    }

    // P2 #3: codex on t3 respects hiddenModels instead of forcing hidden CLI default
    const { t3Home } = await createT3Env(path.join(dir, 'codex-hidden'));
    await writeFile(path.join(t3Home, 'caches', 'codex.json'), JSON.stringify({
      status: 'ready',
      models: [
        { slug: 'gpt-6.3-astra', isDefault: true },
        { slug: 'gpt-6.3-visible', isDefault: false },
      ],
    }));
    await writeFile(path.join(t3Home, 'userdata', 'settings.json'), JSON.stringify({
      providerModelPreferences: { codex: { hiddenModels: ['gpt-6.3-astra'] } },
    }));
    const codexHiddenDry = spawnSync(process.execPath, [
      delegateScript, 'run', '--stage', 'build', '--runner', 'codex', '--backend', 't3', '--dry-run',
      '--workspace', workDir, '--prompt', 'check hidden model',
    ], { env: { ...env, T3CODE_HOME: t3Home }, encoding: 'utf8' });
    assert.equal(codexHiddenDry.status, 0, codexHiddenDry.stdout + codexHiddenDry.stderr);
    assert.equal(JSON.parse(codexHiddenDry.stdout).model, 'gpt-6.3-visible');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('delegate.mjs fails closed on unknown/remote machines and failing wakeUrl, never wakes on --dry-run, and enforces BUSY lock', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-t3-machine-'));
  let wakeHits = 0;
  let wakeOk = true;
  const srv = await startHttpServer((req, res) => {
    wakeHits += 1;
    if (!wakeOk) {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'still sleeping' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, awake: true }));
  });
  try {
    const workDir = path.join(dir, 'repo');
    await mkdir(workDir, { recursive: true });
    await setupApprovedWorkspace(workDir);
    const { fakeHome, logFile, env } = await createT3Env(dir);

    await writeFile(path.join(fakeHome, '.kelin', 'delegate.json'), JSON.stringify({
      roles: {},
      machines: {
        remoteBox: { environmentId: 'env-remote-uuid', wakeUrl: `${srv.url}/__wake` },
        localWakeBox: { local: true, wakeUrl: `${srv.url}/__wake`, wakeTimeoutSec: 5 },
      },
    }));

    assert.equal(resolveMachineEntry('missing', { machines: {} }).ok, false);

    // Unknown machine -> fail closed, 0 wake hits, 0 t3 invocations
    const unknown = spawnSync(process.execPath, [
      delegateScript, 'run', '--role', 'implement', '--runner', 'pi', '--backend', 't3', '--machine', 'missing',
      '--workspace', workDir, '--prompt', 'x',
    ], { env, encoding: 'utf8' });
    assert.equal(unknown.status, 1);
    assert.match(unknown.stdout, /Unknown machine/);

    // Remote machine with environmentId (not local:true) -> fail closed (refuse silent local fallback)
    const remote = spawnSync(process.execPath, [
      delegateScript, 'run', '--role', 'implement', '--runner', 'pi', '--backend', 't3', '--machine', 'remoteBox',
      '--workspace', workDir, '--prompt', 'x',
    ], { env, encoding: 'utf8' });
    assert.equal(remote.status, 1);
    assert.match(remote.stdout, /refusing silent local fallback/i);
    assert.equal(wakeHits, 0);

    // --dry-run with localWakeBox MUST NOT hit wakeUrl
    const dry = spawnSync(process.execPath, [
      delegateScript, 'run', '--role', 'implement', '--runner', 'pi', '--backend', 't3', '--machine', 'localWakeBox',
      '--dry-run', '--workspace', workDir, '--prompt', 'preview',
    ], { env, encoding: 'utf8' });
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    assert.equal(JSON.parse(dry.stdout).status, 'DRY_RUN');
    assert.equal(wakeHits, 0);

    // Failing wakeUrl -> fail closed, never spawns t3
    wakeOk = false;
    const wakeFail = await runAsync([
      'run', '--role', 'implement', '--runner', 'pi', '--backend', 't3', '--machine', 'localWakeBox',
      '--workspace', workDir, '--prompt', 'after fail',
    ], env);
    assert.equal(wakeFail.status, 1);
    assert.match(wakeFail.stdout, /HTTP 503/);
    assert.equal(wakeHits, 1);
    await assert.rejects(() => readFile(logFile, 'utf8'));

    // Passing wakeUrl -> wakes and executes stub t3
    wakeOk = true;
    const wakePass = await runAsync([
      'run', '--role', 'implement', '--runner', 'pi', '--backend', 't3', '--machine', 'localWakeBox',
      '--workspace', workDir, '--prompt', 'after wake',
    ], env);
    assert.equal(wakePass.status, 0, wakePass.stdout + wakePass.stderr);
    assert.equal(wakeHits, 2);

    // ENG-03: synchronous withForegroundWriter blocks concurrent implement dispatch with BUSY
    const slowChild = spawn(process.execPath, [
      delegateScript, 'run', '--role', 'implement', '--runner', 'pi', '--backend', 't3',
      '--workspace', workDir, '--prompt', 'slow write',
    ], { env: { ...env, STUB_T3_DELAY_MS: '1200' }, stdio: ['ignore', 'pipe', 'pipe'] });

    let slowOut = '';
    slowChild.stdout.on('data', (d) => { slowOut += d; });
    await new Promise((r) => setTimeout(r, 250));
    const concurrent = spawnSync(process.execPath, [
      delegateScript, 'run', '--role', 'implement', '--runner', 'hermes', '--backend', 't3',
      '--workspace', workDir, '--prompt', 'second write',
    ], { env, encoding: 'utf8' });
    const slowExit = await new Promise((r) => slowChild.on('close', r));

    assert.equal(concurrent.status, 1);
    assert.equal(JSON.parse(concurrent.stdout).status, 'BUSY');
    assert.equal(slowExit, 0, slowOut);
    assert.equal(JSON.parse(slowOut).status, 'SUCCESS');
  } finally {
    await srv.close();
    await rm(dir, { recursive: true, force: true });
  }
});
