#!/usr/bin/env node
// kelin-delegate：把边界清楚的单次任务委托给 zcode / codex / antigravity CLI，带回结构化结果。
// 契约对标 oil-delegate：status SUCCESS|ERROR|NEEDS_ROLE_CHOICE(12)|USE_HOST(13)|DRY_RUN；
// 角色记忆存 ~/.kelin/delegate.json；读类角色强制只读沙箱；调用方负责验收。
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { checkWorkflow } from '../../kelin-plan/scripts/workflow.mjs';
import { queryJob, recoverable, releaseStopped, startJob, withForegroundWriter } from './agy-jobs.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  CODEX_DEFAULT_MODEL, CODEX_DEFAULT_REASONING_EFFORT, configPath, currentHost, defaultTimeout,
  loadConfig, resolveStage, saveConfig, validateOptions,
} from './stages.mjs';

export const RUNNERS = {
  zcode: { bin: 'zcode', session: false },
  codex: { bin: 'codex', session: true },
  antigravity: { bin: 'agy', session: true },
};
export const ROLES = { review: 'read', critique: 'read', diagnose: 'read', implement: 'write' };
export { CODEX_DEFAULT_MODEL, CODEX_DEFAULT_REASONING_EFFORT };

const VALUE_FLAGS = new Set(['--job', '--key', '--set-role', '--stage', '--host', '--runner', '--role', '--workspace', '--prompt', '--session', '--timeout', '--review-policy-ref', '--model', '--reasoning-effort']);
const BOOL_FLAGS = new Set(['--confirm-stopped', '--background', '--dry-run', '--scan', '--no-review-policy', '--allow-worktree-review-policy', '--help', '-h']);
const KNOWN_FLAGS = new Set([...VALUE_FLAGS, ...BOOL_FLAGS]);
const MAX_OUTPUT_CHARS = 12000;
const MAX_OUTPUT_TAIL_CHARS = 2000;
const MAX_STDERR_CHARS = 2000;
const MAX_REVIEW_POLICY_CHARS = 8000;

function clipPolicyText(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return { text: null, truncated: false };
  if (trimmed.length > MAX_REVIEW_POLICY_CHARS) {
    return { text: `${trimmed.slice(0, MAX_REVIEW_POLICY_CHARS)}\n...[REVIEW.md truncated]`, truncated: true };
  }
  return { text: trimmed, truncated: false };
}

