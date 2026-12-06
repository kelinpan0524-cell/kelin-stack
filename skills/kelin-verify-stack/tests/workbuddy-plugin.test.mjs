import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { classify, validateRegistry } from '../scripts/core.mjs';

const repo = path.resolve(import.meta.dirname, '..', '..', '..');
const installer = path.join(repo, 'install.sh');
const runNode = path.join(repo, 'hooks', 'run-node.sh');
const sessionHook = path.join(repo, 'hooks', 'session-start.mjs');
const preToolHook = path.join(repo, 'hooks', 'pre-tool-use.mjs');
const freezeScript = path.join(repo, 'skills', 'kelin-safety', 'scripts', 'freeze.mjs');

test('WorkBuddy native manifest, marketplace, hooks, run-node.sh, and classify mapping are consistent', () => {
  const wb = JSON.parse(readFileSync(path.join(repo, '.codebuddy-plugin', 'plugin.json'), 'utf8'));
  const market = JSON.parse(readFileSync(path.join(repo, '.codebuddy-plugin', 'marketplace.json'), 'utf8'));
  const agy = JSON.parse(readFileSync(path.join(repo, '.antigravity-plugin', 'plugin.json'), 'utf8'));
  const zcode = JSON.parse(readFileSync(path.join(repo, '.zcode-plugin', 'plugin.json'), 'utf8'));
  const claude = JSON.parse(readFileSync(path.join(repo, '.claude-plugin', 'plugin.json'), 'utf8'));

  assert.equal(wb.name, 'kelin-stack');
  assert.equal(wb.version, agy.version);
  assert.equal(wb.version, zcode.version);
  assert.equal(wb.version, claude.version);
  assert.equal(wb.hooks, './hooks/workbuddy-hooks.json');
  assert.equal(market.name, 'kelin-stack-market');
  assert.ok(market.plugins.some((p) => p.name === 'kelin-stack' && p.version === wb.version));

  const hooks = JSON.parse(readFileSync(path.join(repo, 'hooks', 'workbuddy-hooks.json'), 'utf8'));
  const ssCmd = hooks.hooks?.SessionStart?.[0]?.hooks?.[0]?.command || '';
  const ptuCmd = hooks.hooks?.PreToolUse?.[0]?.hooks?.[0]?.command || '';
  assert.equal(hooks.hooks?.SessionStart?.[0]?.hooks?.[0]?.type, 'command');
  assert.equal(hooks.hooks?.PreToolUse?.[0]?.hooks?.[0]?.type, 'command');
  assert.match(ssCmd, /\$\{CODEBUDDY_PLUGIN_ROOT\}\/hooks\/run-node\.sh/);
  assert.match(ssCmd, /session-start\.mjs/);
  assert.match(ptuCmd, /\$\{CODEBUDDY_PLUGIN_ROOT\}\/hooks\/run-node\.sh/);
  assert.match(ptuCmd, /pre-tool-use\.mjs/);
  assert.ok((statSync(runNode).mode & 0o111) !== 0, 'hooks/run-node.sh must be executable');

  const registry = validateRegistry(JSON.parse(readFileSync(path.join(repo, 'skills', 'kelin-verify-stack', 'features', 'registry.json'), 'utf8')));
  const mappedManifest = classify({ paths: ['.codebuddy-plugin/plugin.json'], registry });
  assert.deepEqual(mappedManifest.features, ['zcode:catalog', 'zcode:manifest']);
  const mappedMarket = classify({ paths: ['.codebuddy-plugin/marketplace.json'], registry });
  assert.deepEqual(mappedMarket.features, ['zcode:tools']);
  const mappedInstaller = classify({ paths: ['skills/kelin-mode/scripts/install-workbuddy.mjs'], registry });
  assert.deepEqual(mappedInstaller.features, ['zcode:skill-invocation:kelin-mode', 'zcode:tools']);
  const mappedHooks = classify({ paths: ['hooks/workbuddy-hooks.json', 'hooks/run-node.sh'], registry });
  assert.deepEqual(mappedHooks.features, ['zcode:hooks']);
});

