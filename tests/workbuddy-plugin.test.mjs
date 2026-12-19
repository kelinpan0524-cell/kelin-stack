import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, readFileSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { classify, validateRegistry } from '../dev/verify-stack/scripts/core.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const installer = path.join(repo, 'install.sh');
const runNode = path.join(repo, 'hooks', 'run-node.sh');
const sessionHook = path.join(repo, 'hooks', 'session-start.mjs');
const preToolHook = path.join(repo, 'hooks', 'pre-tool-use.mjs');
const freezeScript = path.join(repo, 'skills', 'kelin-safety', 'scripts', 'freeze.mjs');
const releaseScript = path.join(repo, 'skills', 'kelin-release', 'scripts', 'release.mjs');

const spawnAsync = (cmd, args, opts) =>
  new Promise((resolve) => {
    const child = spawn(cmd, args, opts);
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d) => { stdout += d; });
    child.stderr?.on('data', (d) => { stderr += d; });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });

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
  assert.equal(wb.agents, undefined);
  assert.equal(market.name, 'kelin-stack-market');
  assert.equal(market.metadata?.version, wb.version);
  assert.ok(market.plugins.some((p) => p.name === 'kelin-stack' && p.version === wb.version));

  const hooks = JSON.parse(readFileSync(path.join(repo, 'hooks', 'workbuddy-hooks.json'), 'utf8'));
  const ssCmd = hooks.hooks?.SessionStart?.[0]?.hooks?.[0]?.command || '';
  const ptuMatcher = hooks.hooks?.PreToolUse?.[0]?.matcher || '';
  const ptuCmd = hooks.hooks?.PreToolUse?.[0]?.hooks?.[0]?.command || '';
  assert.equal(hooks.hooks?.SessionStart?.[0]?.hooks?.[0]?.type, 'command');
  assert.equal(hooks.hooks?.PreToolUse?.[0]?.hooks?.[0]?.type, 'command');
  assert.match(ptuMatcher, /\bNotebookEdit\b/);
  assert.match(ssCmd, /\$\{CODEBUDDY_PLUGIN_ROOT\}\/hooks\/run-node\.sh/);
  assert.match(ssCmd, /session-start\.mjs/);
  assert.match(ptuCmd, /\$\{CODEBUDDY_PLUGIN_ROOT\}\/hooks\/run-node\.sh/);
  assert.match(ptuCmd, /pre-tool-use\.mjs/);
  assert.ok((statSync(runNode).mode & 0o111) !== 0, 'hooks/run-node.sh must be executable');

  const registry = validateRegistry(JSON.parse(readFileSync(path.join(repo, 'dev', 'verify-stack', 'features', 'registry.json'), 'utf8')));
  const mappedManifest = classify({ paths: ['.codebuddy-plugin/plugin.json'], registry });
  assert.deepEqual(mappedManifest.features, ['zcode:catalog', 'zcode:manifest']);
  const mappedMarket = classify({ paths: ['.codebuddy-plugin/marketplace.json'], registry });
  assert.deepEqual(mappedMarket.features, ['zcode:tools']);
  const mappedInstaller = classify({ paths: ['skills/kelin-mode/scripts/install-workbuddy.mjs'], registry });
  assert.deepEqual(mappedInstaller.features, ['zcode:skill-invocation:kelin-mode', 'zcode:tools']);
  const mappedHooks = classify({ paths: ['hooks/workbuddy-hooks.json', 'hooks/run-node.sh'], registry });
  assert.deepEqual(mappedHooks.features, ['zcode:hooks']);
});

