import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';

const root = resolve(import.meta.dirname, '..');
const script = 'dev/verify-stack/scripts/installations.mjs';
const agy = '.gemini/config/plugins/kelin-stack';
const hermes = '.hermes/plugins/kelin-stack';
const marker = 'skills/kelin-mode/SKILL.md';

function put(file, value, mode = 0o644) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value), { mode });
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'kelin-device-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, 'home');
  const cwd = join(home, 'Projects/kelin-stack');
  mkdirSync(cwd, { recursive: true });
  const env = {
    HOME: home, HERMES_HOME: join(home, 'business'), PATH: join(dir, 'bin') + ':' + process.env.PATH,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
  };
  const exec = (file, ...args) => execFileSync(file, args, { cwd, env, encoding: 'utf8' }).trim();
  const git = (...args) => exec('git', ...args);
  const run = (...args) => {
    const p = spawnSync(process.execPath, [script, ...args], { cwd, env, encoding: 'utf8' });
    assert.ok(p.stdout, p.stderr);
    const result = JSON.parse(p.stdout);
    assert.equal(p.status === 0, result.ok, p.stdout);
    return result;
  };
  for (const r of [script, '.antigravity-plugin', '.zcode-plugin', '.hermes-plugin', '.codebuddy-plugin',
    '.claude-plugin', 'install.sh', 'hooks', 'hooks.json', 'rules', 'assets/logo.svg',
    'skills/kelin-mode', 'skills/kelin-delegate', 'skills/kelin-plan']) {
    cpSync(join(root, r), join(cwd, r), { recursive: true });
  }
  put(join(cwd, 'skills/kelin-delegate/agents/openai.yaml'), 'policy:\n  allow_implicit_invocation: false\n');
  put(join(cwd, 'skills/kelin-delegate/tests/fixture.test.mjs'), 'export {};\n');
  const version = JSON.parse(readFileSync(join(cwd, '.zcode-plugin/plugin.json'))).version;
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.email=fixture@example.org', '-c', 'user.name=fixture', 'commit', '-qm', '[Codex] fixture');
  const sha = git('rev-parse', 'HEAD');
  const install = host => execFileSync('bash', ['install.sh', '--host', host, '--scope', 'user'], {
    cwd, env: { ...env, HERMES_HOME: join(home, '.hermes') },
  });
  return { dir, home, cwd, sha, version, run, install, env };
}