test('WorkBuddy SessionStart and PreToolUse hooks work via run-node.sh with CODEBUDDY env vars and edit freeze', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-wb-hook-'));
  try {
    await mkdir(path.join(dir, '.kelin'), { recursive: true });
    await mkdir(path.join(dir, '.workbuddy', 'skills', 'verify-wb'), { recursive: true });
    await mkdir(path.join(dir, 'src'), { recursive: true });
    await mkdir(path.join(dir, 'docs'), { recursive: true });
    await writeFile(path.join(dir, '.kelin', 'state.json'), JSON.stringify({ mode: 'feature', phase: 'verify' }));
    await writeFile(path.join(dir, '.workbuddy', 'skills', 'verify-wb', 'SKILL.md'), '---\nname: verify-wb\ndescription: wb verify\n---\n');

    const wbEnv = {
      ...process.env,
      CODEBUDDY_PLUGIN_ROOT: repo,
      CODEBUDDY_PROJECT_DIR: dir,
      PLUGIN_ROOT: '/should-be-ignored-for-workbuddy',
      KELIN_SAFETY: 'strict',
    };
    delete wbEnv.ZCODE_PLUGIN_ROOT;
    delete wbEnv.ZCODE_PROJECT_DIR;

    const ss = spawnSync(runNode, [sessionHook, '--host', 'workbuddy'], {
      encoding: 'utf8',
      input: JSON.stringify({ hook_event_name: 'SessionStart', cwd: dir }),
      env: wbEnv,
    });
    assert.equal(ss.status, 0, ss.stderr);
    const ssOut = JSON.parse(ss.stdout);
    assert.equal(ssOut.hookSpecificOutput?.hookEventName, 'SessionStart');
    assert.match(ssOut.hookSpecificOutput?.additionalContext || '', /mode=feature phase=verify/);
    assert.match(ssOut.hookSpecificOutput?.additionalContext || '', /verify-wb/);

    const deny = spawnSync(runNode, [preToolHook, '--host', 'workbuddy'], {
      encoding: 'utf8',
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm -rf /' }, cwd: dir }),
      env: wbEnv,
    });
    assert.equal(deny.status, 0, deny.stderr);
    assert.equal(JSON.parse(deny.stdout).hookSpecificOutput?.permissionDecision, 'deny');

    const allow = spawnSync(runNode, [preToolHook, '--host', 'workbuddy'], {
      encoding: 'utf8',
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: dir }),
      env: wbEnv,
    });
    assert.equal(allow.status, 0, allow.stderr);
    assert.equal(allow.stdout, '');

    const setFreeze = spawnSync(process.execPath, [freezeScript, 'set', 'src', '--root', dir], { encoding: 'utf8' });
    assert.equal(setFreeze.status, 0, setFreeze.stderr);

    const wbWsEnv = { ...wbEnv, CODEBUDDY_WORKSPACE_ROOT: dir };
    delete wbWsEnv.CODEBUDDY_PROJECT_DIR;
    const blockedWrite = spawnSync(runNode, [preToolHook, '--host', 'workbuddy'], {
      encoding: 'utf8',
      input: JSON.stringify({
        hook_event_name: 'PreToolUse',
        tool_name: 'create_file',
        tool_input: { filePath: path.join(dir, 'docs', 'out.md') },
        cwd: dir,
      }),
      env: wbWsEnv,
    });
    assert.equal(blockedWrite.status, 0, blockedWrite.stderr);
    assert.equal(JSON.parse(blockedWrite.stdout).hookSpecificOutput?.permissionDecision, 'deny');

    const allowedWrite = spawnSync(runNode, [preToolHook, '--host', 'workbuddy'], {
      encoding: 'utf8',
      input: JSON.stringify({
        hook_event_name: 'PreToolUse',
        tool_name: 'replace_string_in_file',
        tool_input: { file_path: path.join(dir, 'src', 'ok.ts') },
        cwd: dir,
      }),
      env: wbWsEnv,
    });
    assert.equal(allowedWrite.status, 0, allowedWrite.stderr);
    assert.equal(allowedWrite.stdout, '');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('install.sh installs clean WorkBuddy native plugin, preserves existing config, guards unsafe targets, and uninstalls cleanly', async () => {
  const fakeHome = await mkdtemp(path.join(tmpdir(), 'kelin-wb-home-'));
  try {
    const env = { ...process.env, HOME: fakeHome };
    const wbRoot = path.join(fakeHome, '.workbuddy');
    const pluginsDir = path.join(wbRoot, 'plugins');
    const marketDir = path.join(pluginsDir, 'marketplaces', 'kelin-stack-market');
    const pluginDir = path.join(marketDir, 'plugins', 'kelin-stack');
    const knownFile = path.join(pluginsDir, 'known_marketplaces.json');
    const settingsFile = path.join(wbRoot, 'settings.json');

    await mkdir(pluginsDir, { recursive: true });
    await writeFile(
      knownFile,
      JSON.stringify({
        'workbuddy-builtin': { type: 'directory', source: { source: 'directory', path: '/builtin' }, installLocation: '/builtin' },
      }, null, 2),
    );
    await writeFile(
      settingsFile,
      JSON.stringify({
        claw: { keepMe: true },
        enabledPlugins: { 'weixinpay@workbuddy-builtin': true },
      }, null, 2),
    );

    const dry = spawnSync('bash', [installer, '--host', 'workbuddy', '--scope', 'user', '--dry-run'], { encoding: 'utf8', env });
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(existsSync(marketDir), false);

    const sym = spawnSync('bash', [installer, '--host', 'workbuddy', '--scope', 'user', '--symlink'], { encoding: 'utf8', env });
    assert.equal(sym.status, 2);

    const inst = spawnSync('bash', [installer, '--host', 'workbuddy', '--scope', 'user'], { encoding: 'utf8', env });
    assert.equal(inst.status, 0, inst.stdout + inst.stderr);

    assert.equal(existsSync(path.join(marketDir, '.codebuddy-plugin', 'marketplace.json')), true);
    assert.equal(existsSync(path.join(pluginDir, '.codebuddy-plugin', 'plugin.json')), true);
    assert.equal(existsSync(path.join(pluginDir, 'hooks', 'hooks.json')), true);
    assert.equal(existsSync(path.join(pluginDir, 'hooks', 'run-node.sh')), true);
    assert.equal(existsSync(path.join(pluginDir, 'hooks', 'session-start.mjs')), true);
    assert.equal(existsSync(path.join(pluginDir, 'hooks', 'pre-tool-use.mjs')), true);
    assert.equal(existsSync(path.join(pluginDir, 'rules', 'kelin-stack.mdc')), true);
    assert.equal(existsSync(path.join(pluginDir, 'skills', 'kelin-mode', 'SKILL.md')), true);
    assert.equal(existsSync(path.join(pluginDir, 'agents', 'kelin-reviewer.md')), true);
    assert.equal(existsSync(path.join(pluginDir, '.git')), false);
    assert.equal(existsSync(path.join(pluginDir, 'hooks.json')), false);

    // Staged plugin.json must omit custom hooks override so default hooks/hooks.json loads once without duplication
    const stagedMeta = JSON.parse(readFileSync(path.join(pluginDir, '.codebuddy-plugin', 'plugin.json'), 'utf8'));
    assert.equal(stagedMeta.hooks, undefined);

    // Staged agent frontmatter must satisfy kebab-case name + inherit model + color
    const reviewerMd = readFileSync(path.join(pluginDir, 'agents', 'kelin-reviewer.md'), 'utf8');
    assert.match(reviewerMd, /^name: kelin-reviewer$/m);
    assert.match(reviewerMd, /^model: inherit$/m);
    assert.match(reviewerMd, /^color: cyan$/m);

    // Existing marketplaces and settings keys must be preserved
    const knownAfter = JSON.parse(readFileSync(knownFile, 'utf8'));
    assert.ok(knownAfter['workbuddy-builtin']);
    assert.equal(knownAfter['kelin-stack-market']?.installLocation, marketDir);
    const settingsAfter = JSON.parse(readFileSync(settingsFile, 'utf8'));
    assert.equal(settingsAfter.claw?.keepMe, true);
    assert.equal(settingsAfter.enabledPlugins?.['weixinpay@workbuddy-builtin'], true);
    assert.equal(settingsAfter.enabledPlugins?.['kelin-stack@kelin-stack-market'], true);

    // Reinstall + simulated swap failure leaves existing installation intact
    const reinstall = spawnSync('bash', [installer, '--host', 'workbuddy', '--scope', 'user'], { encoding: 'utf8', env });
    assert.equal(reinstall.status, 0, reinstall.stdout + reinstall.stderr);
    const swapFail = spawnSync('bash', [installer, '--host', 'workbuddy', '--scope', 'user'], {
      encoding: 'utf8',
      env: { ...env, KELIN_INSTALL_SIMULATE_SWAP_FAIL: '1' },
    });
    assert.notEqual(swapFail.status, 0);
    assert.equal(existsSync(path.join(pluginDir, '.codebuddy-plugin', 'plugin.json')), true);

    // Uninstall removes only our marketplace and pluginId while preserving user data
    const uninst = spawnSync('bash', [installer, '--host', 'workbuddy', '--scope', 'user', '--uninstall'], { encoding: 'utf8', env });
    assert.equal(uninst.status, 0, uninst.stdout + uninst.stderr);
    assert.equal(existsSync(marketDir), false);
    const knownUninst = JSON.parse(readFileSync(knownFile, 'utf8'));
    assert.ok(knownUninst['workbuddy-builtin']);
    assert.equal(knownUninst['kelin-stack-market'], undefined);
    const settingsUninst = JSON.parse(readFileSync(settingsFile, 'utf8'));
    assert.equal(settingsUninst.claw?.keepMe, true);
    assert.equal(settingsUninst.enabledPlugins?.['weixinpay@workbuddy-builtin'], true);
    assert.equal(settingsUninst.enabledPlugins?.['kelin-stack@kelin-stack-market'], undefined);

    // Refuse symlink settings.json without modifying target
    const secretFile = path.join(fakeHome, 'precious.json');
    await writeFile(secretFile, '{"keep":true}\n');
    await rm(settingsFile, { force: true });
    await symlink(secretFile, settingsFile);
    assert.notEqual(spawnSync('bash', [installer, '--host', 'workbuddy', '--scope', 'user'], { encoding: 'utf8', env }).status, 0);
    assert.equal(readFileSync(secretFile, 'utf8'), '{"keep":true}\n');
    await rm(settingsFile, { force: true });
    await writeFile(settingsFile, '{"enabledPlugins":{}}\n');

    // Refuse foreign marketplace dir without valid manifest
    await mkdir(marketDir, { recursive: true });
    await writeFile(path.join(marketDir, 'foreign.txt'), 'do not touch\n');
    assert.notEqual(spawnSync('bash', [installer, '--host', 'workbuddy', '--scope', 'user'], { encoding: 'utf8', env }).status, 0);
    assert.equal(existsSync(path.join(marketDir, 'foreign.txt')), true);
    await rm(marketDir, { recursive: true, force: true });

    // Project scope + subset user scope
    const projDir = path.join(fakeHome, 'demo-proj');
    await mkdir(projDir, { recursive: true });
    const projInst = spawnSync('bash', [installer, '--host', 'workbuddy', '--scope', 'project', '--path', projDir, '--subset', 'kelin-plan'], { encoding: 'utf8', env });
    assert.equal(projInst.status, 0, projInst.stdout + projInst.stderr);
    assert.equal(existsSync(path.join(projDir, '.workbuddy', 'skills', 'kelin-plan', 'SKILL.md')), true);

    const subInst = spawnSync('bash', [installer, '--host', 'workbuddy', '--scope', 'user', '--subset', 'kelin-plan', '--symlink'], { encoding: 'utf8', env });
    assert.equal(subInst.status, 0, subInst.stdout + subInst.stderr);
    assert.equal(lstatSync(path.join(wbRoot, 'skills', 'kelin-plan')).isSymbolicLink(), true);
    const subUninst = spawnSync('bash', [installer, '--host', 'workbuddy', '--scope', 'user', '--uninstall'], { encoding: 'utf8', env });
    assert.equal(subUninst.status, 0, subUninst.stdout + subUninst.stderr);
    assert.equal(existsSync(path.join(wbRoot, 'skills', 'kelin-plan')), false);
  } finally {
    await rm(fakeHome, { recursive: true, force: true });
  }
});

test('verify-stack smoke passes for workbuddy and mode.mjs accepts --host workbuddy', async () => {
  const verifyStack = path.join(repo, 'skills', 'kelin-verify-stack', 'scripts', 'verify-stack.mjs');
  const res = spawnSync(process.execPath, [verifyStack, 'smoke', '--host', 'workbuddy'], { encoding: 'utf8' });
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  assert.match(res.stdout, /PASS smoke:workbuddy/);

  const proj = await mkdtemp(path.join(tmpdir(), 'kelin-wb-mode-'));
  try {
    const modeScript = path.join(repo, 'skills', 'kelin-mode', 'scripts', 'mode.mjs');
    const setupPrev = spawnSync(process.execPath, [modeScript, 'setup', '--root', proj, '--host', 'workbuddy', '--with-verify-app'], { encoding: 'utf8' });
    assert.equal(setupPrev.status, 0, setupPrev.stdout + setupPrev.stderr);
    const data = JSON.parse(setupPrev.stdout);
    assert.equal(data.host, 'workbuddy');
    const vaAction = data.actions.find((a) => a.step === 'verify-app');
    assert.equal(vaAction?.outDir, '.workbuddy/skills');
  } finally {
    await rm(proj, { recursive: true, force: true });
  }
});
