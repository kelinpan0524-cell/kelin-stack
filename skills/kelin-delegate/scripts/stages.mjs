#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { resolveMachineEntry, T3_RUNNERS, validateWakeUrl } from './t3-backend.mjs';

export const CODEX_DEFAULT_MODEL = 'gpt-6.3-astra';
export const CODEX_DEFAULT_REASONING_EFFORT = 'high';
export const BACKENDS = ['cli', 't3'];
const MACHINE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CODEX_STAGE_EFFORTS = { 'plan-review': 'high', review: 'xhigh' };
const CODEX_ROLE_EFFORTS = { review: 'xhigh', critique: 'high', diagnose: 'high', implement: 'high' };
export const configPath = path.join(homedir(), '.kelin', 'delegate.json');
export const stageRoles = {
  intake: 'diagnose', map: 'diagnose', design: 'diagnose', 'plan-review': 'critique',
  build: 'implement', verify: 'diagnose', review: 'review', refine: 'implement',
  ship: 'diagnose', reflect: 'diagnose', audit: 'diagnose', investigate: 'diagnose',
  prototype: 'implement', handoff: 'diagnose', babysit: 'diagnose',
};
const hosts = ['codex', 'antigravity', 'zcode', 'workbuddy', 'hermes'];
const legacyRoles = { 'plan-review': 'critique', review: 'review', build: 'implement' };
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

export function currentHost(explicit) {
  const env = process.env;
  if (env.HERMES_PLUGIN_ROOT || env.HERMES_SESSION_ID || env.KELIN_HOST === 'hermes'
      || import.meta.dirname.includes('/.hermes/plugins/kelin-stack/')) return 'hermes';
  if (explicit || env.KELIN_HOST) return explicit || env.KELIN_HOST;
  if (env.ZCODE_PLUGIN_ROOT) return 'zcode';
  if (env.CODEBUDDY_PLUGIN_ROOT || env.WORKBUDDY_PLUGIN_ROOT) return 'workbuddy';
  if (env.PLUGIN_ROOT) return 'antigravity';
  if (env.CODEX_THREAD_ID) return 'codex';
  return '';
}

export function loadConfig() {
  const dir = lstatSync(path.dirname(configPath), { throwIfNoEntry: false });
  if (dir && !dir.isDirectory()) throw new Error('Expected a real .kelin directory');
  const file = lstatSync(configPath, { throwIfNoEntry: false });
  if (!file) return { roles: {} };
  if (!file.isFile()) throw new Error('Expected a regular delegate.json');
  let cfg;
  try { cfg = JSON.parse(readFileSync(configPath, 'utf8')); } catch { throw new Error('Cannot read delegate.json as JSON'); }
  if (!isObject(cfg) || ['roles', 'stages', 'hosts', 'machines'].some(k => k in cfg && !isObject(cfg[k]))) throw new Error('Invalid delegate.json');
  if ('backend' in cfg && !BACKENDS.includes(cfg.backend)) throw new Error('Invalid backend in delegate.json');
  for (const profile of Object.values(cfg.hosts || {})) {
    if (!isObject(profile) || ('stages' in profile && !isObject(profile.stages))) throw new Error('Invalid host settings');
    if ('backend' in profile && !BACKENDS.includes(profile.backend)) throw new Error('Invalid host backend');
  }
  for (const [name, entry] of Object.entries(cfg.machines || {})) {
    if (!MACHINE_NAME_RE.test(name) || !isObject(entry)) throw new Error('Invalid machine entry: ' + name);
  }
  cfg.roles ??= {};
  return cfg;
}

