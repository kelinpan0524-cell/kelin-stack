import { spawnSync } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { existsSync, readFileSync } from 'node:fs';
import net from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';

export const T3_RUNNERS = ['codex', 'antigravity', 'hermes', 'pi'];
export const DEFAULT_WAKE_TIMEOUT_SEC = 45;
export const MAX_WAKE_TIMEOUT_SEC = 120;

export function resolveT3Model(runner, explicitModel, baseDir) {
  if (typeof explicitModel === 'string' && explicitModel.trim()) return explicitModel.trim();
  const root = baseDir || process.env.T3CODE_HOME || path.join(homedir(), '.t3');
  const cacheFile = path.join(root, 'caches', `${runner}.json`);
  if (!existsSync(cacheFile)) return null;
  const hidden = new Set();
  const settingsFile = path.join(root, 'userdata', 'settings.json');
  if (existsSync(settingsFile)) {
    try {
      const s = JSON.parse(readFileSync(settingsFile, 'utf8'));
      const list = s?.providerModelPreferences?.[runner]?.hiddenModels;
      if (Array.isArray(list)) for (const slug of list) if (typeof slug === 'string') hidden.add(slug);
    } catch {
      hidden.clear();
    }
  }
  try {
    const raw = JSON.parse(readFileSync(cacheFile, 'utf8'));
    const prov = raw?.provider ?? raw;
    const models = Array.isArray(prov?.models) ? prov.models : [];
    const visible = models.filter((m) => typeof m?.slug === 'string' && !hidden.has(m.slug));
    const chosen = visible.find((m) => m?.isDefault) ?? visible[0];
    return chosen?.slug?.trim() || null;
  } catch {
    return null;
  }
}

const PRIVATE_HOSTNAME_SUFFIXES = ['.ts.net', '.local', '.lan'];

function parseIpv4(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return null;
  return nums;
}

