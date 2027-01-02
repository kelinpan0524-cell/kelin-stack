import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const repo = path.resolve(import.meta.dirname, '..');
const installer = path.join(repo, 'install.sh');
const AGY_PROFILE_HASH = 'ac0a3dfd6dddb20962cecff6ee5fe65e19d3923be20e52c5ab52ff877f7e4c32';

test('t3-workflows templates contain no hardcoded personal Tailscale domains or environment UUIDs', () => {
  for (const name of ['kelin-orchestrate.ts', 'kelin-tri-diagnose.ts']) {
    const content = readFileSync(path.join(repo, 'assets', 't3-workflows', name), 'utf8');
    assert.equal(/tail[0-9a-f]{4,}\.ts\.net/i.test(content), false, `${name} must not hardcode personal tailnet domain`);
    assert.equal(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(content), false, `${name} must not hardcode personal environment UUID`);
    assert.equal(/192\.168\.\d+\.\d+/.test(content), false, `${name} must not hardcode personal LAN IP`);
    assert.equal(content.includes('.text().catch('), false, `${name} must not swallow wake body read errors`);
  }
  const orch = readFileSync(path.join(repo, 'assets', 't3-workflows', 'kelin-orchestrate.ts'), 'utf8');
  assert.match(orch, /concurrency:\s*1/);
  assert.match(orch, /approvedPlan\s*=\s*revised\.value/);
  assert.match(orch, /const activeProject\s*=/);
  assert.match(orch, /sameBuilderSpec/);
});