test('WorkBuddy SessionStart and PreToolUse hooks work via run-node.sh including NotebookEdit freeze', async () => {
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

    const unreviewed = spawnSync(runNode, [preToolHook, '--host', 'workbuddy'], {
      encoding: 'utf8', env: wbWsEnv,
      input: JSON.stringify({ tool_name: 'NotebookEdit', tool_input: { notebook_path: path.join(dir, 'src', 'inside.ipynb') }, cwd: dir }),
    });
    assert.equal(JSON.parse(unreviewed.stdout).hookSpecificOutput?.permissionDecision, 'deny');
    await writeFile(path.join(dir, '.kelin', 'plan.md'), 'test plan');
    await writeFile(path.join(dir, '.kelin', 'plan-gate.json'), JSON.stringify({
      planHash: createHash('sha256').update('test plan').digest('hex'), decisions: [],
      lenses: ['product','engineering'].map(name => ({ name, reviewer: 'codex', summary: 'checked', verdict: 'approved', findings: [] })),
    }));

    const blockedNb = spawnSync(runNode, [preToolHook, '--host', 'workbuddy'], {
      encoding: 'utf8',
      input: JSON.stringify({
        hook_event_name: 'PreToolUse',
        tool_name: 'NotebookEdit',
        tool_input: { notebook_path: path.join(dir, 'docs', 'outside.ipynb') },
        cwd: dir,
      }),
      env: wbWsEnv,
    });
    assert.equal(blockedNb.status, 0, blockedNb.stderr);
    assert.equal(JSON.parse(blockedNb.stdout).hookSpecificOutput?.permissionDecision, 'deny');

    const allowedNb = spawnSync(runNode, [preToolHook, '--host', 'workbuddy'], {
      encoding: 'utf8',
      input: JSON.stringify({
        hook_event_name: 'PreToolUse',
        tool_name: 'NotebookEdit',
        tool_input: { notebook_path: path.join(dir, 'src', 'inside.ipynb') },
        cwd: dir,
      }),
      env: wbWsEnv,
    });
    assert.equal(allowedNb.status, 0, allowedNb.stderr);
    assert.equal(allowedNb.stdout, '');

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

test('install.sh WorkBuddy native plugin installs cleanly without touching host configs, handles flock/swap-fail/symlinks', async () => {
  const fakeHome = await mkdtemp(path.join(tmpdir(), 'kelin-wb-home-'));
  try {
    const env = { ...process.env, HOME: fakeHome };
    const wbRoot = path.join(fakeHome, '.workbuddy');
    const pluginsDir = path.join(wbRoot, 'plugins');
    const marketDir = path.join(pluginsDir, 'marketplaces', 'kelin-stack-market');
    const pluginDir = path.join(marketDir, 'plugins', 'kelin-stack');
    const knownFile = path.join(pluginsDir, 'known_marketplaces.json');
    const settingsFile = path.join(wbRoot, 'settings.json');
    const lockFile = path.join(pluginsDir, '.kelin-stack-wb.lock');

    const origKnown = JSON.stringify({ 'workbuddy-builtin': { type: 'directory' } }, null, 2) + '\n';
    const origSettings = JSON.stringify({ claw: { keepMe: true }, enabledPlugins: { 'weixinpay@workbuddy-builtin': true } }, null, 2) + '\n';
    await mkdir(pluginsDir, { recursive: true });
    await writeFile(knownFile, origKnown);
    await writeFile(settingsFile, origSettings);
    chmodSync(settingsFile, 0o600);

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
    assert.equal(existsSync(path.join(pluginDir, 'rules', 'kelin-stack.mdc')), false);
    assert.equal(existsSync(path.join(pluginDir, 'skills', 'kelin-mode', 'SKILL.md')), true);
    assert.equal(existsSync(path.join(pluginDir, 'skills', 'kelin-mode', 'roles', 'worker.md')), true);
    assert.equal(existsSync(path.join(pluginDir, 'skills', 'kelin-delegate', 'tests')), false);
    assert.equal(existsSync(path.join(pluginDir, 'dev')), false);
    assert.equal(existsSync(path.join(pluginDir, 'agents', 'kelin-worker.md')), true);
    assert.equal(existsSync(path.join(pluginDir, 'agents', 'kelin-reviewer.md')), true);
    assert.equal(existsSync(path.join(pluginDir, 'agents', 'kelin-verifier.md')), true);
    assert.equal(existsSync(path.join(pluginDir, '.git')), false);
    assert.equal(existsSync(path.join(pluginDir, 'hooks.json')), false);

    // Host private configs and permissions must remain 100% untouched
    assert.equal(readFileSync(knownFile, 'utf8'), origKnown);
    assert.equal(readFileSync(settingsFile, 'utf8'), origSettings);
    assert.equal(statSync(settingsFile).mode & 0o777, 0o600);

    // Staged plugin.json must omit custom hooks override and declare generated ./agents
    const stagedMeta = JSON.parse(readFileSync(path.join(pluginDir, '.codebuddy-plugin', 'plugin.json'), 'utf8'));
    assert.equal(stagedMeta.hooks, undefined);
    assert.equal(stagedMeta.agents, './agents');

    // Staged agent frontmatter must satisfy kebab-case name + inherit model + color + rewritten relative links
    const reviewerMd = readFileSync(path.join(pluginDir, 'agents', 'kelin-reviewer.md'), 'utf8');
    assert.match(reviewerMd, /^name: kelin-reviewer$/m);
    assert.match(reviewerMd, /^model: inherit$/m);
    assert.match(reviewerMd, /^color: cyan$/m);
    assert.match(reviewerMd, /\.\.\/skills\/kelin-review\/references\/noise-triage\.md/);
    assert.doesNotMatch(reviewerMd, /\.\.\/\.\.\/kelin-review\//);
    const workerMd = readFileSync(path.join(pluginDir, 'agents', 'kelin-worker.md'), 'utf8');
    assert.match(workerMd, /^name: kelin-worker$/m);
    assert.match(workerMd, /^model: inherit$/m);
    assert.match(workerMd, /^color: blue$/m);
    const verifierMd = readFileSync(path.join(pluginDir, 'agents', 'kelin-verifier.md'), 'utf8');
    assert.match(verifierMd, /^name: kelin-verifier$/m);
    assert.match(verifierMd, /^model: inherit$/m);
    assert.match(verifierMd, /^color: green$/m);

    // Concurrent installs and install+uninstall serialized via flock must leave a consistent state
    const [c1, c2] = await Promise.all([
      spawnAsync('bash', [installer, '--host', 'workbuddy', '--scope', 'user'], { env }),
      spawnAsync('bash', [installer, '--host', 'workbuddy', '--scope', 'user'], { env }),
    ]);
    assert.equal(c1.status, 0, c1.stderr);
    assert.equal(c2.status, 0, c2.stderr);
    assert.equal(existsSync(path.join(pluginDir, '.codebuddy-plugin', 'plugin.json')), true);

    const [cu1, cu2] = await Promise.all([
      spawnAsync('bash', [installer, '--host', 'workbuddy', '--scope', 'user'], { env }),
      spawnAsync('bash', [installer, '--host', 'workbuddy', '--scope', 'user', '--uninstall'], { env }),
    ]);
    assert.equal(cu1.status, 0, cu1.stderr);
    assert.equal(cu2.status, 0, cu2.stderr);
    if (existsSync(marketDir)) {
      assert.equal(existsSync(path.join(pluginDir, '.codebuddy-plugin', 'plugin.json')), true);
    } else {
      const reinstAfterRace = spawnSync('bash', [installer, '--host', 'workbuddy', '--scope', 'user'], { encoding: 'utf8', env });
      assert.equal(reinstAfterRace.status, 0, reinstAfterRace.stderr);
    }

    // Simulated uninstall cleanup failure after atomic rename leaves marketDir cleanly removed and next install succeeds + sweeps trash
    const cleanupFail = spawnSync('bash', [installer, '--host', 'workbuddy', '--scope', 'user', '--uninstall'], {
      encoding: 'utf8',
      env: { ...env, KELIN_INSTALL_SIMULATE_UNINSTALL_CLEANUP_FAIL: '1' },
    });
    assert.notEqual(cleanupFail.status, 0);
    assert.equal(existsSync(marketDir), false);
    const recoverAfterCleanupFail = spawnSync('bash', [installer, '--host', 'workbuddy', '--scope', 'user'], { encoding: 'utf8', env });
    assert.equal(recoverAfterCleanupFail.status, 0, recoverAfterCleanupFail.stderr);
    assert.equal(existsSync(path.join(pluginDir, '.codebuddy-plugin', 'plugin.json')), true);

    // Simulated swap failure leaves existing plugin intact
    const sentinel = path.join(pluginDir, '.old-version-sentinel');
    await writeFile(sentinel, 'prev-v1\n');
    const swapFail = spawnSync('bash', [installer, '--host', 'workbuddy', '--scope', 'user'], {
      encoding: 'utf8',
      env: { ...env, KELIN_INSTALL_SIMULATE_SWAP_FAIL: '1' },
    });
    assert.notEqual(swapFail.status, 0);
    assert.equal(readFileSync(sentinel, 'utf8'), 'prev-v1\n');

    // Symlink lock file must be refused without truncating target on install or uninstall
    const lockTarget = path.join(fakeHome, 'lock-precious.txt');
    await writeFile(lockTarget, 'keep-lock-target\n');
    await rm(lockFile, { force: true });
    await symlink(lockTarget, lockFile);
    assert.notEqual(spawnSync('bash', [installer, '--host', 'workbuddy', '--scope', 'user'], { encoding: 'utf8', env }).status, 0);
    assert.equal(readFileSync(lockTarget, 'utf8'), 'keep-lock-target\n');
    assert.notEqual(spawnSync('bash', [installer, '--host', 'workbuddy', '--scope', 'user', '--uninstall'], { encoding: 'utf8', env }).status, 0);
    assert.equal(readFileSync(lockTarget, 'utf8'), 'keep-lock-target\n');
    await rm(lockFile, { force: true });

    // Symlink ~/.workbuddy/skills must fail native uninstall BEFORE touching installed marketDir
    const sharedSkills = path.join(fakeHome, 'shared-skills-pool');
    await mkdir(path.join(sharedSkills, 'kelin-plan'), { recursive: true });
    await writeFile(path.join(sharedSkills, 'kelin-plan', 'SKILL.md'), 'shared\n');
    await writeFile(path.join(sharedSkills, '.kelin-install.json'), JSON.stringify({ entries: ['kelin-plan'] }));
    await symlink(sharedSkills, path.join(wbRoot, 'skills'));
    assert.notEqual(spawnSync('bash', [installer, '--host', 'workbuddy', '--scope', 'user', '--uninstall'], { encoding: 'utf8', env }).status, 0);
    assert.equal(existsSync(path.join(pluginDir, '.codebuddy-plugin', 'plugin.json')), true, 'marketDir must not be deleted if skills guard fails');
    assert.equal(readFileSync(path.join(sharedSkills, 'kelin-plan', 'SKILL.md'), 'utf8'), 'shared\n');
    assert.notEqual(spawnSync('bash', [installer, '--host', 'workbuddy', '--scope', 'user', '--subset', 'kelin-plan'], { encoding: 'utf8', env }).status, 0);
    await rm(path.join(wbRoot, 'skills'), { force: true });

    // Real uninstall removes only marketDir while leaving host configs 100% untouched
    const uninst = spawnSync('bash', [installer, '--host', 'workbuddy', '--scope', 'user', '--uninstall'], { encoding: 'utf8', env });
    assert.equal(uninst.status, 0, uninst.stdout + uninst.stderr);
    assert.equal(existsSync(marketDir), false);
    assert.equal(readFileSync(knownFile, 'utf8'), origKnown);
    assert.equal(readFileSync(settingsFile, 'utf8'), origSettings);
    assert.equal(statSync(settingsFile).mode & 0o777, 0o600);

    // Refuse symlink .kelin-install.json manifest on subset install without overwriting target
    const wbSkillsDir = path.join(wbRoot, 'skills');
    const decoyManifest = path.join(fakeHome, 'decoy-manifest.json');
    await mkdir(wbSkillsDir, { recursive: true });
    await writeFile(decoyManifest, '{"keep":true}\n');
    await symlink(decoyManifest, path.join(wbSkillsDir, '.kelin-install.json'));
    assert.notEqual(spawnSync('bash', [installer, '--host', 'workbuddy', '--scope', 'user', '--subset', 'kelin-plan'], { encoding: 'utf8', env }).status, 0);
    assert.equal(readFileSync(decoyManifest, 'utf8'), '{"keep":true}\n');
    await rm(path.join(wbSkillsDir, '.kelin-install.json'), { force: true });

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

test('verify-stack smoke passes for workbuddy, mode.mjs accepts --host workbuddy, and release.mjs tracks marketplace.json', async () => {
  const verifyStack = path.join(repo, 'dev', 'verify-stack', 'scripts', 'verify-stack.mjs');
  const res = spawnSync(process.execPath, [verifyStack, 'smoke', '--host', 'workbuddy'], { encoding: 'utf8' });
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  assert.match(res.stdout, /PASS smoke:workbuddy/);

  const relDry = spawnSync(process.execPath, [releaseScript, '--bump', 'patch', '--root', repo], { encoding: 'utf8' });
  assert.equal(relDry.status, 0, relDry.stderr);
  const relPlan = JSON.parse(relDry.stdout);
  assert.ok(relPlan.manifests.includes('.codebuddy-plugin/plugin.json'));
  assert.ok(relPlan.manifests.includes('.codebuddy-plugin/marketplace.json'));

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