export function isPrivateOrTailnetIp(rawIp) {
  const ip = String(rawIp || '').trim().replace(/^\[|\]$/g, '');
  const version = net.isIP(ip);
  if (version === 4) {
    const octets = parseIpv4(ip);
    if (!octets) return false;
    const [a, b] = octets;
    if (a === 127) return true;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (version === 6) {
    const low = ip.toLowerCase();
    if (low === '::1') return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(low);
    if (mapped) return isPrivateOrTailnetIp(mapped[1]);
    const firstHextet = low.split(':')[0];
    if (/^[0-9a-f]{1,4}$/.test(firstHextet)) {
      const value = parseInt(firstHextet, 16);
      if ((value & 0xfe00) === 0xfc00) return true;
    }
    return false;
  }
  return false;
}

export function validateWakeUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('Invalid wakeUrl: must be a non-empty http(s) URL');
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid wakeUrl: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported wakeUrl protocol: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('wakeUrl must not embed credentials');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) throw new Error('wakeUrl missing hostname');
  const ipKind = net.isIP(host);
  if (ipKind) {
    if (!isPrivateOrTailnetIp(host)) {
      throw new Error(`wakeUrl IP is outside loopback/private/tailnet ranges: ${host}`);
    }
  } else {
    const allowedHost = host === 'localhost'
      || PRIVATE_HOSTNAME_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length);
    if (!allowedHost) {
      throw new Error(`wakeUrl hostname must be localhost or end with .ts.net/.local/.lan: ${host}`);
    }
  }
  const sanitizedUrl = `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  return { url: parsed.toString(), host, isLiteralIp: ipKind !== 0, sanitizedUrl };
}

export function resolveMachineEntry(machineName, cfg) {
  const machines = cfg?.machines;
  if (!machines || typeof machines !== 'object' || Array.isArray(machines) || !Object.hasOwn(machines, machineName)) {
    return { ok: false, error: `Unknown machine "${machineName}": configure machines.${machineName} in delegate.json` };
  }
  const entry = machines[machineName];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return { ok: false, error: `Invalid machines.${machineName} config in delegate.json` };
  }
  if (entry.environmentId !== undefined && (typeof entry.environmentId !== 'string' || !entry.environmentId.trim())) {
    return { ok: false, error: `Invalid machines.${machineName}.environmentId` };
  }
  if (entry.baseDir !== undefined && (typeof entry.baseDir !== 'string' || !entry.baseDir.trim())) {
    return { ok: false, error: `Invalid machines.${machineName}.baseDir` };
  }
  let wake = null;
  if (entry.wakeUrl !== undefined) {
    try {
      wake = validateWakeUrl(entry.wakeUrl);
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }
  let wakeTimeoutSec = DEFAULT_WAKE_TIMEOUT_SEC;
  if (entry.wakeTimeoutSec !== undefined) {
    const n = Number(entry.wakeTimeoutSec);
    if (!Number.isFinite(n) || n < 1 || n > MAX_WAKE_TIMEOUT_SEC) {
      return { ok: false, error: `Invalid machines.${machineName}.wakeTimeoutSec (expected 1..${MAX_WAKE_TIMEOUT_SEC})` };
    }
    wakeTimeoutSec = n;
  }
  return {
    ok: true,
    machine: machineName,
    environmentId: entry.environmentId?.trim() || null,
    local: entry.local === true,
    baseDir: entry.baseDir?.trim() || null,
    wake,
    wakeTimeoutSec,
  };
}

export async function wakeMachine(resolved, { lookupFn = lookup, fetchFn = fetch } = {}) {
  if (!resolved.wake) return { ok: true, woke: false };
  const { url, host, isLiteralIp, sanitizedUrl } = resolved.wake;
  if (!isLiteralIp) {
    let records;
    try {
      records = await lookupFn(host, { all: true });
    } catch (error) {
      return { ok: false, error: `Failed to resolve wake host ${host}: ${error.message}` };
    }
    if (!Array.isArray(records) || records.length === 0) {
      return { ok: false, error: `Wake host ${host} resolved to no IP addresses` };
    }
    for (const rec of records) {
      if (!isPrivateOrTailnetIp(rec?.address)) {
        return { ok: false, error: `Refused wakeUrl ${sanitizedUrl}: resolved IP ${rec?.address} is not loopback/private/tailnet` };
      }
    }
  }
  let res;
  try {
    res = await fetchFn(url, {
      method: 'POST',
      redirect: 'error',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(Math.trunc(resolved.wakeTimeoutSec * 1000)),
    });
  } catch (error) {
    return { ok: false, error: `Failed to wake machine "${resolved.machine}" via ${sanitizedUrl}: ${error.message}` };
  }
  if (!res.ok) {
    return { ok: false, error: `Wake endpoint ${sanitizedUrl} returned HTTP ${res.status}` };
  }
  let text;
  try {
    text = await res.text();
  } catch (error) {
    return { ok: false, error: `Failed to read wake response from ${sanitizedUrl}: ${error.message}` };
  }
  if (text.trim()) {
    let payload = null;
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
    if (payload && typeof payload === 'object' && (payload.ok === false || payload.awake === false)) {
      return { ok: false, error: `Machine "${resolved.machine}" did not wake: ${payload.error || 'awake=false'}` };
    }
  }
  return { ok: true, woke: true, wake_url: sanitizedUrl };
}

export function buildT3Args({ workspace, runner, session, model, effort, baseDir }) {
  const baseArgs = baseDir ? ['--base-dir', baseDir] : [];
  if (session) {
    return ['thread', 'send', ...baseArgs, session, '--wait', '--json', '-'];
  }
  const resolvedModel = resolveT3Model(runner, model, baseDir);
  if (!resolvedModel) {
    throw new Error(`t3 thread start requires --model alongside --provider ${runner}; pass --model <slug> or refresh T3 provider cache`);
  }
  const args = ['thread', 'start', ...baseArgs, '--provider', runner, '--model', resolvedModel];
  if (effort && runner === 'codex') args.push('--option', `reasoningEffort=${effort}`);
  else if (effort && runner === 'hermes') args.push('--option', `reasoning_effort=${effort}`);
  args.push('--wait', '--json', workspace, '-');
  return args;
}

function clipText(raw, limit = 2000) {
  const text = raw ?? '';
  if (text.length <= limit) return text;
  return `${text.slice(0, 400)}\n...\n${text.slice(-(limit - 405))}`;
}

export function runT3({ workspace, prompt, session, runner, timeoutMs, bin = 't3', model, effort, baseDir }) {
  const args = buildT3Args({ workspace, runner, session, model, effort, baseDir });
  const proc = spawnSync(bin, args, {
    cwd: workspace,
    input: prompt ?? '',
    stdio: ['pipe', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
  const stdout = proc.stdout ?? '';
  const stderr = clipText(proc.stderr);
  const timedOut = proc.error?.code === 'ETIMEDOUT';
  const signal = proc.signal ?? null;
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    parsed = null;
  }
  const text = typeof parsed?.reply === 'string' ? parsed.reply.trim() : '';
  const threadId = typeof parsed?.threadId === 'string' && parsed.threadId.trim() ? parsed.threadId.trim() : (session ?? null);
  let error = proc.error ? proc.error.message : undefined;
  if (timedOut) error = 't3 timeout';
  else if (parsed && parsed.status !== 'completed') {
    const statusLabel = typeof parsed.status === 'string' && parsed.status.trim() ? parsed.status : 'missing-status';
    error = parsed.error ? `t3 thread ${statusLabel}: ${parsed.error}` : `t3 thread ${statusLabel}`;
  } else if (parsed?.error) {
    error = `t3 error: ${parsed.error}`;
  } else if (proc.status !== 0) {
    error ||= stderr.trim() || `t3 exited with code ${proc.status}`;
  } else if (!parsed || !text) {
    error ||= 't3 returned empty or invalid JSON response';
  }
  return { code: proc.status, session: threadId, text, stderr, timedOut, signal, error };
}
