#!/usr/bin/env node
import {
  existsSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  realpathSync, statSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
const BARE_TRUE_RE = /^disable-model-invocation:\s*true\s*$/;
const MACOS_SYS_LINKS = new Set(['/var', '/tmp', '/etc']);

export function redactSnapshotContent(input) {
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

function parseFrontmatter(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  if (lines[0] !== '---') return { data: {}, rawLines: [], body: String(text ?? '') };
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i] === '---') {
      end = i;
      break;
    }
  }
  if (end < 0) return { data: {}, rawLines: [], body: String(text ?? '') };
  const rawLines = lines.slice(1, end);
  const data = {};
  for (const line of rawLines) {
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (m) data[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
  return { data, rawLines, body: lines.slice(end + 1).join('\n') };
}

function hasSecretHit(text) {
  for (const rule of SECRET_RULES) {
    const re = new RegExp(rule.re.source, rule.re.flags);
    if (re.test(text)) return true;
  }
  return false;
}

function stripFences(body) {
  const out = [];
  let fenced = false;
  for (const line of String(body ?? '').split(/\r?\n/)) {
    if (/^\s*(?:`{3,}|~{3,})/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (!fenced) out.push(line);
  }
  return out;
}

function walkMarkdown(rootDir) {
  const out = [];
  const visit = (cur) => {
    for (const ent of readdirSync(cur).sort()) {
      if (ent === '.git' || ent === 'node_modules') continue;
      const full = path.join(cur, ent);
      const st = lstatSync(full, { throwIfNoEntry: false });
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) visit(full);
      else if (st.isFile() && ent.endsWith('.md')) out.push(full);
    }
  };
  visit(rootDir);
  return out;
}

function assertSafeSnapshotPath(filePath) {
  const abs = path.resolve(filePath);
  const parts = abs.split(path.sep).filter(Boolean);
  let cur = path.parse(abs).root;
  for (let i = 0; i < parts.length; i += 1) {
    cur = path.join(cur, parts[i]);
    const st = lstatSync(cur, { throwIfNoEntry: false });
    if (!st) break;
    if (st.isSymbolicLink()) {
      if (i < parts.length - 1 && process.platform === 'darwin' && MACOS_SYS_LINKS.has(cur)) continue;
      throw new Error(`refusing symlink snapshot path: ${cur}`);
    }
    if (i < parts.length - 1 && !st.isDirectory()) {
      throw new Error(`snapshot parent is not a directory: ${cur}`);
    }
    if (i === parts.length - 1 && st.isDirectory()) {
      throw new Error(`snapshot target is a directory: ${cur}`);
    }
  }
  return abs;
}

function extractLinkTargets(lines, fileDir, docsRoot, allRels) {
  const targets = [];
  const relSet = new Set(allRels);
  const byStem = new Map();
  for (const rel of allRels) {
    const noExt = rel.replace(/\.md$/, '');
    if (!byStem.has(noExt)) byStem.set(noExt, rel);
    const base = path.basename(noExt);
    if (!byStem.has(base)) byStem.set(base, rel);
  }
  for (const line of lines) {
    for (const m of line.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
      const raw = m[1].split('#')[0].trim();
      if (!raw || /^(?:https?:|mailto:|tel:)/i.test(raw)) continue;
      const abs = path.resolve(fileDir, raw);
      const rel = path.relative(docsRoot, abs).split(path.sep).join('/');
      if (relSet.has(rel)) targets.push(rel);
    }
    for (const m of line.matchAll(/\[\[([^\]]+)\]\]/g)) {
      const raw = m[1].split('|')[0].split('#')[0].trim().replace(/\.md$/, '');
      if (!raw) continue;
      const curRel = path.relative(docsRoot, fileDir).split(path.sep).join('/');
      const sameDir = curRel ? `${curRel}/${raw}` : raw;
      const hit = relSet.has(`${sameDir}.md`) ? `${sameDir}.md`
        : relSet.has(`${raw}.md`) ? `${raw}.md`
          : byStem.get(raw);
      if (hit) targets.push(hit);
    }
  }
  return targets;
}

function checkRelativeLinks(lines, fileDir, relLabel, findings) {
  for (const line of lines) {
    for (const m of line.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
      const raw = m[1].split('#')[0].trim();
      if (!raw || /^(?:https?:|mailto:|tel:)/i.test(raw)) continue;
      if (!existsSync(path.resolve(fileDir, raw))) {
        findings.push({ code: 'broken-link', severity: 'fail', detail: `${relLabel} -> ${raw}` });
      }
    }
  }
}

export function auditSkillsAndDocs({
  skillsDirs = [],
  docsDirs = [],
  maxDesc = 160,
  warnDesc = 120,
  maxLines = 220,
  maxNoteLines = 80,
  snapshot = '',
} = {}) {
  if (!skillsDirs.length && !docsDirs.length) {
    throw new Error('at least one --skills or --docs directory is required');
  }

  const findings = [];
  const skills = [];
  const snapshotEntries = [];
  const skippedSymlinks = [];

  for (const rawDir of skillsDirs) {
    const dir = path.resolve(rawDir);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) {
      throw new Error(`skills directory not found: ${dir}`);
    }
    for (const name of readdirSync(dir).sort()) {
      const skillDir = path.join(dir, name);
      const skillFile = path.join(skillDir, 'SKILL.md');
      const st = lstatSync(skillDir, { throwIfNoEntry: false });
      if (!st) continue;
      if (st.isSymbolicLink()) {
        skippedSymlinks.push(`${path.basename(dir)}/${name}`);
        continue;
      }
      if (!st.isDirectory() || !existsSync(skillFile)) continue;
      const raw = readFileSync(skillFile, 'utf8');
      const { data, rawLines, body } = parseFrontmatter(raw);
      const desc = data.description || '';
      const silent = rawLines.some((line) => BARE_TRUE_RE.test(line));
      const bodyLines = body.trim() ? body.trim().split(/\r?\n/).length : 0;
      const relLabel = `${path.basename(dir)}/${name}/SKILL.md`;
      skills.push({ name, path: relLabel, descChars: desc.length, bodyLines, silent });
      snapshotEntries.push({ label: relLabel, raw });

      if (data.name !== name) {
        findings.push({ code: 'name-mismatch', severity: 'fail', detail: `${relLabel}: ${data.name || 'missing'}` });
      }
      if (!desc) {
        findings.push({ code: 'missing-description', severity: 'fail', detail: relLabel });
      } else if (desc.length > maxDesc) {
        findings.push({ code: 'description-too-long', severity: 'fail', detail: `${relLabel}: ${desc.length} > ${maxDesc}` });
      } else if (desc.length > warnDesc) {
        findings.push({ code: 'description-warn', severity: 'warn', detail: `${relLabel}: ${desc.length} > ${warnDesc}` });
      }
      if (bodyLines > maxLines) {
        findings.push({ code: 'body-too-long', severity: 'warn', detail: `${relLabel}: ${bodyLines} > ${maxLines}` });
      }
      const unfenced = stripFences(body);
      const seenHeadings = new Set();
      for (const line of unfenced) {
        const h = /^#{1,3}\s+(.+)$/.exec(line);
        if (!h) continue;
        if (seenHeadings.has(h[1])) {
          findings.push({ code: 'duplicate-heading', severity: 'warn', detail: `${relLabel}: ${h[1]}` });
        }
        seenHeadings.add(h[1]);
      }
      checkRelativeLinks(unfenced, skillDir, relLabel, findings);
      if (hasSecretHit(raw)) {
        findings.push({ code: 'secret-hit', severity: 'fail', detail: `${relLabel}: possible credential` });
      }
    }
  }

  for (const rawDir of docsDirs) {
    const dir = path.resolve(rawDir);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) {
      throw new Error(`docs directory not found: ${dir}`);
    }
    const files = walkMarkdown(dir);
    const rels = files.map((f) => path.relative(dir, f).split(path.sep).join('/'));
    const adjacency = new Map();
    for (let i = 0; i < files.length; i += 1) {
      const f = files[i];
      const rel = rels[i];
      const relLabel = `${path.basename(dir)}/${rel}`;
      const raw = readFileSync(f, 'utf8');
      const lines = raw.split(/\r?\n/);
      const unfenced = stripFences(raw);
      snapshotEntries.push({ label: relLabel, raw });
      if (rel !== 'index.md' && lines.length > maxNoteLines) {
        findings.push({ code: 'note-too-long', severity: 'warn', detail: `${relLabel}: ${lines.length} > ${maxNoteLines}` });
      }
      checkRelativeLinks(unfenced, path.dirname(f), relLabel, findings);
      if (hasSecretHit(raw)) {
        findings.push({ code: 'secret-hit', severity: 'fail', detail: `${relLabel}: possible credential` });
      }
      adjacency.set(rel, extractLinkTargets(unfenced, path.dirname(f), dir, rels));
    }
    if (rels.includes('index.md')) {
      const visited = new Set(['index.md']);
      const queue = ['index.md'];
      while (queue.length) {
        const cur = queue.shift();
        for (const next of adjacency.get(cur) || []) {
          if (!visited.has(next)) {
            visited.add(next);
            queue.push(next);
          }
        }
      }
      for (const rel of rels) {
        if (!visited.has(rel)) {
          findings.push({ code: 'orphaned-note', severity: 'warn', detail: `${path.basename(dir)}/${rel}` });
        }
      }
    }
  }

  let snapshotRedactions = 0;
  let snapshotPath = null;
  if (snapshot) {
    snapshotPath = assertSafeSnapshotPath(snapshot);
    mkdirSync(path.dirname(snapshotPath), { recursive: true });
    const chunks = [];
    for (const entry of snapshotEntries) {
      const redacted = redactSnapshotContent(entry.raw);
      snapshotRedactions += redacted.count;
      chunks.push(`=== ${entry.label} ===\n${redacted.text.trimEnd()}\n`);
    }
    writeFileSync(snapshotPath, `${chunks.join('\n')}\n`, 'utf8');
  }

  const active = skills.filter((s) => !s.silent);
  const silent = skills.filter((s) => s.silent);
  const activeDescChars = active.reduce((sum, s) => sum + s.descChars, 0);
  const silentDescChars = silent.reduce((sum, s) => sum + s.descChars, 0);
  const topLongestDescriptions = [...skills]
    .sort((a, b) => b.descChars - a.descChars)
    .slice(0, 10)
    .map(({ name, path: p, descChars, silent: isSilent }) => ({ name, path: p, descChars, silent: isSilent }));
  const failCount = findings.filter((f) => f.severity === 'fail').length;

  return {
    ok: failCount === 0,
    totalSkills: skills.length,
    activeSkills: active.length,
    silentSkills: silent.length,
    activeDescChars,
    silentDescChars,
    totalDescChars: activeDescChars + silentDescChars,
    topLongestDescriptions,
    earlyExitRecommended: findings.length < 3 && skippedSymlinks.length === 0,
    skippedSymlinks,
    snapshotPath,
    snapshotFiles: snapshotPath ? snapshotEntries.length : 0,
    snapshotRedactions,
    findings,
  };
}

function parseNonNegInt(raw, flag, { min = 0 } = {}) {
  if (!/^\d+$/.test(String(raw ?? ''))) throw new Error(`${flag} must be an integer >= ${min}`);
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < min) throw new Error(`${flag} must be an integer >= ${min}`);
  return n;
}

function parseCli(argv) {
  const opts = { skillsDirs: [], docsDirs: [] };
  const take = (i, flag) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${flag} requires a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--skills') { opts.skillsDirs.push(take(i, arg)); i += 1; }
    else if (arg === '--docs') { opts.docsDirs.push(take(i, arg)); i += 1; }
    else if (arg === '--max-desc') { opts.maxDesc = parseNonNegInt(take(i, arg), arg, { min: 1 }); i += 1; }
    else if (arg === '--warn-desc') { opts.warnDesc = parseNonNegInt(take(i, arg), arg); i += 1; }
    else if (arg === '--max-lines') { opts.maxLines = parseNonNegInt(take(i, arg), arg, { min: 1 }); i += 1; }
    else if (arg === '--max-note-lines') { opts.maxNoteLines = parseNonNegInt(take(i, arg), arg, { min: 1 }); i += 1; }
    else if (arg === '--snapshot') { opts.snapshot = take(i, arg); i += 1; }
    else throw new Error(`unknown option: ${arg}`);
  }
  return opts;
}

const isMain = process.argv[1] && existsSync(process.argv[1]) && realpathSync(path.resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    const report = auditSkillsAndDocs(parseCli(process.argv.slice(2)));
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.ok ? 0 : 1);
  } catch (error) {
    console.error(JSON.stringify({ ok: false, error: error.message }));
    process.exit(2);
  }
}