export function saveConfig(cfg) {
  mkdirSync(path.dirname(configPath), { recursive: true });
  const temp = configPath + '.' + randomUUID();
  writeFileSync(temp, JSON.stringify(cfg, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  renameSync(temp, configPath);
}

export function defaultTimeout(runner, role) {
  return runner === 'antigravity' ? (role === 'implement' ? 3600 : 1800) : 600;
}

export function defaultCodexEffort(stage, role) {
  if (stage && Object.hasOwn(CODEX_STAGE_EFFORTS, stage)) return CODEX_STAGE_EFFORTS[stage];
  const effectiveRole = role ?? (stage && Object.hasOwn(stageRoles, stage) ? stageRoles[stage] : null);
  if (effectiveRole && Object.hasOwn(CODEX_ROLE_EFFORTS, effectiveRole)) return CODEX_ROLE_EFFORTS[effectiveRole];
  return CODEX_DEFAULT_REASONING_EFFORT;
}

export function validateOptions(runner, role, { model, reasoning_effort: effort, timeout_sec: timeout, backend, machine }) {
  const effectiveBackend = backend ?? 'cli';
  if (!BACKENDS.includes(effectiveBackend)) throw new Error('Unknown backend: ' + effectiveBackend);
  if (effectiveBackend === 't3') {
    if (role !== 'implement') throw new Error('t3 backend cannot enforce read-only sandbox; use cli backend for read-only roles');
    if (runner === 'host' || runner === 'zcode') throw new Error(`${runner} runner is not supported with backend t3`);
    if (!T3_RUNNERS.includes(runner)) throw new Error('Unknown runner for t3 backend: ' + runner);
  } else {
    if (['hermes', 'pi'].includes(runner)) throw new Error(`Runner ${runner} requires --backend t3 (implement stages only)`);
    if (!['codex', 'antigravity', 'host', 'zcode'].includes(runner)) throw new Error('Unknown runner: ' + runner);
    if (runner === 'zcode' && role !== 'implement') throw new Error('zcode cannot enforce read-only review');
  }
  if (runner === 'host' || runner === 'zcode') {
    if (model != null || effort != null || (runner === 'host' && timeout != null)) throw new Error('Unsupported override for ' + runner);
  }
  if (machine != null) {
    if (typeof machine !== 'string' || !MACHINE_NAME_RE.test(machine)) throw new Error('Invalid --machine');
    if (effectiveBackend !== 't3') throw new Error('--machine requires --backend t3');
  }
  if (model != null && (typeof model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(model))) throw new Error('Invalid --model');
  if (effort != null && !['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) throw new Error('Invalid --reasoning-effort');
  if (runner === 'antigravity' && effort === 'minimal') throw new Error('Unsupported agy effort');
  if (timeout != null && (!Number.isFinite(timeout) || timeout < 0.001 || timeout > 2147453)) throw new Error('Invalid --timeout');
}

function inheritedBackendFor(cfg, stage, host) {
  const role = stageRoles[stage];
  return role === 'implement' ? (cfg.hosts?.[host]?.backend ?? cfg.backend) : undefined;
}

function rawSettings(cfg, stage, host) {
  if (!Object.hasOwn(stageRoles, stage)) throw new Error('Unknown stage: ' + stage);
  const saved = cfg.hosts?.[host]?.stages?.[stage] ?? cfg.stages?.[stage];
  if (saved !== undefined) {
    if (!isObject(saved) || !saved.runner) throw new Error('Invalid settings for ' + stage);
    return saved;
  }
  const legacy = legacyRoles[stage] && cfg.roles?.[legacyRoles[stage]];
  const runner = (Array.isArray(legacy) ? legacy[0] : legacy) || (['plan-review', 'review'].includes(stage) ? 'codex' : 'host');
  return { runner };
}

function effectiveBackendFor(opts, cfg, stage, host) {
  if (opts.backend !== undefined) return opts.backend;
  if (stageRoles[stage] === 'implement' && opts.runner !== 'host' && opts.runner !== 'zcode') {
    return inheritedBackendFor(cfg, stage, host) ?? 'cli';
  }
  return 'cli';
}

function update(previous, patch, keepExplicitCli = false) {
  const runnerChanged = patch.runner && patch.runner !== previous.runner;
  const nextRunner = patch.runner ?? previous.runner;
  const base = runnerChanged
    ? (nextRunner !== 'host' && nextRunner !== 'zcode'
      ? {
          ...(previous.backend ? { backend: previous.backend } : {}),
          ...(previous.machine ? { machine: previous.machine } : {}),
        }
      : {})
    : previous;
  const next = { ...base, ...patch };
  if (next.backend === 'cli') {
    if (patch.machine === undefined) delete next.machine;
    if (!keepExplicitCli) delete next.backend;
  }
  return next;
}

export function resolveStage(cfg, stage, host = currentHost(), overrides = {}) {
  const merged = update(rawSettings(cfg, stage, host), overrides, true);
  const role = stageRoles[stage];
  const runner = merged.runner;
  const backend = effectiveBackendFor(merged, cfg, stage, host);
  const opts = { ...merged, backend };
  validateOptions(runner, role, opts);
  const result = { stage, role, runner };
  if (backend !== 'cli') result.backend = backend;
  if (opts.machine) result.machine = opts.machine;
  if (runner !== 'host') {
    result.timeout_sec = opts.timeout_sec ?? defaultTimeout(runner, role);
    if (opts.model || (runner === 'codex' && backend !== 't3')) result.model = opts.model ?? CODEX_DEFAULT_MODEL;
    if (runner === 'codex' || opts.reasoning_effort) result.reasoning_effort = opts.reasoning_effort ?? defaultCodexEffort(stage, role);
  }
  return result;
}

const shouldAsk = (cfg, host) => !(cfg.hosts?.[host]?.confirmed === true || cfg.stagePreferencesConfirmed === true);

export function stageContext(phase, explicitHost) {
  if (!Object.hasOwn(stageRoles, phase)) return {};
  try {
    const cfg = loadConfig();
    const host = currentHost(explicitHost);
    const askStagePreferences = shouldAsk(cfg, host);
    return {
      askStagePreferences,
      ...(askStagePreferences ? { stagePrompt: '首次使用请预览分工，一次询问是否采用或调整。确认后保存。' } : {}),
      assignment: resolveStage(cfg, phase, host),
      ...(phase === 'design' ? { planReview: resolveStage(cfg, 'plan-review', host) } : {}),
    };
  } catch (error) {
    return { stageError: error.message };
  }
}

function main() {
  const stringNames = ['host', 'runner', 'model', 'reasoning-effort', 'timeout', 'backend', 'machine', 'env-id', 'wake-url', 'wake-timeout', 'base-dir'];
  const boolNames = ['local', 'remote', 'clear-wake-url', 'clear-base-dir'];
  const stageFlags = ['runner', 'model', 'reasoning-effort', 'timeout', 'backend', 'machine'];
  const machineFlags = ['env-id', 'wake-url', 'wake-timeout', 'base-dir', 'local', 'remote', 'clear-wake-url', 'clear-base-dir'];
  const options = {
    ...Object.fromEntries(stringNames.map(k => [k, { type: 'string' }])),
    ...Object.fromEntries(boolNames.map(k => [k, { type: 'boolean' }])),
  };
  const { values, positionals: [action = 'show', arg1, arg2, extra] } = parseArgs({
    allowPositionals: true, options,
  });
  const hasAny = (list) => list.some(k => k in values);
  const scope = values.host;
  if (scope !== undefined && !hosts.includes(scope)) throw new Error('Unknown --host');
  const cfg = loadConfig();

  if (action === 'machine') {
    const sub = arg1 ?? 'list';
    const name = arg2;
    if (extra || scope !== undefined || hasAny(stageFlags)) {
      throw new Error('Use machine list | machine set NAME [--env-id ID] [--local|--remote] [--wake-url URL|--clear-wake-url] [--wake-timeout SEC] [--base-dir DIR|--clear-base-dir] | machine remove NAME');
    }
    if (sub === 'list') {
      if (name !== undefined || hasAny(machineFlags)) {
        throw new Error('Use machine list (no extra arguments or flags)');
      }
      console.log(JSON.stringify({ ok: true, action: 'machine:list', machines: cfg.machines ?? {} }, null, 2));
      return;
    }
    if (sub === 'remove') {
      if (!name || !MACHINE_NAME_RE.test(name) || hasAny(machineFlags)) {
        throw new Error('Use machine remove NAME');
      }
      if (!cfg.machines || !Object.hasOwn(cfg.machines, name)) {
        throw new Error('Unknown machine: ' + name);
      }
      const refs = [];
      for (const [st, entry] of Object.entries(cfg.stages || {})) {
        if (entry?.machine === name) refs.push(st);
      }
      for (const [h, profile] of Object.entries(cfg.hosts || {})) {
        for (const [st, entry] of Object.entries(profile?.stages || {})) {
          if (entry?.machine === name) refs.push(`${h}:${st}`);
        }
      }
      if (refs.length > 0) {
        throw new Error(`Machine "${name}" is still referenced by stage(s): ${refs.join(', ')}; update or reset those stages first`);
      }
      delete cfg.machines[name];
      if (Object.keys(cfg.machines).length === 0) delete cfg.machines;
      saveConfig(cfg);
      console.log(JSON.stringify({ ok: true, action: 'machine:remove', machine: name, machines: cfg.machines ?? {} }, null, 2));
      return;
    }
    if (sub === 'set') {
      if (!name || !MACHINE_NAME_RE.test(name) || !hasAny(machineFlags)) {
        throw new Error('Use machine set NAME [--env-id ID] [--local|--remote] [--wake-url URL|--clear-wake-url] [--wake-timeout SEC] [--base-dir DIR|--clear-base-dir]');
      }
      if (values.local && values.remote) throw new Error('Cannot combine --local and --remote');
      if ('wake-url' in values && values['clear-wake-url']) throw new Error('Cannot combine --wake-url and --clear-wake-url');
      if ('wake-timeout' in values && values['clear-wake-url']) throw new Error('Cannot combine --wake-timeout and --clear-wake-url');
      if ('base-dir' in values && values['clear-base-dir']) throw new Error('Cannot combine --base-dir and --clear-base-dir');
      const entry = { ...(cfg.machines?.[name] ?? {}) };
      if ('env-id' in values) {
        const val = values['env-id'].trim();
        if (!val || /[\r\n\0]/.test(val)) throw new Error('Invalid --env-id');
        entry.environmentId = val;
      }
      if (values.local) entry.local = true;
      if (values.remote) delete entry.local;
      if ('wake-url' in values) {
        validateWakeUrl(values['wake-url']);
        entry.wakeUrl = values['wake-url'].trim();
      }
      if (values['clear-wake-url']) {
        delete entry.wakeUrl;
        delete entry.wakeTimeoutSec;
      }
      if ('wake-timeout' in values) {
        const n = Number(values['wake-timeout']);
        if (!Number.isFinite(n) || n < 1 || n > 120) throw new Error('Invalid --wake-timeout (expected 1..120)');
        entry.wakeTimeoutSec = n;
      }
      if ('base-dir' in values) {
        const val = values['base-dir'].trim();
        if (!val || /[\r\n\0]/.test(val)) throw new Error('Invalid --base-dir');
        entry.baseDir = val;
      }
      if (values['clear-base-dir']) delete entry.baseDir;
      if (values.remote && !entry.environmentId) {
        throw new Error(`Machine "${name}" with --remote requires --env-id (or an existing environmentId) so remote targets cannot silently fall back to local execution`);
      }
      if (!entry.environmentId && entry.local !== true && !entry.wakeUrl && !entry.baseDir) {
        throw new Error(`Machine "${name}" must configure at least one of --env-id, --local, --wake-url, or --base-dir`);
      }
      const checked = resolveMachineEntry(name, { machines: { [name]: entry } });
      if (!checked.ok) throw new Error(checked.error);
      (cfg.machines ??= {})[name] = entry;
      saveConfig(cfg);
      console.log(JSON.stringify({ ok: true, action: 'machine:set', machine: name, entry, machines: cfg.machines }, null, 2));
      return;
    }
    throw new Error('Use machine list | machine set NAME [...] | machine remove NAME');
  }

  if (action === 'backend') {
    const mode = arg1 ?? 'show';
    if (arg2 !== undefined || extra || hasAny(stageFlags) || hasAny(machineFlags) || !['show', 'cli', 't3', 'reset'].includes(mode)) {
      throw new Error('Use backend [show|cli|t3|reset] [--host HOST]');
    }
    const host = scope || currentHost();
    if (mode === 'show') {
      const effective = cfg.hosts?.[host]?.backend ?? cfg.backend ?? 'cli';
      console.log(JSON.stringify({
        ok: true,
        action: 'backend:show',
        host,
        backend: effective,
        globalBackend: cfg.backend ?? 'cli',
        ...(host && cfg.hosts?.[host]?.backend ? { hostBackend: cfg.hosts[host].backend } : {}),
      }, null, 2));
      return;
    }
    const target = scope ? ((cfg.hosts ??= {})[scope] ??= {}) : cfg;
    if (mode === 't3') {
      target.backend = 't3';
    } else if (mode === 'cli') {
      if (scope) target.backend = 'cli';
      else delete target.backend;
    } else {
      delete target.backend;
    }
    if (scope && Object.keys(target).length === 0) {
      delete cfg.hosts[scope];
      if (Object.keys(cfg.hosts).length === 0) delete cfg.hosts;
    }
    const checkHosts = new Set(['', host, ...Object.keys(cfg.hosts || {})]);
    for (const h of checkHosts) {
      for (const k of Object.keys(stageRoles)) resolveStage(cfg, k, h);
    }
    const stages = Object.fromEntries(Object.keys(stageRoles).map(k => [k, resolveStage(cfg, k, host)]));
    saveConfig(cfg);
    const effective = cfg.hosts?.[host]?.backend ?? cfg.backend ?? 'cli';
    console.log(JSON.stringify({ ok: true, action: `backend:${mode}`, host, backend: effective, askStagePreferences: shouldAsk(cfg, host), stages }, null, 2));
    return;
  }

  const stage = arg1;
  const target = scope ? ((cfg.hosts ??= {})[scope] ??= {}) : cfg;
  const patch = {};
  if ('runner' in values) patch.runner = values.runner;
  if ('model' in values) patch.model = values.model;
  if ('reasoning-effort' in values) patch.reasoning_effort = values['reasoning-effort'];
  if ('timeout' in values) patch.timeout_sec = Number(values.timeout);
  if ('backend' in values) patch.backend = values.backend;
  if ('machine' in values) patch.machine = values.machine;
  const editing = ['set', 'reset'].includes(action);
  if (arg2 !== undefined || extra || hasAny(machineFlags)
      || (editing ? !Object.hasOwn(stageRoles, stage) : stage || !['accept', 'show'].includes(action))
      || (action === 'set') !== Boolean(Object.keys(patch).length)) {
    throw new Error('Use show | accept | set STAGE [--runner NAME] [--backend cli|t3] [--machine NAME] [--model ID] [--reasoning-effort LEVEL] [--timeout SEC] | reset STAGE [--host HOST] | backend [show|cli|t3|reset] [--host HOST] | machine <list|set|remove> ...');
  }
  if (action === 'set') {
    const keepExplicitCli = scope
      ? inheritedBackendFor(cfg, stage, scope) === 't3'
      : (cfg.backend === 't3' || Object.values(cfg.hosts || {}).some((p) => p?.backend === 't3'));
    const chosen = update(rawSettings(cfg, stage, scope), patch, keepExplicitCli);
    const effectiveBackend = effectiveBackendFor(chosen, cfg, stage, scope);
    if (effectiveBackend === 't3' && chosen.backend === undefined && (['hermes', 'pi'].includes(chosen.runner) || chosen.machine !== undefined)) {
      chosen.backend = 't3';
    }
    validateOptions(chosen.runner, stageRoles[stage], { ...chosen, backend: effectiveBackend });
    (target.stages ??= {})[stage] = chosen;
  } else if (action === 'reset') {
    if (target.stages) {
      delete target.stages[stage];
      if (Object.keys(target.stages).length === 0) delete target.stages;
    }
  } else if (action === 'accept') {
    target[scope ? 'confirmed' : 'stagePreferencesConfirmed'] = true;
  }
  const host = scope || currentHost();
  if (action !== 'show') {
    const checkHosts = new Set(['', host, ...Object.keys(cfg.hosts || {})]);
    for (const h of checkHosts) {
      for (const k of Object.keys(stageRoles)) resolveStage(cfg, k, h);
    }
  }
  const stages = Object.fromEntries(Object.keys(stageRoles).map(k => [k, resolveStage(cfg, k, host)]));
  if (action !== 'show') saveConfig(cfg);
  console.log(JSON.stringify({ ok: true, action, host, askStagePreferences: shouldAsk(cfg, host), stages }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try { main(); } catch (error) {
    console.log(JSON.stringify({ ok: false, error: error.message }));
    process.exitCode = 1;
  }
}
