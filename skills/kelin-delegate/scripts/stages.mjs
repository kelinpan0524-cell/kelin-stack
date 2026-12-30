#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const CODEX_DEFAULT_MODEL = 'gpt-6.3-astra';
export const CODEX_DEFAULT_REASONING_EFFORT = 'high';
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
  if (!isObject(cfg) || ['roles', 'stages', 'hosts'].some(k => k in cfg && !isObject(cfg[k]))) throw new Error('Invalid delegate.json');
  for (const profile of Object.values(cfg.hosts || {})) {
    if (!isObject(profile) || ('stages' in profile && !isObject(profile.stages))) throw new Error('Invalid host settings');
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

export function validateOptions(runner, role, { model, reasoning_effort: effort, timeout_sec: timeout }) {
  if (!['codex', 'antigravity', 'host', 'zcode'].includes(runner)) throw new Error('Unknown runner: ' + runner);
  if (runner === 'zcode' && role !== 'implement') throw new Error('zcode cannot enforce read-only review');
  if (runner === 'host' || runner === 'zcode') {
    if (model != null || effort != null || (runner === 'host' && timeout != null)) throw new Error('Unsupported override for ' + runner);
  }
  if (model != null && (typeof model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(model))) throw new Error('Invalid --model');
  if (effort != null && !['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) throw new Error('Invalid --reasoning-effort');
  if (runner === 'antigravity' && effort === 'minimal') throw new Error('Unsupported agy effort');
  if (timeout != null && (!Number.isFinite(timeout) || timeout < 0.001 || timeout > 2147453)) throw new Error('Invalid --timeout');
}

function settings(cfg, stage, host) {
  if (!Object.hasOwn(stageRoles, stage)) throw new Error('Unknown stage: ' + stage);
  const saved = cfg.hosts?.[host]?.stages?.[stage] ?? cfg.stages?.[stage];
  if (saved !== undefined) {
    if (!isObject(saved) || !saved.runner) throw new Error('Invalid settings for ' + stage);
    return saved;
  }
  const legacy = legacyRoles[stage] && cfg.roles?.[legacyRoles[stage]];
  return { runner: (Array.isArray(legacy) ? legacy[0] : legacy) || (['plan-review', 'review'].includes(stage) ? 'codex' : 'host') };
}

function update(previous, patch) {
  const base = patch.runner && patch.runner !== previous.runner ? {} : previous;
  return { ...base, ...patch };
}

export function resolveStage(cfg, stage, host = currentHost(), overrides = {}) {
  const opts = update(settings(cfg, stage, host), overrides);
  const role = stageRoles[stage];
  const runner = host === 'hermes' && role === 'implement' && opts.runner === 'antigravity' ? 'host' : opts.runner;
  if (runner === opts.runner) validateOptions(runner, role, opts);
  const result = { stage, role, runner };
  if (runner !== 'host') {
    result.timeout_sec = opts.timeout_sec ?? defaultTimeout(runner, role);
    if (runner === 'codex' || opts.model) result.model = opts.model ?? CODEX_DEFAULT_MODEL;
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
  const names = ['host', 'runner', 'model', 'reasoning-effort', 'timeout'];
  const { values, positionals: [action = 'show', stage, extra] } = parseArgs({
    allowPositionals: true, options: Object.fromEntries(names.map(k => [k, { type: 'string' }])),
  });
  const scope = values.host;
  if (scope !== undefined && !hosts.includes(scope)) throw new Error('Unknown --host');
  const cfg = loadConfig();
  const target = scope ? ((cfg.hosts ??= {})[scope] ??= {}) : cfg;
  const patch = {};
  if ('runner' in values) patch.runner = values.runner;
  if ('model' in values) patch.model = values.model;
  if ('reasoning-effort' in values) patch.reasoning_effort = values['reasoning-effort'];
  if ('timeout' in values) patch.timeout_sec = Number(values.timeout);
  const editing = ['set', 'reset'].includes(action);
  if (extra || (editing ? !Object.hasOwn(stageRoles, stage) : stage || !['accept', 'show'].includes(action))
      || (action === 'set') !== Boolean(Object.keys(patch).length)) {
    throw new Error('Use show | accept | set STAGE [--runner NAME] [--model ID] [--reasoning-effort LEVEL] [--timeout SEC] | reset STAGE [--host HOST]');
  }
  if (action === 'set') {
    const chosen = update(settings(cfg, stage, scope), patch);
    validateOptions(chosen.runner, stageRoles[stage], chosen);
    if (scope === 'hermes' && stageRoles[stage] === 'implement' && chosen.runner === 'antigravity') throw new Error('Hermes handles development without agy');
    (target.stages ??= {})[stage] = chosen;
  } else if (action === 'reset') {
    if (target.stages) delete target.stages[stage];
  } else if (action === 'accept') {
    target[scope ? 'confirmed' : 'stagePreferencesConfirmed'] = true;
  }
  const host = scope || currentHost();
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
