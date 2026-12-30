#!/usr/bin/env node
import {
  existsSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  realpathSync, statSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SECRET_KEY = 'api[_-]?key|app[_-]?secret|access[_-]?token|auth[_-]?token|secret|token|password|passwd';
const SECRET_KEY_EXPR = `(?:"(?:${SECRET_KEY})"|'(?:${SECRET_KEY})'|(?:${SECRET_KEY}))`;
const SECRET_RULES = [
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, replacer: () => '[REDACTED_SECRET]' },
  { re: /\bsk-[A-Za-z0-9_-]{16,}\b/g, replacer: () => '[REDACTED_SECRET]' },
  { re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, replacer: () => '[REDACTED_SECRET]' },
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, replacer: () => '[REDACTED_SECRET]' },
  { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replacer: () => '[REDACTED_SECRET]' },
  { re: /\bAIza[0-9A-Za-z_-]{20,}\b/g, replacer: () => '[REDACTED_SECRET]' },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, replacer: () => '[REDACTED_SECRET]' },
  { re: new RegExp(`(${SECRET_KEY_EXPR}\\s*[:=]\\s*)"(?:\\\\.|[^"\\\\]){8,}"`, 'gi'), replacer: (_m, prefix) => `${prefix}"[REDACTED_SECRET]"` },
  { re: new RegExp(`(${SECRET_KEY_EXPR}\\s*[:=]\\s*)'(?:\\\\.|[^'\\\\]){8,}'`, 'gi'), replacer: (_m, prefix) => `${prefix}'[REDACTED_SECRET]'` },
  { re: new RegExp(`(${SECRET_KEY_EXPR}\\s*[:=]\\s*)(?!["'])[^\\s"',;]{8,}`, 'gi'), replacer: (_m, prefix) => `${prefix}[REDACTED_SECRET]` },
  { re: /(authorization\s*[:=]\s*bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, replacer: (_m, prefix) => `${prefix}[REDACTED_SECRET]` },
];
const PII_PATTERNS = [
  /(?<!\d)1[3-9]\d{9}(?!\d)/g,
  /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g,
];
const SYSTEM_REMINDER_RE = /^<system-reminder>[\s\S]*?<\/system-reminder>$/i;
const MACOS_SYS_LINKS = new Set(['/var', '/tmp', '/etc']);

export function redactSensitive(input) {
  let text = String(input ?? '');
  let count = 0;
  for (const rule of SECRET_RULES) {
    const re = new RegExp(rule.re.source, rule.re.flags);
    text = text.replace(re, (...args) => {
      count += 1;
      return rule.replacer(...args);
    });
  }
  for (const base of PII_PATTERNS) {
    const re = new RegExp(base.source, base.flags);
    text = text.replace(re, () => {
      count += 1;
      return '[REDACTED_PII]';
    });
  }
  return { text, count };
}

function parseDateArg(raw, flag) {
  const m = DATE_RE.exec(raw || '');
  if (!m) throw new Error(`${flag} must be YYYY-MM-DD`);
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    throw new Error(`${flag} is not a valid calendar date: ${raw}`);
  }
  return raw;
}

