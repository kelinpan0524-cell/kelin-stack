#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const home = realpathSync(homedir());
const native = {
  antigravity: '.gemini/config/plugins/kelin-stack',
  hermes: '.hermes/plugins/kelin-stack',
  workbuddy: '.workbuddy/plugins/marketplaces/kelin-stack-market',
};
const hosts = ['codex', 'antigravity', 'hermes', 'workbuddy', 'zcode'];
const validName = s => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(s);
const KELIN_SLUG_RE = /^kelin-[a-z0-9-]+$/;
const present = file => Boolean(lstatSync(file, { throwIfNoEntry: false }));
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const fail = message => { throw new Error(message); };

function git(...args) {
  const result = spawnSync('git', ['--no-optional-locks', '-C', repo, ...args], { encoding: 'utf8', timeout: 15000 });
  if (result.status !== 0) fail('run from a kelin-stack git checkout');
  return result.stdout.trim();
}

function verifySource(expected) {
  if (!/^[a-f0-9]{40}$/.test(expected) || git('rev-parse', 'HEAD') !== expected ||
      git('rev-parse', '--show-toplevel') !== repo) fail('source commit mismatch');
  if (git('status', '--porcelain', '--untracked-files=all') ||
      git('ls-files', '--others', '--ignored', '--exclude-standard', '--', 'skills', 'hooks', 'rules', 'assets', 'docs', '.hermes-plugin')) {
    fail('source includes local changes or ignored plugin files');
  }
}

