import { spawn } from 'node:child_process';
import { access, constants, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const APP_CLI = '/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs';

export async function resolveZcode() {
  const candidates = [];
  if (process.env.ZCODE_BIN) candidates.push(process.env.ZCODE_BIN);
  if (existsSync(APP_CLI)) candidates.push(APP_CLI);
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    const isScript = candidate.endsWith('.cjs') || candidate.endsWith('.js') || candidate.endsWith('.mjs');
    return { binary: isScript ? process.execPath : candidate, prefix: isScript ? [candidate] : [], source: candidate };
  }
  return { binary: 'zcode', prefix: [], source: 'PATH' };
}

export function run(command, args, { cwd, env, timeoutMs = 120_000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: `${stderr}${error.message}`, timedOut: false });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr, signal, timedOut: signal === 'SIGKILL' });
    });
  });
}

export async function zcode(zcodeRef, args, options = {}) {
  return run(zcodeRef.binary, [...zcodeRef.prefix, ...args], options);
}

export async function pluginVisible(zcodeRef, pluginName, cwd) {
  const listed = await zcode(zcodeRef, ['skills', 'list', '--json', '--cwd', cwd], { timeoutMs: 120_000 });
  if (listed.code !== 0) return { visible: false, count: 0, reason: (listed.stderr || listed.stdout).trim().slice(0, 200) };
  try {
    const payload = JSON.parse(listed.stdout.slice(listed.stdout.indexOf('{')));
    const entries = (payload.skills || []).filter((entry) => String(entry.qualifiedName || '').startsWith(`${pluginName}:`));
    return { visible: entries.length > 0, count: entries.length, reason: entries.length ? 'ok' : 'no qualified skills found' };
  } catch (caught) {
    return { visible: false, count: 0, reason: caught.message };
  }
}

export async function installedPluginRoot(zcodeRef, pluginName) {
  const listed = await zcode(zcodeRef, ['plugins', 'list', '--json'], { timeoutMs: 120_000 });
  if (listed.code !== 0) return null;
  try {
    const plugins = JSON.parse(listed.stdout.slice(listed.stdout.indexOf('[')));
    const entry = plugins.find((item) => item.name === pluginName && item.rootPath);
    return entry ? entry.rootPath : null;
  } catch {
    return null;
  }
}

export async function isExecutable(file) {
  try {
    await access(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function zcodeVersion(zcodeRef) {
  const result = await zcode(zcodeRef, ['doctor', '--json'], { timeoutMs: 60_000 });
  try {
    const payload = JSON.parse(result.stdout.slice(result.stdout.indexOf('{')));
    return payload?.cli?.version || '';
  } catch {
    return '';
  }
}

export async function discoverPlugin(zcodeRef) {
  if (process.env.VERIFY_STACK_PLUGIN) return path.resolve(process.env.VERIFY_STACK_PLUGIN);
  if (process.env.VERIFY_PSTACK_PLUGIN) return path.resolve(process.env.VERIFY_PSTACK_PLUGIN);
  const self = path.resolve(import.meta.dirname, '..', '..', '..');
  if (
    existsSync(path.join(self, '.antigravity-plugin/plugin.json')) ||
    existsSync(path.join(self, '.codebuddy-plugin/plugin.json')) ||
    existsSync(path.join(self, '.zcode-plugin/plugin.json')) ||
    existsSync(path.join(self, '.claude-plugin/plugin.json')) ||
    existsSync(path.join(self, '.cursor-plugin/plugin.json'))
  ) {
    return self;
  }
  if (!zcodeRef) return self;
  const listed = await zcode(zcodeRef, ['plugins', 'list', '--json'], { timeoutMs: 120_000 });
  if (listed.code === 0) {
    try {
      const plugins = JSON.parse(listed.stdout.slice(listed.stdout.indexOf('[')));
      const pstack = plugins.filter((entry) => entry.name === 'pstack' && entry.rootPath);
      if (pstack.length) {
        const version = (entry) => String(entry.version || '').split('.').map(Number);
        pstack.sort((a, b) => {
          const left = version(a);
          const right = version(b);
          for (let i = 0; i < 3; i += 1) if ((left[i] || 0) !== (right[i] || 0)) return (right[i] || 0) - (left[i] || 0);
          return 0;
        });
        return pstack[0].rootPath;
      }
    } catch {
    }
  }
  const cache = path.join(process.env.HOME || '', '.zcode', 'cli', 'plugins', 'cache');
  if (existsSync(cache)) {
    const found = [];
    for (const marketplace of await readdir(cache)) {
      const base = path.join(cache, marketplace, 'pstack');
      if (!existsSync(base)) continue;
      for (const version of await readdir(base)) found.push(path.join(base, version));
    }
    if (found.length) return found.sort().at(-1);
  }
  throw new Error('Could not find an installed pstack plugin; pass --plugin <dir>');
}