function normalizePath(p) {
  let cur = path.resolve(String(p));
  const suffix = [];
  while (true) {
    if (existsSync(cur)) {
      try {
        const real = realpathSync(cur);
        return suffix.length ? path.join(real, ...suffix.reverse()) : real;
      } catch {
        break;
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    suffix.push(path.basename(cur));
    cur = parent;
  }
  return path.resolve(String(p));
}

export function matchesWorkspace(detected, target, { allowUnscoped = false } = {}) {
  const list = (Array.isArray(detected) ? detected : [detected])
    .filter((entry) => typeof entry === 'string' && entry.trim());
  if (!list.length) return { match: Boolean(allowUnscoped), reason: allowUnscoped ? 'unscoped-allowed' : 'missing-workspace' };
  const normTarget = normalizePath(target);
  const inside = (cand) => {
    const normCand = normalizePath(cand);
    return normCand === normTarget || normCand.startsWith(`${normTarget}${path.sep}`);
  };
  const unique = [...new Set(list.map((entry) => normalizePath(entry)))];
  const matched = unique.filter((entry) => inside(entry));
  if (matched.length === unique.length) return { match: true, reason: 'matched' };
  if (matched.length > 0) return { match: false, reason: 'mixed-workspace' };
  return { match: false, reason: 'other-workspace' };
}

function extractTextBlocks(content) {
  if (typeof content === 'string') return [content];
  if (!Array.isArray(content)) return [];
  const out = [];
  for (const item of content) {
    if (typeof item === 'string') {
      out.push(item);
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    if ((item.type === 'text' || item.type === 'input_text' || item.type === 'output_text') && typeof item.text === 'string') {
      out.push(item.text);
    }
  }
  return out;
}

function addWorkspace(set, value) {
  if (typeof value === 'string' && value.trim()) set.add(value.trim());
}

function truncateText(text, limit) {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

export function parseTranscriptLines(rawText, {
  userChars = 2400,
  assistantChars = 600,
  minChars = 12,
} = {}) {
  const messages = [];
  const fallbackEvents = [];
  const workspaces = new Set();
  let redactions = 0;

  const pushMsg = (target, role, raw) => {
    const cleaned = String(raw ?? '').trim();
    if (!cleaned || SYSTEM_REMINDER_RE.test(cleaned)) return;
    const stripped = cleaned.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '').trim();
    if (!stripped) return;
    const redacted = redactSensitive(stripped);
    redactions += redacted.count;
    if (redacted.text.length < minChars) return;
    const limit = role === 'USER' ? userChars : assistantChars;
    target.push(`[${role}]: ${truncateText(redacted.text, limit)}`);
  };

  for (const line of String(rawText ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== 'object') continue;

    addWorkspace(workspaces, obj.cwd);
    addWorkspace(workspaces, obj.workspace);
    if (Array.isArray(obj.workspacePaths)) {
      for (const wp of obj.workspacePaths) addWorkspace(workspaces, wp);
    }

    if (obj.type === 'USER_INPUT' && typeof obj.content === 'string') {
      pushMsg(messages, 'USER', obj.content);
      continue;
    }
    if (obj.type === 'PLANNER_RESPONSE' && typeof obj.content === 'string') {
      pushMsg(messages, 'ASSISTANT', obj.content);
      continue;
    }
    if (obj.type === 'session_meta' && obj.payload && typeof obj.payload === 'object') {
      addWorkspace(workspaces, obj.payload.cwd);
      continue;
    }
    if (obj.type === 'response_item' && obj.payload?.type === 'message') {
      const role = obj.payload.role;
      if (role !== 'user' && role !== 'assistant') continue;
      for (const txt of extractTextBlocks(obj.payload.content)) {
        pushMsg(messages, role === 'user' ? 'USER' : 'ASSISTANT', txt);
      }
      continue;
    }
    if (obj.type === 'event_msg' && obj.payload && typeof obj.payload === 'object') {
      if (obj.payload.type === 'user_message' && typeof obj.payload.message === 'string') {
        pushMsg(fallbackEvents, 'USER', obj.payload.message);
      } else if (obj.payload.type === 'agent_message' && typeof obj.payload.message === 'string') {
        pushMsg(fallbackEvents, 'ASSISTANT', obj.payload.message);
      }
      continue;
    }
    if ((obj.type === 'user' && !obj.isMeta) || obj.type === 'assistant') {
      const msg = obj.message;
      if (!msg || typeof msg !== 'object') continue;
      for (const txt of extractTextBlocks(msg.content)) {
        pushMsg(messages, obj.type === 'user' ? 'USER' : 'ASSISTANT', txt);
      }
    }
  }

  return {
    messages: messages.length ? messages : fallbackEvents,
    workspaces: [...workspaces],
    redactions,
  };
}

function assertSafeOutDir(outDir) {
  const abs = path.resolve(outDir);
  const parts = abs.split(path.sep).filter(Boolean);
  let cur = path.parse(abs).root;
  for (const seg of parts) {
    cur = path.join(cur, seg);
    const st = lstatSync(cur, { throwIfNoEntry: false });
    if (!st) break;
    if (st.isSymbolicLink()) {
      if (process.platform === 'darwin' && MACOS_SYS_LINKS.has(cur)) continue;
      throw new Error(`refusing symlink output path: ${cur}`);
    }
    if (!st.isDirectory()) throw new Error(`output path ancestor is not a directory: ${cur}`);
  }
  return abs;
}

function collectJsonlFiles(dir) {
  const out = [];
  const visit = (cur) => {
    for (const ent of readdirSync(cur)) {
      const full = path.join(cur, ent);
      const st = lstatSync(full, { throwIfNoEntry: false });
      if (!st) continue;
      if (st.isSymbolicLink()) {
        out.push({ file: full, symlink: true });
        continue;
      }
      if (st.isDirectory()) visit(full);
      else if (st.isFile() && ent.endsWith('.jsonl')) out.push({ file: full, symlink: false });
    }
  };
  visit(dir);
  return out;
}

function formatLocalDate(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function mineHistory({
  dir = '',
  files = [],
  out = '',
  workspace = '',
  allowUnscoped = false,
  from = '',
  to = '',
  minSize = 200,
  minChars = 12,
  userChars = 2400,
  assistantChars = 600,
  batches = 1,
} = {}) {
  if (!dir && (!Array.isArray(files) || !files.length)) {
    throw new Error('explicit --dir or --files is required');
  }
  if (from) parseDateArg(from, '--from');
  if (to) parseDateArg(to, '--to');
  if (!Number.isInteger(batches) || batches < 1 || batches > 10) {
    throw new Error('--batches must be an integer between 1 and 10');
  }

  const candidates = [];
  if (dir) {
    if (!existsSync(dir)) throw new Error(`directory not found: ${dir}`);
    const dirStat = lstatSync(dir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new Error(`--dir must be a real directory: ${dir}`);
    }
    candidates.push(...collectJsonlFiles(path.resolve(dir)));
  }
  for (const rawFile of files) {
    const abs = path.resolve(rawFile);
    const st = lstatSync(abs, { throwIfNoEntry: false });
    if (!st) throw new Error(`file not found: ${abs}`);
    candidates.push({ file: abs, symlink: st.isSymbolicLink() });
  }

  const stats = {
    filesScanned: 0,
    exported: 0,
    skippedUnscoped: 0,
    skippedMixed: 0,
    skippedWorkspace: 0,
    skippedDate: 0,
    skippedSize: 0,
    skippedSymlink: 0,
    redactions: 0,
  };
  const selected = [];
  const seen = new Set();

  for (const item of candidates) {
    if (seen.has(item.file)) continue;
    seen.add(item.file);
    if (item.symlink) {
      stats.skippedSymlink += 1;
      continue;
    }
    const st = statSync(item.file);
    stats.filesScanned += 1;
    if (st.size < minSize) {
      stats.skippedSize += 1;
      continue;
    }
    if (from || to) {
      const mday = formatLocalDate(st.mtimeMs);
      if ((from && mday < from) || (to && mday > to)) {
        stats.skippedDate += 1;
        continue;
      }
    }
    const parsed = parseTranscriptLines(readFileSync(item.file, 'utf8'), { userChars, assistantChars, minChars });
    if (workspace) {
      const ws = matchesWorkspace(parsed.workspaces, workspace, { allowUnscoped });
      if (!ws.match) {
        if (ws.reason === 'missing-workspace') stats.skippedUnscoped += 1;
        else if (ws.reason === 'mixed-workspace') stats.skippedMixed += 1;
        else stats.skippedWorkspace += 1;
        continue;
      }
    }
    if (!parsed.messages.length) {
      stats.skippedSize += 1;
      continue;
    }
    stats.redactions += parsed.redactions;
    selected.push({ file: item.file, mtimeMs: st.mtimeMs, messages: parsed.messages });
  }

  selected.sort((a, b) => b.mtimeMs - a.mtimeMs);
  stats.exported = selected.length;
  const outFiles = [];
  const batchFiles = [];

  if (out) {
    const safeOut = assertSafeOutDir(out);
    if (existsSync(safeOut) && readdirSync(safeOut).length > 0) {
      throw new Error(`output directory must be empty to prevent stale files: ${safeOut}`);
    }
    mkdirSync(safeOut, { recursive: true, mode: 0o700 });
    for (let i = 0; i < selected.length; i += 1) {
      const stem = path.basename(selected[i].file, '.jsonl').replace(/[^A-Za-z0-9._-]/g, '_');
      const target = path.join(safeOut, `${String(i).padStart(3, '0')}_${stem}.txt`);
      writeFileSync(target, `${selected[i].messages.join('\n\n')}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      outFiles.push(target);
    }
    if (outFiles.length) {
      const batchDir = path.join(safeOut, 'batches');
      mkdirSync(batchDir, { mode: 0o700 });
      const perBatch = Math.ceil(outFiles.length / batches);
      for (let b = 0; b < batches; b += 1) {
        const slice = outFiles.slice(b * perBatch, (b + 1) * perBatch);
        if (!slice.length) continue;
        const manifest = path.join(batchDir, `batch_${b}.txt`);
        writeFileSync(manifest, `${slice.join('\n')}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
        batchFiles.push(manifest);
      }
    }
  }

  return { ok: true, ...stats, outDir: out ? path.resolve(out) : null, batches: batchFiles.length, batchFiles, outFiles };
}

function parseNonNegInt(raw, flag, { min = 0 } = {}) {
  if (!/^\d+$/.test(String(raw ?? ''))) throw new Error(`${flag} must be an integer >= ${min}`);
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < min) throw new Error(`${flag} must be an integer >= ${min}`);
  return n;
}

function parseCli(argv) {
  const opts = { files: [], allowUnscoped: false };
  const take = (i, flag) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${flag} requires a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dir') { opts.dir = take(i, arg); i += 1; }
    else if (arg === '--files') { opts.files.push(...take(i, arg).split(',').map((s) => s.trim()).filter(Boolean)); i += 1; }
    else if (arg === '--out') { opts.out = take(i, arg); i += 1; }
    else if (arg === '--workspace') { opts.workspace = take(i, arg); i += 1; }
    else if (arg === '--from') { opts.from = take(i, arg); i += 1; }
    else if (arg === '--to') { opts.to = take(i, arg); i += 1; }
    else if (arg === '--min-size') { opts.minSize = parseNonNegInt(take(i, arg), arg); i += 1; }
    else if (arg === '--min-chars') { opts.minChars = parseNonNegInt(take(i, arg), arg); i += 1; }
    else if (arg === '--user-chars') { opts.userChars = parseNonNegInt(take(i, arg), arg, { min: 1 }); i += 1; }
    else if (arg === '--assistant-chars') { opts.assistantChars = parseNonNegInt(take(i, arg), arg, { min: 1 }); i += 1; }
    else if (arg === '--batches') { opts.batches = parseNonNegInt(take(i, arg), arg, { min: 1 }); i += 1; }
    else if (arg === '--allow-unscoped') opts.allowUnscoped = true;
    else if (arg === '--json') opts.json = true;
    else throw new Error(`unknown option: ${arg}`);
  }
  return opts;
}

const isMain = process.argv[1] && existsSync(process.argv[1]) && realpathSync(path.resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    const opts = parseCli(process.argv.slice(2));
    const result = mineHistory(opts);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(JSON.stringify({ ok: false, error: error.message }));
    process.exit(2);
  }
}