function resolveGitBaseRef(gitRoot, explicitRef) {
  const candidates = explicitRef ? [explicitRef] : ['origin/main', 'origin/master', 'main', 'master'];
  for (const ref of candidates) {
    const check = spawnSync('git', ['-C', gitRoot, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { encoding: 'utf8' });
    if (check.status === 0) return ref;
  }
  return null;
}

export function loadReviewPolicy(workspace, { ref = null, allowWorkingTree = false } = {}) {
  const gitTop = spawnSync('git', ['-C', workspace, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  const inGit = gitTop.status === 0 && Boolean(gitTop.stdout.trim());

  if (inGit && !allowWorkingTree) {
    const gitRoot = realpathSync(gitTop.stdout.trim());
    const wsReal = realpathSync(workspace);
    const relDir = path.relative(gitRoot, wsReal);
    const gitPolicyRel = (relDir ? path.join(relDir, 'REVIEW.md') : 'REVIEW.md').split(path.sep).join('/');
    const baseRef = resolveGitBaseRef(gitRoot, ref);
    const hasWorktreePolicy = existsSync(path.join(workspace, 'REVIEW.md'));
    if (!baseRef) {
      return {
        text: null,
        truncated: false,
        source: null,
        skipped: hasWorktreePolicy ? 'untrusted-worktree-policy' : null,
      };
    }
    const blob = spawnSync('git', ['-C', gitRoot, 'show', `${baseRef}:${gitPolicyRel}`], { encoding: 'utf8' });
    if (blob.status !== 0) {
      return {
        text: null,
        truncated: false,
        source: null,
        skipped: hasWorktreePolicy ? 'untrusted-worktree-policy' : null,
      };
    }
    const clipped = clipPolicyText(blob.stdout);
    if (!clipped.text) return { text: null, truncated: false, source: null, skipped: 'empty' };
    return { text: clipped.text, truncated: clipped.truncated, source: `git:${baseRef}`, skipped: null };
  }

  const policyPath = path.join(workspace, 'REVIEW.md');
  try {
    lstatSync(policyPath);
  } catch {
    return { text: null, truncated: false, source: null, skipped: null };
  }
  try {
    const wsReal = realpathSync(workspace);
    const targetReal = realpathSync(policyPath);
    if (targetReal !== wsReal && !targetReal.startsWith(`${wsReal}${path.sep}`)) {
      return { text: null, truncated: false, source: null, skipped: 'outside-workspace' };
    }
    if (!statSync(targetReal).isFile()) {
      return { text: null, truncated: false, source: null, skipped: 'not-a-file' };
    }
    const clipped = clipPolicyText(readFileSync(targetReal, 'utf8'));
    if (!clipped.text) return { text: null, truncated: false, source: null, skipped: 'empty' };
    return { text: clipped.text, truncated: clipped.truncated, source: 'worktree', skipped: null };
  } catch {
    return { text: null, truncated: false, source: null, skipped: 'unreadable' };
  }
}

export function attachReviewPolicy(prompt, policyText) {
  if (!prompt || !policyText) return prompt;
  return `${prompt}\n\n---\n# 仓库审查契约（REVIEW.md，按此口径判定阻断与免拦范围）\n${policyText}`;
}

export function resolveRole(role, config, explicitRunner) {
  if (explicitRunner) return { runner: explicitRunner, source: 'explicit' };
  const saved = config?.roles?.[role];
  if (saved === 'host') return { status: 'USE_HOST' };
  if (saved) return { runner: Array.isArray(saved) ? saved : [saved], source: 'role' };
  return { status: 'NEEDS_ROLE_CHOICE' };
}

export function sandboxFor(role, runner) {
  const mode = ROLES[role] ?? 'read';
  if (runner === 'codex') return mode === 'read' ? ['-s', 'read-only'] : ['-s', 'workspace-write'];
  if (runner === 'antigravity') return mode === 'read' ? ['--mode', 'plan'] : ['--mode', 'accept-edits'];
  return [];
}

export function parseCliArgs(argv) {
  const values = {};
  const flags = new Set();
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    const eq = token.indexOf('=');
    if (token.startsWith('--') && eq > 2) {
      values[token.slice(0, eq)] = token.slice(eq + 1);
      continue;
    }
    if (VALUE_FLAGS.has(token)) {
      const next = argv[i + 1];
      const nextEq = next ? next.indexOf('=') : -1;
      const nextFlag = nextEq > 2 ? next.slice(0, nextEq) : next;
      if (i + 1 >= argv.length || next === '--' || KNOWN_FLAGS.has(nextFlag)) {
        return { error: `missing value for ${token}` };
      }
      values[token] = next;
      i += 1;
      continue;
    }
    if (token.startsWith('--')) {
      flags.add(token);
      continue;
    }
    positional.push(token);
  }
  return { cmd: positional[0] ?? null, values, flags };
}

export function buildCodexArgs({
  workspace,
  prompt,
  session,
  role,
  outFile,
  model = CODEX_DEFAULT_MODEL,
  reasoningEffort = CODEX_DEFAULT_REASONING_EFFORT,
}) {
  const resolvedModel = model ?? CODEX_DEFAULT_MODEL;
  const resolvedEffort = reasoningEffort ?? CODEX_DEFAULT_REASONING_EFFORT;
  const args = [
    'exec',
    '--skip-git-repo-check',
    '-m', resolvedModel,
    '-c', `model_reasoning_effort="${resolvedEffort}"`,
    ...sandboxFor(role, 'codex'),
    '-C', workspace,
  ];
  if (session) args.push('resume', session);
  args.push('-o', outFile, '--json');
  if (prompt !== null && prompt !== undefined && prompt !== '') args.push('--', prompt);
  return args;
}

function clipStderr(raw) {
  const text = raw ?? '';
  if (text.length <= MAX_STDERR_CHARS) return text;
  return `${text.slice(0, 400)}\n...\n${text.slice(-(MAX_STDERR_CHARS - 405))}`;
}

function clipOutput(text) {
  if (text.length <= MAX_OUTPUT_CHARS + MAX_OUTPUT_TAIL_CHARS) return text;
  const omitted = text.length - MAX_OUTPUT_CHARS - MAX_OUTPUT_TAIL_CHARS;
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n...[omitted ${omitted} chars]...\n${text.slice(-MAX_OUTPUT_TAIL_CHARS)}`;
}

function stripLineHtmlComments(line, inComment) {
  let out = '';
  let i = 0;
  let state = inComment;
  while (i < line.length) {
    if (state) {
      const end = line.indexOf('-->', i);
      if (end < 0) return { text: out, inComment: true };
      state = false;
      i = end + 3;
      continue;
    }
    if (line[i] === '`') {
      let ticks = 1;
      while (i + ticks < line.length && line[i + ticks] === '`') ticks += 1;
      const delim = '`'.repeat(ticks);
      let close = line.indexOf(delim, i + ticks);
      while (close >= 0 && (line[close - 1] === '`' || line[close + ticks] === '`')) {
        close = line.indexOf(delim, close + 1);
      }
      if (close >= 0) {
        out += line.slice(i, close + ticks);
        i = close + ticks;
        continue;
      }
      out += delim;
      i += ticks;
      continue;
    }
    if (line.startsWith('<!--', i)) {
      const end = line.indexOf('-->', i + 4);
      if (end < 0) return { text: out, inComment: true };
      i = end + 3;
      continue;
    }
    out += line[i];
    i += 1;
  }
  return { text: out, inComment: false };
}