test('install.sh --host t3code installs workflows + isolated Antigravity plugin, guards targets, and uninstalls cleanly', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-t3code-inst-'));
  try {
    const fakeHome = path.join(dir, 'home');
    const t3Home = path.join(dir, 't3-home');
    await mkdir(fakeHome, { recursive: true });
    const env = { ...process.env, HOME: fakeHome, T3CODE_HOME: t3Home };

    const wfDir = path.join(t3Home, 'workflows');
    const agyPluginDir = path.join(t3Home, 'userdata', 'providers', 'antigravity', AGY_PROFILE_HASH, 'config', 'plugins', 'kelin-stack');
    const settingsFile = path.join(t3Home, 'userdata', 'settings.json');

    // Unsupported flags rejected with exit 2
    for (const extra of [
      ['--scope', 'project'],
      ['--scope', 'user', '--symlink'],
      ['--scope', 'user', '--subset', 'kelin-mode'],
      ['--scope', 'user', '--path', dir],
    ]) {
      const bad = spawnSync('bash', [installer, '--host', 't3code', ...extra], { encoding: 'utf8', env });
      assert.equal(bad.status, 2, `expected exit 2 for ${extra.join(' ')}; got ${bad.status}: ${bad.stdout}${bad.stderr}`);
    }

    // --dry-run does not create T3CODE_HOME or write anything
    const dry = spawnSync('bash', [installer, '--host', 't3code', '--scope', 'user', '--dry-run'], { encoding: 'utf8', env });
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    assert.equal(existsSync(t3Home), false);

    // Pre-existing settings.json and custom user workflow must remain untouched
    await mkdir(path.dirname(settingsFile), { recursive: true });
    await writeFile(settingsFile, '{"telemetryTier":"off"}\n');
    await mkdir(wfDir, { recursive: true });
    await writeFile(path.join(wfDir, 'user-custom.ts'), '// user workflow\n');

    // Full install
    const inst = spawnSync('bash', [installer, '--host', 't3code', '--scope', 'user'], { encoding: 'utf8', env });
    assert.equal(inst.status, 0, inst.stdout + inst.stderr);
    assert.equal(existsSync(path.join(wfDir, 'kelin-orchestrate.ts')), true);
    assert.equal(existsSync(path.join(wfDir, 'kelin-tri-diagnose.ts')), true);
    assert.equal(existsSync(path.join(wfDir, 'user-custom.ts')), true);
    assert.equal(readFileSync(settingsFile, 'utf8'), '{"telemetryTier":"off"}\n');

    const wfManifest = JSON.parse(readFileSync(path.join(wfDir, '.kelin-t3-install.json'), 'utf8'));
    assert.equal(wfManifest.mode, 't3code-workflows');
    assert.deepEqual(wfManifest.entries, ['kelin-orchestrate.ts', 'kelin-tri-diagnose.ts']);

    const pluginManifest = JSON.parse(readFileSync(path.join(agyPluginDir, '.kelin-install.json'), 'utf8'));
    assert.equal(pluginManifest.mode, 't3code-antigravity-plugin');
    assert.equal(existsSync(path.join(agyPluginDir, '.antigravity-plugin', 'plugin.json')), true);
    assert.equal(existsSync(path.join(agyPluginDir, 'hooks.json')), true);
    assert.equal(existsSync(path.join(agyPluginDir, 'skills', 'kelin-delegate', 'scripts', 't3-backend.mjs')), true);
    assert.equal(existsSync(path.join(agyPluginDir, 'skills', 'kelin-delegate', 'tests')), false);
    assert.equal(existsSync(path.join(agyPluginDir, 'assets', 't3-workflows')), false);

    // Validate installed T3 Antigravity plugin with `agy plugin validate --strict` if agy is available
    const hasAgy = spawnSync('which', ['agy'], { encoding: 'utf8' }).status === 0;
    if (hasAgy) {
      const validated = spawnSync('agy', ['plugin', 'validate', agyPluginDir, '--strict', '--json'], { encoding: 'utf8', env });
      assert.equal(validated.status, 0, validated.stdout + validated.stderr);
      const report = JSON.parse(validated.stdout);
      assert.equal(report.findings?.length ?? 0, 0, JSON.stringify(report.findings));
      assert.equal(report.components?.skills, 36);
      assert.equal(report.components?.hooks, 2);
      assert.equal(report.components?.rules, 1);
    }

    // Idempotent reinstall
    const reinstall = spawnSync('bash', [installer, '--host', 't3code', '--scope', 'user'], { encoding: 'utf8', env });
    assert.equal(reinstall.status, 0, reinstall.stdout + reinstall.stderr);

    // Simulated atomic swap failure leaves existing plugin intact
    const swapFail = spawnSync('bash', [installer, '--host', 't3code', '--scope', 'user'], {
      encoding: 'utf8',
      env: { ...env, KELIN_INSTALL_SIMULATE_SWAP_FAIL: '1' },
    });
    assert.notEqual(swapFail.status, 0);
    assert.equal(existsSync(path.join(agyPluginDir, '.antigravity-plugin', 'plugin.json')), true);

    // --uninstall --dry-run deletes nothing
    const uninstDry = spawnSync('bash', [installer, '--host', 't3code', '--scope', 'user', '--uninstall', '--dry-run'], { encoding: 'utf8', env });
    assert.equal(uninstDry.status, 0, uninstDry.stdout + uninstDry.stderr);
    assert.equal(existsSync(path.join(wfDir, 'kelin-orchestrate.ts')), true);
    assert.equal(existsSync(agyPluginDir), true);

    // --uninstall removes only manifest-owned workflows & plugin, keeps user-custom.ts & settings.json
    const uninst = spawnSync('bash', [installer, '--host', 't3code', '--scope', 'user', '--uninstall'], { encoding: 'utf8', env });
    assert.equal(uninst.status, 0, uninst.stdout + uninst.stderr);
    assert.equal(existsSync(path.join(wfDir, 'kelin-orchestrate.ts')), false);
    assert.equal(existsSync(path.join(wfDir, 'kelin-tri-diagnose.ts')), false);
    assert.equal(existsSync(path.join(wfDir, '.kelin-t3-install.json')), false);
    assert.equal(existsSync(agyPluginDir), false);
    assert.equal(readFileSync(path.join(wfDir, 'user-custom.ts'), 'utf8'), '// user workflow\n');
    assert.equal(readFileSync(settingsFile, 'utf8'), '{"telemetryTier":"off"}\n');

    // Pre-existing unmanaged kelin-orchestrate.ts is skipped without overwriting
    await writeFile(path.join(wfDir, 'kelin-orchestrate.ts'), '// user customized orchestrate\n');
    const skipInst = spawnSync('bash', [installer, '--host', 't3code', '--scope', 'user'], { encoding: 'utf8', env });
    assert.equal(skipInst.status, 0, skipInst.stdout + skipInst.stderr);
    assert.equal(readFileSync(path.join(wfDir, 'kelin-orchestrate.ts'), 'utf8'), '// user customized orchestrate\n');
    assert.equal(existsSync(path.join(wfDir, 'kelin-tri-diagnose.ts')), true);
    const partialMf = JSON.parse(readFileSync(path.join(wfDir, '.kelin-t3-install.json'), 'utf8'));
    assert.deepEqual(partialMf.entries, ['kelin-tri-diagnose.ts']);

    // Uninstalling after partial install leaves unmanaged kelin-orchestrate.ts intact
    const partialUninst = spawnSync('bash', [installer, '--host', 't3code', '--scope', 'user', '--uninstall'], { encoding: 'utf8', env });
    assert.equal(partialUninst.status, 0, partialUninst.stdout + partialUninst.stderr);
    assert.equal(readFileSync(path.join(wfDir, 'kelin-orchestrate.ts'), 'utf8'), '// user customized orchestrate\n');
    assert.equal(existsSync(path.join(wfDir, 'kelin-tri-diagnose.ts')), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('install.sh --host t3code refuses symlinked T3CODE_HOME, workflows dir, or foreign plugin dir', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-t3code-guard-'));
  try {
    const fakeHome = path.join(dir, 'home');
    const realTarget = path.join(dir, 'real-target');
    const linkT3 = path.join(dir, 'link-t3');
    await mkdir(fakeHome, { recursive: true });
    await mkdir(realTarget, { recursive: true });
    await symlink(realTarget, linkT3);

    const badRoot = spawnSync('bash', [installer, '--host', 't3code', '--scope', 'user'], {
      encoding: 'utf8',
      env: { ...process.env, HOME: fakeHome, T3CODE_HOME: linkT3 },
    });
    assert.notEqual(badRoot.status, 0);

    // Symlinked workflows subdir rejected
    const t3WithLinkWf = path.join(dir, 't3-link-wf');
    await mkdir(t3WithLinkWf, { recursive: true });
    await symlink(realTarget, path.join(t3WithLinkWf, 'workflows'));
    const badWf = spawnSync('bash', [installer, '--host', 't3code', '--scope', 'user'], {
      encoding: 'utf8',
      env: { ...process.env, HOME: fakeHome, T3CODE_HOME: t3WithLinkWf },
    });
    assert.notEqual(badWf.status, 0);

    // Foreign Antigravity plugin dir with wrong mode rejected BEFORE writing workflows (P2 #5)
    const t3WrongMode = path.join(dir, 't3-wrong-mode');
    const agyDir = path.join(t3WrongMode, 'userdata', 'providers', 'antigravity', AGY_PROFILE_HASH, 'config', 'plugins', 'kelin-stack');
    await mkdir(agyDir, { recursive: true });
    await writeFile(path.join(agyDir, '.kelin-install.json'), JSON.stringify({ mode: 'antigravity-plugin' }));
    const wrongMode = spawnSync('bash', [installer, '--host', 't3code', '--scope', 'user'], {
      encoding: 'utf8',
      env: { ...process.env, HOME: fakeHome, T3CODE_HOME: t3WrongMode },
    });
    assert.notEqual(wrongMode.status, 0);
    assert.equal(existsSync(path.join(t3WrongMode, 'workflows', 'kelin-orchestrate.ts')), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('install.sh aborts without replacing existing Antigravity/T3 plugin when a required copy fails (P1 #1)', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-copy-fail-'));
  const fakeRepo = path.join(dir, 'repo');
  const fakeHome = path.join(dir, 'home');
  const t3Home = path.join(dir, 't3-home');
  const preToolFile = path.join(fakeRepo, 'hooks', 'pre-tool-use.mjs');
  try {
    await mkdir(fakeRepo, { recursive: true });
    await mkdir(fakeHome, { recursive: true });
    for (const rel of ['install.sh', '.antigravity-plugin', 'hooks.json', 'hooks', 'rules', 'assets/logo.svg', 'assets/t3-workflows', 'docs/skills.md', 'docs/support-matrix.md', 'skills/kelin-mode']) {
      await cp(path.join(repo, rel), path.join(fakeRepo, rel), { recursive: true });
    }
    const env = { ...process.env, HOME: fakeHome, T3CODE_HOME: t3Home };
    const fakeInstaller = path.join(fakeRepo, 'install.sh');

    // Initial healthy install for both hosts
    assert.equal(spawnSync('bash', [fakeInstaller, '--host', 'antigravity', '--scope', 'user'], { encoding: 'utf8', env }).status, 0);
    assert.equal(spawnSync('bash', [fakeInstaller, '--host', 't3code', '--scope', 'user'], { encoding: 'utf8', env }).status, 0);

    const agyHook = path.join(fakeHome, '.gemini', 'config', 'plugins', 'kelin-stack', 'hooks', 'pre-tool-use.mjs');
    const t3Hook = path.join(t3Home, 'userdata', 'providers', 'antigravity', AGY_PROFILE_HASH, 'config', 'plugins', 'kelin-stack', 'hooks', 'pre-tool-use.mjs');
    const origAgyHook = readFileSync(agyHook, 'utf8');
    const origT3Hook = readFileSync(t3Hook, 'utf8');

    // Make source file unreadable -> both reinstalls must fail and preserve existing healthy installs
    await chmod(preToolFile, 0o000);
    const agyFail = spawnSync('bash', [fakeInstaller, '--host', 'antigravity', '--scope', 'user'], { encoding: 'utf8', env });
    const t3Fail = spawnSync('bash', [fakeInstaller, '--host', 't3code', '--scope', 'user'], { encoding: 'utf8', env });
    assert.notEqual(agyFail.status, 0, 'antigravity reinstall must fail when cp fails');
    assert.notEqual(t3Fail.status, 0, 't3code reinstall must fail when cp fails');
    assert.equal(readFileSync(agyHook, 'utf8'), origAgyHook);
    assert.equal(readFileSync(t3Hook, 'utf8'), origT3Hook);
  } finally {
    if (existsSync(preToolFile)) await chmod(preToolFile, 0o644);
    await rm(dir, { recursive: true, force: true });
  }
});