test('read-only inventory locates registered copies and skill links, ignoring stale caches', t => {
  const { cwd, home, run, install, version } = fixture(t);
  for (const host of ['antigravity', 'hermes', 'workbuddy']) install(host);
  const codex = join(home, '.codex/plugins/kelin-stack');
  const zcache = join(home, '.zcode/cli/plugins/cache/testing/kelin-stack');
  const ccache = join(home, '.codex/plugins/cache/testing/kelin-stack');
  put(join(home, '.agents/plugins/marketplace.json'), { name: 'testing', plugins: [{ name: 'kelin-stack' }] });
  cpSync(join(cwd, 'skills'), join(codex, 'skills'), { recursive: true });
  put(join(codex, '.codex-plugin/plugin.json'), { name: 'kelin-stack', version });
  cpSync(codex, join(ccache, version), { recursive: true });
  cpSync(cwd, join(zcache, version), { recursive: true });
  for (const old of [ccache, zcache]) put(join(old, '9.9.9', marker), 'inactive');
  put(join(home, '.zcode/cli/plugins/installed_plugins.json'), {
    plugins: [{ name: 'kelin-stack', marketplace: 'testing', version, installPath: join(zcache, version) }],
  });
  for (const host of ['.agents', '.workbuddy', '.gemini/config', '.hermes']) {
    mkdirSync(join(home, host, 'skills'), { recursive: true });
    symlinkSync(join(cwd, 'skills/kelin-mode'), join(home, host, 'skills/kelin-mode'));
  }
  assert.equal(existsSync(join(home, agy, 'agents')), false);
  assert.equal(existsSync(join(home, agy, 'skills/kelin-mode/roles/worker.md')), true);
  assert.equal(existsSync(join(home, agy, 'skills/kelin-delegate/agents/openai.yaml')), true);
  assert.equal(existsSync(join(home, agy, 'skills/kelin-delegate/tests')), false);
  const wbPlugin = join(home, '.workbuddy/plugins/marketplaces/kelin-stack-market/plugins/kelin-stack');
  assert.equal(existsSync(join(wbPlugin, 'agents/kelin-worker.md')), true);
  assert.equal(existsSync(join(wbPlugin, 'agents/kelin-reviewer.md')), true);
  assert.equal(existsSync(join(wbPlugin, 'skills/kelin-delegate/agents/openai.yaml')), true);
  assert.equal(existsSync(join(wbPlugin, 'skills/kelin-delegate/tests')), false);
  const first = run();
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.installations.length, 10);
  assert.ok(first.installations.every(row => row.version === version));
  put(join(home, agy, 'skills/kelin-delegate/agents/openai.yaml'), 'drifted\n');
  const yamlDrift = run('--host', 'antigravity');
  assert.equal(yamlDrift.ok, false);
  assert.ok(yamlDrift.installations.some(row => row.kind === 'native' && row.different.includes('skills/kelin-delegate/agents/openai.yaml')));
  put(join(home, agy, 'skills/kelin-delegate/agents/openai.yaml'), readFileSync(join(cwd, 'skills/kelin-delegate/agents/openai.yaml'), 'utf8'));
  put(join(wbPlugin, 'skills/kelin-mode/roles/worker.md'), 'drifted\n');
  const roleDrift = run('--host', 'workbuddy');
  assert.equal(roleDrift.ok, false);
  assert.ok(roleDrift.installations.some(row => row.kind === 'native' && row.different.includes('skills/kelin-mode/roles/worker.md')));
  put(join(wbPlugin, 'skills/kelin-mode/roles/worker.md'), readFileSync(join(cwd, 'skills/kelin-mode/roles/worker.md'), 'utf8'));
  for (const location of [join(zcache, version), join(ccache, version)]) put(join(location, marker), 'unexpected');
  const drift = run();
  assert.equal(drift.ok, false);
  assert.deepEqual(drift.installations.filter(row => row.status === 'drift').map(row => row.host).sort(), ['codex', 'zcode']);
  assert.equal(readFileSync(join(zcache, version, marker), 'utf8'), 'unexpected');
  assert.equal(existsSync(join(home, '.kelin')), false);
});

test('sync requires selected installed targets and a clean pinned source, backs up then checks again', t => {
  const { home, cwd, run, install, sha } = fixture(t);
  install('antigravity');
  install('hermes');
  for (const dest of [agy, hermes]) put(join(home, dest, marker), 'old');
  put(join(home, '.kelin/delegate.json'), 'preserve');
  const args = ['--apply', '--sha', sha, '--host', 'hermes'];
  assert.equal(run('--apply', '--sha', sha).ok, false);
  assert.equal(run('--apply', '--host', 'hermes').ok, false);
  assert.equal(run('--apply', '--host', 'hermes', '--sha', 'a'.repeat(40)).ok, false);
  assert.equal(run('--apply', '--sha', sha, '--host', 'workbuddy').ok, false);
  assert.equal(existsSync(join(home, '.workbuddy')), false);
  const file = join(cwd, marker);
  const saved = readFileSync(file, 'utf8');
  put(file, 'changed');
  assert.equal(run(...args).ok, false);
  put(file, saved);
  assert.equal(readFileSync(join(home, hermes, marker), 'utf8'), 'old');
  const fixed = run(...args);
  assert.equal(fixed.ok, true, JSON.stringify(fixed));
  assert.equal(readFileSync(join(home, fixed.installations[0].backup, marker), 'utf8'), 'old');
  assert.equal(readFileSync(join(home, hermes, marker), 'utf8'), saved);
  assert.equal(readFileSync(join(home, agy, marker), 'utf8'), 'old');
  assert.equal(readFileSync(join(home, '.kelin/delegate.json'), 'utf8'), 'preserve');
  assert.equal(existsSync(join(home, 'business')), false);
  assert.equal(run(...args).installations[0].backup, undefined);
});