function stripHtmlCommentsOutsideCode(text) {
  const out = [];
  let fenceChar = '';
  let fenceLen = 0;
  let inComment = false;
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!inComment) {
      const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
      if (!fenceChar && fenceMatch) {
        fenceChar = fenceMatch[1][0];
        fenceLen = fenceMatch[1].length;
        out.push(rawLine);
        continue;
      }
      if (fenceChar) {
        const closeMatch = new RegExp(`^${fenceChar === '~' ? '~' : '`'}{${fenceLen},}\\s*$`);
        if (closeMatch.test(trimmed)) {
          fenceChar = '';
          fenceLen = 0;
        }
        out.push(rawLine);
        continue;
      }
    }
    const stripped = stripLineHtmlComments(rawLine, inComment);
    inComment = stripped.inComment;
    if (!inComment || stripped.text.trim()) out.push(stripped.text);
  }
  return out.join('\n');
}

export function extractVerdict(text) {
  const lines = stripHtmlCommentsOutsideCode(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return 'MISSING';
  let last = lines[lines.length - 1];
  if (/^(`{3,}|~{3,})$/.test(last) && lines.length >= 2) {
    last = lines[lines.length - 2];
  }
  return last === 'CLEAN' || last === 'FINDINGS' ? last : 'MISSING';
}

function spawnRunner(bin, args, { workspace, timeoutMs }) {
  const proc = spawnSync(bin, args, {
    cwd: workspace,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    proc,
    stdout: proc.stdout ?? '',
    stderr: clipStderr(proc.stderr),
    timedOut: proc.error?.code === 'ETIMEDOUT',
    signal: proc.signal ?? null,
    error: proc.error ? proc.error.message : undefined,
  };
}

function which(bin) {
  try { execFileSync('which', [bin], { stdio: ['ignore', 'pipe', 'ignore'] }); return true; } catch { return false; }
}

function runCodex({ workspace, prompt, session, role, timeoutMs, bin, model, reasoningEffort }) {
  const outFile = path.join(tmpdir(), `kelin-delegate-${process.pid}-${Date.now()}.md`);
  const args = buildCodexArgs({ workspace, prompt, session, role, outFile, model, reasoningEffort });
  const res = spawnRunner(bin, args, { workspace, timeoutMs });
  const sessionMatch = res.stdout.match(/"(?:session_id|thread_id|conversation_id)"\s*:\s*"([^"]+)"/);
  const text = existsSync(outFile) ? readFileSync(outFile, 'utf8').trim() : '';
  try { rmSync(outFile, { force: true }); } catch {}
  return { code: res.proc.status, session: sessionMatch?.[1] ?? null, text, stderr: res.stderr, timedOut: res.timedOut, signal: res.signal, error: res.error };
}

function runAntigravity({ workspace, prompt, session, role, timeoutSec, timeoutMs, bin, model, effort }) {
  const args = [];
  if (session) args.push('--conversation', session);
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  args.push(...sandboxFor(role, 'antigravity'), `-p=${prompt ?? ''}`, '--output-format', 'json', '--print-timeout', `${timeoutSec}s`);
  const res = spawnRunner(bin, args, { workspace, timeoutMs: timeoutMs + 30000 });
  let parsed;
  try { parsed = JSON.parse(res.stdout); } catch { /* diagnostics below */ }
  const text = typeof parsed?.response === 'string' ? parsed.response.trim() : '';
  const timedOut = res.timedOut || /^(?:\[agy\] print timeout|AGY_ERROR:.*(?:print_timeout|DEADLINE_EXCEEDED))/im.test(res.stderr);
  let error = res.error;
  if (timedOut) error = 'agy timeout';
  else if (/^AGY_ERROR:/m.test(res.stderr) || parsed?.error || parsed?.is_error || parsed?.ok === false || /^(?:error|failed)$/i.test(parsed?.status)) {
    error = 'agy reported failure';
  } else if (!text) error ||= 'agy returned empty or invalid JSON response';
  return { code: res.proc.status, session: parsed?.conversation_id ?? null, text, stderr: res.stderr, timedOut, signal: res.signal, error };
}

function runZcode({ workspace, prompt, bin, timeoutMs }) {
  const res = spawnRunner(bin, ['-p', prompt ?? ''], { workspace, timeoutMs });
  return { code: res.proc.status, session: null, text: res.stdout.slice(0, 16000), stderr: res.stderr, timedOut: res.timedOut, signal: res.signal, error: res.error };
}

async function main() {
  const parsed = parseCliArgs(process.argv.slice(2));
  const print = (payload) => {
    writeFileSync(1, JSON.stringify(payload, null, 2) + '\n');
    process.exit(payload.ok ? 0 : payload.status === 'NEEDS_ROLE_CHOICE' ? 12 : payload.status === 'USE_HOST' ? 13 : 1);
  };
  if (parsed.error) print({ ok: false, error: parsed.error });

  const { cmd, values, flags } = parsed;
  const flag = (name) => values[name] ?? null;
  if (cmd === 'config') {
    const cfg = loadConfig();
    const setRole = flag('--set-role');
    if (setRole) {
      const [role, value] = setRole.split('=');
      if (!ROLES[role]) print({ ok: false, error: `unknown role: ${role}` });
      if (!value) print({ ok: false, error: 'missing runner in --set-role role=<runner|host|a,b>' });
      cfg.roles[role] = value.includes(',') ? value.split(',') : value;
      saveConfig(cfg);
      print({ ok: true, action: 'set-role', role, value: cfg.roles[role], config: configPath });
    }
    print({ ok: true, action: 'show', config: configPath, roles: cfg.roles });
  }

  if (cmd === 'onboard' && flags.has('--scan')) {
    const detected = Object.entries(RUNNERS).filter(([, r]) => which(r.bin)).map(([name, r]) => ({ runner: name, bin: r.bin }));
    print({ ok: true, action: 'scan', detected, note: '已安装不等于已认证；未配置角色前 run --role 返回 NEEDS_ROLE_CHOICE' });
  }

  const usage = 'usage: delegate.mjs status [--job ID] | result --job ID | release --job ID --confirm-stopped | resume --job ID --confirm-stopped --prompt TEXT | run [--background] [--key ID] [--stage NAME] [--host HOST] [--runner <zcode|codex|antigravity>] [--role <review|critique|diagnose|implement>] [--workspace DIR] --prompt "..." [--session ID] [--timeout S] [--model M] [--reasoning-effort E] [--review-policy-ref REF] [--allow-worktree-review-policy] [--no-review-policy] [--dry-run] | config --set-role role=<runner|host|a,b> | onboard --scan';
  const workspace = path.resolve(flag('--workspace') ?? process.cwd());
  if (cmd === 'release') print(releaseStopped(workspace, flag('--job'), flags.has('--confirm-stopped') && !flags.has('--dry-run')));
  if (cmd === 'status' || cmd === 'result') print(queryJob(workspace, flag('--job'), cmd === 'result'));
  if (cmd !== 'run' && cmd !== 'resume') print({ ok: false, error: usage });
  const previous = cmd === 'resume' ? flag('--job') : null;
  const background = cmd === 'resume' || flags.has('--background');
  if (cmd === 'resume') {
    const old = recoverable(workspace, previous, flags.has('--confirm-stopped'), flag('--prompt'));
    for (const name of ['role', 'stage', 'runner', 'session', 'model', 'reasoning-effort', 'key']) {
      if (flag('--' + name) !== null) throw new Error('Cannot change job identity on resume');
    }
    Object.assign(values, { '--role': old.role, '--stage': old.stage, '--runner': 'antigravity',
      '--session': old.session_id, '--model': old.model, '--reasoning-effort': old.reasoning_effort,
      '--timeout': flag('--timeout') ?? old.timeout_sec });
  }

  const stage = flag('--stage');
  const host = currentHost(flag('--host'));
  const cfg = loadConfig();
  const overrides = {};
  if (flag('--runner') !== null) overrides.runner = flag('--runner');
  if (flag('--model') !== null) overrides.model = flag('--model');
  if (flag('--reasoning-effort') !== null) overrides.reasoning_effort = flag('--reasoning-effort');
  if (flag('--timeout') !== null) overrides.timeout_sec = Number(flag('--timeout'));
  const assignment = stage !== null ? resolveStage(cfg, stage, host, overrides) : null;
  const role = flag('--role') ?? assignment?.role ?? 'implement';
  if (assignment && assignment.role !== role) print({ ok: false, error: '--role conflicts with --stage' });
  const prompt = flag('--prompt');
  const session = flag('--session');
  const dryRun = flags.has('--dry-run');
  const noReviewPolicy = flags.has('--no-review-policy');
  const allowWorktreePolicy = flags.has('--allow-worktree-review-policy');
  const reviewPolicyRef = flag('--review-policy-ref');
  if (!Object.hasOwn(ROLES, role)) print({ ok: false, error: 'unknown role: ' + role });
  if (!existsSync(workspace)) print({ ok: false, error: 'workspace not found: ' + workspace });
  if (!prompt && !session) print({ ok: false, error: 'need --prompt or --session' });
  if (role === 'implement') {
    const gate = checkWorkflow(workspace);
    if (gate.error) print({ ok: false, status: 'PLAN_BLOCKED', error: gate.error });
  }
  const resolved = resolveRole(role, cfg, assignment?.runner ?? overrides.runner);
  if (resolved.status) print({ ok: false, status: resolved.status, role, candidates: [...Object.keys(RUNNERS), 'host'], hint: '保存偏好: delegate.mjs config --set-role ' + role + '=<runner|host|a,b>' });
  const [pick, ...rest] = Array.isArray(resolved.runner) ? resolved.runner : [resolved.runner];
  if (pick === 'host' || (host === 'hermes' && role === 'implement' && pick === 'antigravity')) {
    print({ ok: false, status: 'USE_HOST', role, stage, hint: role === 'critique' ? '请另开独立只读子代理复审。' : '由当前宿主执行。' });
  }
  if (background && pick !== 'antigravity') throw new Error('--background requires antigravity');
  if (background && !prompt?.trim()) throw new Error('A background job requires --prompt');
  const opts = assignment ?? overrides;
  validateOptions(pick, role, opts);
  const timeoutSec = opts.timeout_sec ?? defaultTimeout(pick, role);
  const timeoutMs = Math.trunc(timeoutSec * 1000);
  const model = opts.model ?? (pick === 'codex' ? CODEX_DEFAULT_MODEL : undefined);
  const effort = opts.reasoning_effort ?? (pick === 'codex' ? CODEX_DEFAULT_REASONING_EFFORT : undefined);
  const execution = { stage: stage ?? undefined, model, reasoning_effort: effort, timeout_sec: timeoutSec };
  if (pick === 'codex' && (!prompt || prompt === '-')) {
    print({ ok: false, error: 'codex requires a non-empty --prompt other than "-"' });
  }
  const bin = RUNNERS[pick].bin;
  if (!which(bin)) print({ ok: false, error: `runner not installed: ${bin} (${pick})` });

  const notes = [];
  if (pick === 'antigravity' && ROLES[role] === 'write') notes.push('agy 写模式用 --mode accept-edits：自动接受文件编辑，命令执行仍可能被无头权限拒绝');
  if (rest.length) notes.push(`本角色还配置了其他 runner：${rest.join(',')}；本次用第一个，会诊请分别 --runner 调用`);

  const isReview = role === 'review' || role === 'critique';
  let effectivePrompt = prompt;
  if (isReview && prompt) {
    effectivePrompt += '\n\n只拦真实 P0/P1，逐项给出可达触发条件、实际严重后果和可核验证据。只有 P2/P3 或未证实的推测时，记录后立即放行，不要求返工或再审。';
    effectivePrompt += '从第二轮起只核对未关闭项、补丁和直接回归，不重新扩范围。二审未收敛就交人决定，收敛时最多共四轮。';
  }
  let reviewPolicyInjected = false;
  let reviewPolicySource = null;
  if (isReview && !session && prompt && !noReviewPolicy) {
    const policy = loadReviewPolicy(workspace, { ref: reviewPolicyRef, allowWorkingTree: allowWorktreePolicy });
    if (policy.text) {
      effectivePrompt = attachReviewPolicy(effectivePrompt, policy.text);
      reviewPolicyInjected = true;
      reviewPolicySource = policy.source;
      notes.push(
        policy.truncated
          ? `已自动注入仓库 REVIEW.md（来源 ${policy.source}，超长已截断至 8000 字符）`
          : `已自动注入仓库 REVIEW.md 审查契约（来源 ${policy.source}）`,
      );
    } else if (policy.skipped === 'untrusted-worktree-policy') {
      notes.push('跳过待审工作区未合入基线的 REVIEW.md（防待审改动自改审查口径；确认可信时传 --allow-worktree-review-policy）');
    } else if (policy.skipped === 'outside-workspace') {
      notes.push('跳过 REVIEW.md：符号链接指向工作区外部，拒绝发送给外部模型');
    }
  }

  const policyInfo = isReview ? { review_policy_injected: reviewPolicyInjected, review_policy_source: reviewPolicySource } : {};
  if (dryRun) {
    print({
      ok: true,
      status: 'DRY_RUN',
      runner: pick,
      role,
      workspace,
      sandbox: sandboxFor(role, pick),
      ...execution,
      session: session ?? null,
      ...policyInfo,
      notes,
    });
  }

  if (background) {
    print(await startJob({ workspace, stage, role, prompt: effectivePrompt, session, model, effort,
      timeoutSec, previous, key: flag('--key') }));
  }
  const started = Date.now();
  const invoke = () => pick === 'codex'
    ? runCodex({ workspace, prompt: effectivePrompt, session, role, timeoutMs, bin, model, reasoningEffort: effort })
    : pick === 'antigravity'
      ? runAntigravity({ workspace, prompt: effectivePrompt, session, role, timeoutSec, timeoutMs, bin, model, effort })
      : runZcode({ workspace, prompt: effectivePrompt, bin, timeoutMs });

  const result = role === 'implement' ? withForegroundWriter(workspace, pick, invoke) : invoke();
  if (result.status === 'BUSY') print(result);

  let gitStatus = '';
  try { gitStatus = execFileSync('git', ['status', '--porcelain'], { cwd: workspace, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 10000 }).trim(); } catch { gitStatus = '(not a git repo)'; }

  const succeeded = result.code === 0 && !result.timedOut && !result.error;
  const reviewVerdict = role === 'review' ? (succeeded ? extractVerdict(result.text) : 'MISSING') : undefined;
  print({
    ok: succeeded && Boolean(result.text),
    status: succeeded ? 'SUCCESS' : 'ERROR',
    runner: pick,
    role,
    ...execution,
    ...policyInfo,
    ...(reviewVerdict !== undefined ? { verdict: reviewVerdict } : {}),
    session_id: result.session,
    resumable: RUNNERS[pick].session && Boolean(result.session),
    exit_code: result.code,
    timed_out: result.timedOut || undefined,
    signal: result.signal || undefined,
    error: result.error,
    ...(!succeeded && pick === 'antigravity' ? { hint: '先核对工作区改动和验证结果，保留已完成部分。确认旧任务停止后再续做，勿盲目重跑。' } : {}),
    elapsed_ms: Date.now() - started,
    workspace_dirty_after: gitStatus.slice(0, 800),
    response: clipOutput(result.text),
    stderr: result.stderr || undefined,
    notes,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try { await main(); } catch (error) {
    console.log(JSON.stringify({ ok: false, status: 'ERROR', error: error.message }));
    process.exitCode = 1;
  }
}