function versionAt(host, root) {
  try {
    let name, version;
    if (host === 'hermes') {
      const body = readFileSync(join(root, 'plugin.yaml'), 'utf8');
      name = /^name: *([\w-]+) *$/m.exec(body)?.[1];
      version = /^version: *["']?([\d.]+)["']? *$/m.exec(body)?.[1];
    } else {
      const prefix = host === 'workbuddy' ? 'codebuddy' : host;
      ({ name, version } = json(join(root, '.' + prefix + '-plugin/plugin.json')));
    }
    if (name === 'kelin-stack' && typeof version === 'string' && /^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(version)) return version;
  } catch { return null; }
  return null;
}

function directory(file) {
  if (realpathSync(file) !== file || !lstatSync(file).isDirectory()) fail('unexpected installation directory or link');
  return file;
}

function findRetiredSkills(root, kind, skillSet) {
  const retired = new Set();
  const skillsDir = join(root, 'skills');
  if (existsSync(skillsDir) && lstatSync(skillsDir).isDirectory()) {
    for (const entry of readdirSync(skillsDir)) {
      if (KELIN_SLUG_RE.test(entry) && !skillSet.has(entry)) retired.add(entry);
    }
  }
  if (kind === 'skills') {
    const manifest = join(skillsDir, '.kelin-install.json');
    if (existsSync(manifest) && lstatSync(manifest).isFile()) {
      const tracked = json(manifest)?.entries;
      if (Array.isArray(tracked)) {
        for (const entry of tracked) {
          if (typeof entry === 'string' && KELIN_SLUG_RE.test(entry) && !skillSet.has(entry)) retired.add(entry);
        }
      }
    }
  }
  return [...retired].sort();
}

function targets(host, skills, skillSet) {
  const entries = [];
  if (native[host]) {
    const base = join(home, native[host]);
    if (present(base)) {
      const root = host === 'workbuddy' ? join(base, 'plugins/kelin-stack') : base;
      entries.push({ host, kind: 'native', root, base });
    }
  }
  if (host === 'codex') {
    const source = join(home, '.codex/plugins/kelin-stack');
    const registry = join(home, '.agents/plugins/marketplace.json');
    const market = existsSync(registry) ? json(registry) : null;
    const registered = market?.plugins?.some(entry => entry.name === 'kelin-stack');
    if (present(source) || registered) {
      entries.push({ host, kind: 'market-source', root: source });
      const version = versionAt(host, source);
      if (registered && validName(market.name) && version) {
        entries.push({ host, kind: 'cache', root: join(home, '.codex/plugins/cache', market.name, 'kelin-stack', version) });
      } else {
        entries.push({ host, kind: 'cache', error: 'check Codex marketplace registration' });
      }
    }
  }
  if (host === 'zcode') {
    const registry = join(home, '.zcode/cli/plugins/installed_plugins.json');
    const items = existsSync(registry) ? json(registry).plugins : [];
    for (const item of items.filter(p => p.name === 'kelin-stack' && (!p.scope || p.scope === 'user'))) {
      if (!validName(item.marketplace) || !validName(item.version)) fail('invalid ZCode registration');
      const root = join(dirname(registry), 'cache', item.marketplace, 'kelin-stack', item.version);
      if (!item.installPath || realpathSync(item.installPath) !== root || versionAt(host, root) !== item.version) fail('check ZCode marketplace registration');
      entries.push({ host, kind: 'cache', root });
    }
  }
  const skillRoots = { codex: '.agents', workbuddy: '.workbuddy', antigravity: '.gemini/config', hermes: '.hermes' };
  if (skillRoots[host]) {
    const root = join(home, skillRoots[host]);
    const manifest = join(root, 'skills/.kelin-install.json');
    const tracked = existsSync(manifest) ? json(manifest).entries : [];
    const subset = skills.filter(n => tracked.includes(n) || present(join(root, 'skills', n)));
    const retired = findRetiredSkills(root, 'skills', skillSet);
    if (subset.length || retired.length) entries.push({ host, kind: 'skills', root, subset });
  }
  return entries;
}

function linkedVersion(root, subset) {
  if (!subset.length) return null;
  const sources = new Set();
  for (const name of subset) {
    const skill = join(root, 'skills', name);
    if (!present(skill) || !lstatSync(skill).isSymbolicLink() || !existsSync(skill)) return null;
    const dest = realpathSync(skill);
    const checkout = dirname(dirname(dest));
    if (dest !== join(checkout, 'skills', name)) return null;
    sources.add(checkout);
  }
  return sources.size === 1 ? versionAt('antigravity', [...sources][0]) : null;
}

function inspect(target, version, files, skillSet) {
  const { host, kind, root, subset } = target;
  if (target.error) fail(target.error);
  directory(root);
  const pairs = files.filter(rel => !subset || subset.includes(rel.split('/')[1])).map(rel => [rel, rel]);
  if (kind === 'native' || host === 'zcode') {
    for (const file of ['hooks/pre-tool-use.mjs', 'hooks/session-start.mjs']) pairs.push([file, file]);
    if (host === 'antigravity') pairs.push(['hooks.json', 'hooks.json']);
    if (host === 'zcode') pairs.push(['hooks/hooks.json', 'hooks/hooks.json']);
    if (host === 'workbuddy') pairs.push(['hooks/workbuddy-hooks.json', 'hooks/hooks.json'], ['hooks/run-node.sh', 'hooks/run-node.sh']);
    if (host === 'hermes') {
      for (const file of readdirSync(join(repo, '.hermes-plugin')).filter(f => f.endsWith('.py'))) {
        pairs.push(['.hermes-plugin/' + file, file]);
      }
    }
  }
  const different = pairs.filter(([src, dest]) => {
    try {
      const file = join(root, dest);
      return !lstatSync(file).isFile() || !readFileSync(file).equals(readFileSync(join(repo, src)));
    } catch { return true; }
  }).map(([, dest]) => dest);
  for (const retired of findRetiredSkills(root, kind, skillSet)) {
    different.push(`retired:${retired}`);
  }
  const installed = subset ? linkedVersion(root, subset) : versionAt(host, root);
  if (kind === 'native') {
    const marker = join(directory(target.base), '.kelin-install.json');
    if (!existsSync(marker) || !lstatSync(marker).isFile()) fail('no managed install marker');
    const owned = json(marker);
    if (owned.mode !== host + '-plugin' || owned.version !== installed) fail('inconsistent install marker');
  }
  const current = (subset && !installed || installed === version) && different.length === 0;
  const info = { host, kind, version: installed, status: current ? 'current' : 'drift', checked: pairs.length, different };
  if (!current) {
    if (subset) info.action = 'check skill links or rerun the original subset installer';
    else if (kind !== 'native') info.action = 'update via the host marketplace';
    else if (!installed) info.action = 'check plugin manifest';
    else if (installed.localeCompare(version, 'en', { numeric: true }) > 0) info.action = 'newer installation, not downgrading';
    else info.action = 'sync';
  }
  return info;
}

function sync(target, info, sha) {
  const { host, base } = target;
  verifySource(sha);
  directory(base);
  let parent = home;
  for (const name of ['.kelin', 'backups']) {
    parent = join(parent, name);
    if (!present(parent)) mkdirSync(parent, { mode: 0o700 });
    directory(parent);
  }
  const saved = mkdtempSync(join(parent, host + '-'));
  cpSync(base, saved, { recursive: true, verbatimSymlinks: true });
  info.backup = relative(home, saved);
  const result = spawnSync('bash', ['install.sh', '--host', host, '--scope', 'user'], {
    cwd: repo, env: { ...process.env, HOME: home, HERMES_HOME: join(home, '.hermes') }, timeout: 120000,
  });
  if (result.status !== 0) fail('installer failed, inspect backup and rerun inventory');
}

function local(chosen, args, sha, version) {
  const skills = readdirSync(join(repo, 'skills')).filter(s => KELIN_SLUG_RE.test(s));
  const skillSet = new Set(skills);
  const files = skills.flatMap(name => {
    const base = 'skills/' + name;
    const scripts = join(repo, base, 'scripts');
    const roles = join(repo, base, 'roles');
    const schemas = join(repo, base, 'schemas');
    const openaiYaml = join(repo, base, 'agents', 'openai.yaml');
    return [
      base + '/SKILL.md',
      ...(existsSync(scripts)
        ? readdirSync(scripts).filter(f => f.endsWith('.mjs')).map(f => base + '/scripts/' + f) : []),
      ...(existsSync(roles)
        ? readdirSync(roles).filter(f => f.endsWith('.md')).map(f => base + '/roles/' + f) : []),
      ...(existsSync(schemas)
        ? readdirSync(schemas).filter(f => f.endsWith('.json')).map(f => base + '/schemas/' + f) : []),
      ...(existsSync(openaiYaml) ? [base + '/agents/openai.yaml'] : []),
    ];
  });
  const installations = [];
  for (const host of chosen) {
    let found;
    try { found = targets(host, skills, skillSet); }
    catch { installations.push({ host, status: 'error', action: 'check plugin registration' }); continue; }
    if (!found.length && args.host) installations.push({ host, status: 'missing' });
    for (const target of found) {
      let info = { host, kind: target.kind };
      try {
        info = inspect(target, version, files, skillSet);
        if (args.apply && info.action === 'sync') {
          sync(target, info, sha);
          info = { ...inspect(target, version, files, skillSet), backup: info.backup, previousVersion: info.version };
        }
      } catch (error) {
        info.status = 'error';
        info.action = error.code || error instanceof SyntaxError ? 'check installation files and permissions' : error.message;
      }
      installations.push(info);
    }
  }
  return { ok: installations.length > 0 && installations.every(row => row.status === 'current'), sha, version, installations };
}

function remote(alias, args, sha, version) {
  const command = [
    'export PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH"',
    'cd "$HOME/Projects/kelin-stack"',
    'test "$(git rev-parse HEAD)" = ' + sha,
    'git diff --quiet HEAD --',
    'node dev/verify-stack/scripts/installations.mjs --sha ' + sha +
      (args.host ? ' --host ' + args.host : '') + (args.apply ? ' --apply' : ''),
  ].join(' && ');
  const result = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'ForwardAgent=no', '-o', 'ConnectTimeout=8', alias, command],
    { encoding: 'utf8', timeout: 420000, maxBuffer: 1024 * 1024 });
  try {
    const report = JSON.parse(result.stdout);
    if (report.sha === sha && report.version === version && Array.isArray(report.installations)) {
      const checked = report.installations.length > 0 && report.installations.every(row => row.status === 'current');
      return { ...report, alias, ok: result.status === 0 && report.ok === true && checked };
    }
  } catch { return { alias, ok: false, error: 'check connection and clean matching checkout' }; }
  return { alias, ok: false, error: 'remote installation report mismatch' };
}