test('refuses unknown versions, downgrades and linked plugin roots', t => {
  const { home, run, install, sha } = fixture(t);
  install('antigravity');
  const args = ['--apply', '--sha', sha, '--host', 'antigravity'];
  const meta = join(home, agy, '.antigravity-plugin/plugin.json');
  for (const version of ['9.9.9', 'unknown']) {
    put(meta, { name: 'kelin-stack', version });
    put(join(home, agy, '.kelin-install.json'), { mode: 'antigravity-plugin', version });
    assert.equal(run(...args).ok, false);
    assert.equal(JSON.parse(readFileSync(meta)).version, version);
  }
  symlinkSync(join(home, '.gemini/config'), join(home, '.hermes'));
  assert.equal(run('--apply', '--sha', sha, '--host', 'hermes').ok, false);
  assert.equal(existsSync(join(home, '.kelin')), false);
});

test('ssh accepts explicit aliases only, checks the source and preserves failure per device', t => {
  const { home, dir, run, sha, install } = fixture(t);
  install('hermes');
  put(join(dir, 'bin/ssh'), `#!/bin/sh
printf '%s\\n' "$@" >> "$HOME/ssh-args"
for command in "$@"; do :; done
case "$*" in *fixture-a*) exec sh -c "$command" ;; *) exit 255 ;; esac
`, 0o755);
  for (const bad of ['-t', 'a;hostname', 'name/path', 'user@host', 'a,,b']) assert.equal(run('--ssh', bad).ok, false);
  assert.equal(existsSync(join(home, 'ssh-args')), false);
  const r = run('--ssh', 'fixture-a,fixture-b', '--host', 'hermes');
  assert.equal(r.ok, false);
  assert.deepEqual(r.devices.map(d => d.ok), [true, false]);
  const argv = readFileSync(join(home, 'ssh-args'), 'utf8');
  for (const s of ['BatchMode=yes', 'StrictHostKeyChecking=yes', 'ForwardAgent=no', 'ConnectTimeout=', sha]) assert.ok(argv.includes(s));
  assert.ok(!argv.includes('--apply'));
  put(join(home, hermes, marker), 'old');
  const synced = run('--ssh', 'fixture-a', '--host', 'hermes', '--apply', '--sha', sha);
  assert.equal(synced.ok, true, JSON.stringify(synced));
  assert.ok(synced.devices[0].installations[0].backup);
});

test('installer failure leaves the prior version in place and reports the backup', t => {
  const { home, run, env, install, sha } = fixture(t);
  install('antigravity');
  put(join(home, agy, marker), 'original');
  env.KELIN_INSTALL_SIMULATE_SWAP_FAIL = '1';
  const failed = run('--apply', '--host', 'antigravity', '--sha', sha);
  assert.equal(failed.ok, false);
  assert.equal(failed.installations[0].status, 'error');
  assert.equal(readFileSync(join(home, agy, marker), 'utf8'), 'original');
  assert.equal(readFileSync(join(home, failed.installations[0].backup, marker), 'utf8'), 'original');
});

test('0.32.0 -> 0.33.0 Codex copy-upgrade removes retired managed skills, strips tests/, preserves unmanaged kelin-* with warning, and clears drift', t => {
  const dir = mkdtempSync(join(tmpdir(), 'kelin-upgrade-033-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, 'home');
  const cwd = join(home, 'Projects/kelin-stack');
  const skillsDir = join(home, '.agents/skills');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(skillsDir, { recursive: true });

  for (const r of [script, '.antigravity-plugin', '.zcode-plugin', '.hermes-plugin', '.codebuddy-plugin',
    '.claude-plugin', 'install.sh', 'hooks', 'hooks.json', 'rules', 'assets/logo.svg', 'skills']) {
    cpSync(join(root, r), join(cwd, r), { recursive: true });
  }
  const env = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  execFileSync('git', ['init', '-q'], { cwd, env });
  execFileSync('git', ['add', '.'], { cwd, env });
  execFileSync('git', ['-c', 'user.email=fixture@example.org', '-c', 'user.name=fixture', 'commit', '-qm', 'fixture'], { cwd, env });

  const currentSkills = readdirSync(join(cwd, 'skills')).filter((n) => existsSync(join(cwd, 'skills', n, 'SKILL.md'))).sort();
  assert.equal(currentSkills.length, 31);
  const retired = [
    'kelin-verify-stack', 'kelin-health', 'kelin-docs', 'kelin-evals',
    'kelin-goal', 'kelin-blast-radius', 'kelin-tdd', 'kelin-test-audit', 'kelin-loop', 'kelin-decision-log',
  ];
  for (const name of currentSkills) cpSync(join(cwd, 'skills', name), join(skillsDir, name), { recursive: true });
  for (const name of retired) put(join(skillsDir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: retired\n---\n`);
  put(join(skillsDir, '.kelin-install.json'), {
    host: 'codex', scope: 'user', link: false, entries: [...currentSkills, ...retired].sort(),
  });
  put(join(skillsDir, 'kelin-custom-local/SKILL.md'), '---\nname: kelin-custom-local\ndescription: user local\n---\n');
  put(join(skillsDir, 'kelin-custom-local/keep.txt'), 'preserve-me\n');

  const beforeRes = spawnSync(process.execPath, [script, '--host', 'codex'], { cwd, env, encoding: 'utf8' });
  const before = JSON.parse(beforeRes.stdout);
  assert.equal(before.ok, false, `pre-upgrade retired skills must report drift: ${beforeRes.stdout}`);
  const codexBefore = before.installations.find((row) => row.host === 'codex' && row.kind === 'skills');
  assert.equal(codexBefore?.status, 'drift');
  assert.ok(codexBefore.different.some((d) => d === 'retired:kelin-goal'));
  assert.ok(codexBefore.different.some((d) => d === 'retired:kelin-verify-stack'));

  const up = spawnSync('bash', ['install.sh', '--host', 'codex', '--scope', 'user'], { cwd, env, encoding: 'utf8' });
  assert.equal(up.status, 0, `${up.stdout}\n${up.stderr}`);
  assert.match(up.stderr, /kelin-custom-local/, 'unmanaged kelin-* dir must emit warning');

  const onDisk = readdirSync(skillsDir).filter((n) => !n.startsWith('.')).sort();
  assert.equal(onDisk.length, 32, `expected 31 managed + 1 unmanaged, got ${onDisk.length}`);
  for (const name of retired) assert.equal(existsSync(join(skillsDir, name)), false, `retired dir still present: ${name}`);
  for (const name of currentSkills) assert.equal(existsSync(join(skillsDir, name, 'tests')), false, `tests/ leaked into ${name}`);
  assert.equal(readFileSync(join(skillsDir, 'kelin-custom-local/keep.txt'), 'utf8'), 'preserve-me\n');

  const manifest = JSON.parse(readFileSync(join(skillsDir, '.kelin-install.json'), 'utf8'));
  assert.deepEqual(manifest.entries, currentSkills);

  // Removing unmanaged dir clears drift -> current
  rmSync(join(skillsDir, 'kelin-custom-local'), { recursive: true, force: true });
  const afterRes = spawnSync(process.execPath, [script, '--host', 'codex'], { cwd, env, encoding: 'utf8' });
  assert.equal(afterRes.status, 0, `${afterRes.stdout}\n${afterRes.stderr}`);
  const after = JSON.parse(afterRes.stdout);
  const codexAfter = after.installations.find((row) => row.host === 'codex' && row.kind === 'skills');
  assert.equal(codexAfter?.status, 'current');

  // --subset remains additive and keeps other managed skills intact
  const sub = spawnSync('bash', ['install.sh', '--host', 'codex', '--scope', 'user', '--subset', 'kelin-plan'], { cwd, env, encoding: 'utf8' });
  assert.equal(sub.status, 0, sub.stderr);
  assert.equal(readdirSync(skillsDir).filter((n) => !n.startsWith('.')).length, 31);
});