function main() {
  const { values: args } = parseArgs({ options: {
    host: { type: 'string' }, ssh: { type: 'string' }, sha: { type: 'string' }, apply: { type: 'boolean' },
  } });
  const chosen = args.host?.split(',') ?? hosts;
  const aliases = args.ssh?.split(',') ?? [];
  if (!chosen.every(h => hosts.includes(h)) || new Set(chosen).size !== chosen.length) fail('invalid host selection');
  if (!aliases.every(a => validName(a)) || new Set(aliases).size !== aliases.length) fail('invalid SSH alias');
  if (args.apply && (!args.host || !args.sha)) fail('apply requires --host and --sha');
  const sha = git('rev-parse', 'HEAD');
  verifySource(args.sha ?? sha);
  const version = versionAt('antigravity', repo);
  if (!version || versionAt('workbuddy', repo) !== version || versionAt('zcode', repo) !== version ||
      versionAt('hermes', join(repo, '.hermes-plugin')) !== version) fail('source versions disagree');
  if (!aliases.length) return local(chosen, args, sha, version);
  const devices = aliases.map(alias => remote(alias, args, sha, version));
  return { ok: devices.every(row => row.ok), sha, version, devices };
}

try {
  const report = main();
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: error.code ? 'check arguments and source' : error.message }));
  process.exitCode = 2;
}
