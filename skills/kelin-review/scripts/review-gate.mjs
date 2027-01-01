#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VALID_VERDICTS = new Set(['clean', 'findings']);
const OK_REVIEWER_STATES = new Set(['ok', 'pass', 'passed', 'clean', 'findings']);
const VALID_SEVERITIES = new Set(['P0', 'P1', 'P2', 'P3']);
const VALID_STATUSES = new Set(['open', 'fixed', 'dismissed', 'wontfix']);
const SEV_RANK = { P0: 0, P1: 1, P2: 2, P3: 3 };
const hasText = (v) => typeof v === 'string' && v.trim().length > 0;
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const ascii = (v) => String(v ?? '').replace(/[^\x20-\x7E]/g, ' ').replace(/[<>`]/g, "'").replace(/\s+/g, ' ').trim().slice(0, 120);

export async function judgeContest(data) {
  return (await import('./compete-judge.mjs')).judge(data);
}

export function validateReviewGate(spec) {
  const problems = [];
  const add = (code, detail) => problems.push({ code, detail: ascii(detail) });
  const openCounts = { p0: 0, p1: 0, p2: 0, p3: 0 };

  if (!isObj(spec)) {
    add('invalid-schema', 'review-gate must be a JSON object');
    return { ok: false, verdict: 'invalid', blocking: 0, openCounts, totalFindings: 0, reviewers: 0, problems };
  }
  if (Object.hasOwn(spec, 'version') && spec.version !== undefined && spec.version !== 1) add('invalid-version', 'version must be 1');
  if (typeof spec.verdict !== 'string' || !VALID_VERDICTS.has(spec.verdict)) add('invalid-verdict', 'verdict must be clean or findings');
  if (spec.intent !== undefined && spec.intent !== null && !hasText(spec.intent)) add('invalid-intent', 'intent must be a non-empty string');
  if (spec.checked !== undefined && (!Array.isArray(spec.checked) || spec.checked.some((x) => typeof x !== 'string'))) {
    add('invalid-checked', 'checked must be an array of strings');
  }
  if (spec.report !== undefined && spec.report !== null && !hasText(spec.report)) add('invalid-report', 'report must be a non-empty string or null');

  const reviewers = Array.isArray(spec.reviewers) ? spec.reviewers : [];
  if (!Array.isArray(spec.reviewers) || !reviewers.length) {
    add('missing-reviewers', 'reviewers must be a non-empty array');
  } else {
    const seen = new Set();
    for (const [idx, r] of reviewers.entries()) {
      if (!isObj(r)) { add('invalid-reviewer', `reviewers[${idx}]: must be an object`); continue; }
      const name = typeof r.name === 'string' ? r.name.trim() : '';
      const label = (name && ascii(name)) || `reviewers[${idx}]`;
      if (!name) add('invalid-reviewer', `reviewers[${idx}]: missing reviewer name`);
      else if (seen.has(name.toLowerCase())) add('duplicate-reviewer', `duplicate reviewer ${label}`);
      else seen.add(name.toLowerCase());
      if (typeof r.status !== 'string' || !OK_REVIEWER_STATES.has(r.status)) {
        add('reviewer-failed', `${label}: status ${ascii(r.status ?? 'missing')} is not passing`);
      }
      if (r.model !== undefined && r.model !== null && typeof r.model !== 'string') add('invalid-reviewer', `${label}: model must be string or null`);
    }
  }

  const findings = Array.isArray(spec.findings) ? spec.findings : [];
  let blocking = 0;
  let openTotal = 0;
  if (!Array.isArray(spec.findings)) {
    add('invalid-findings', 'findings must be an array');
  } else {
    const seenIds = new Set();
    for (const [idx, item] of findings.entries()) {
      if (!isObj(item)) { add('invalid-finding', `findings[${idx}]: must be an object`); continue; }
      let at = `findings[${idx}]`;
      if (item.id !== undefined && item.id !== null) {
        if (!hasText(item.id)) add('invalid-finding', `findings[${idx}]: id must be a non-empty string`);
        else {
          const id = item.id.trim();
          at = ascii(id) || at;
          if (seenIds.has(id)) add('duplicate-finding-id', `duplicate finding id ${at}`);
          seenIds.add(id);
        }
      }
      const sevOk = typeof item.severity === 'string' && VALID_SEVERITIES.has(item.severity);
      if (!sevOk) add('invalid-finding', `${at}: severity must be P0, P1, P2 or P3`);
      if (!hasText(item.summary)) add('invalid-finding', `${at}: summary must be a non-empty string`);
      const statusOk = typeof item.status === 'string' && VALID_STATUSES.has(item.status);
      if (!statusOk) add('invalid-finding', `${at}: status must be open, fixed, dismissed or wontfix`);
      if (item.line !== undefined && item.line !== null && (typeof item.line !== 'number' || !Number.isSafeInteger(item.line) || item.line < 1)) {
        add('invalid-finding', `${at}: line must be a positive integer`);
      }
      for (const field of ['file', 'trigger', 'impact', 'suggestion', 'resolution']) {
        if (item[field] !== undefined && item[field] !== null && typeof item[field] !== 'string') {
          add('invalid-finding', `${at}: ${field} must be string or null`);
        }
      }
      if (statusOk && item.status !== 'open' && !hasText(item.resolution)) {
        add('missing-resolution', `${at}: ${item.status} finding requires non-empty resolution`);
      }
      if (statusOk && item.status === 'open') {
        openTotal += 1;
        if (sevOk) {
          openCounts[item.severity.toLowerCase()] += 1;
          if (item.severity === 'P0' || item.severity === 'P1') {
            blocking += 1;
            add('blocking-finding', `${at}: unresolved ${item.severity} finding`);
          }
        }
      }
    }
  }

  if (spec.verdict === 'clean' && openTotal > 0) {
    add('verdict-findings-mismatch', `verdict is clean but ${openTotal} finding(s) remain open`);
  }

  const verdict = blocking > 0 ? 'blocked' : (problems.length ? 'invalid' : spec.verdict);
  return { ok: problems.length === 0, verdict, blocking, openCounts, totalFindings: findings.length, reviewers: reviewers.length, problems };
}

const fmtLoc = (item) => (hasText(item?.file) ? `\`${item.file.trim()}${item.line != null ? `:${item.line}` : ''}\`` : '');

export function renderReviewMarkdown(spec) {
  const res = validateReviewGate(spec);
  const { p0, p1, p2, p3 } = res.openCounts;
  const reviewers = Array.isArray(spec?.reviewers) ? spec.reviewers.filter(isObj) : [];
  const findings = Array.isArray(spec?.findings) ? spec.findings.filter(isObj) : [];
  const checked = Array.isArray(spec?.checked) ? spec.checked.filter(hasText) : [];
  const bySev = (a, b) => (SEV_RANK[a.severity] ?? 9) - (SEV_RANK[b.severity] ?? 9);
  const openList = findings.filter((f) => f.status === 'open').sort(bySev);
  const closedList = findings.filter((f) => f.status !== 'open').sort(bySev);

  const lines = [
    '# 审查报告',
    '',
    '> 由 `.kelin/review-gate.json` 自动渲染（门禁真源为 JSON，请勿手工改写裁决）。',
    '',
    '## 意图',
    hasText(spec?.intent) ? spec.intent.trim() : '未填写',
    '',
    '## 审查结论',
    `P0: ${p0} / P1: ${p1} / P2: ${p2} / P3: ${p3} —— 裁决：\`${spec?.verdict || 'invalid'}\`（${res.blocking > 0 ? '存在阻塞项，修完再交付' : '无阻塞，可放行'}）`,
    '',
    '## 审查者',
    ...(reviewers.length ? reviewers.map((r) => `- ${String(r.name || '').trim()}：${r.status}${hasText(r.model) ? `（${r.model.trim()}）` : ''}`) : ['- 无']),
    '',
    '## 未关闭发现',
  ];
  if (!openList.length) lines.push('- 无');
  else openList.forEach((f, i) => {
    const head = [`**[${f.severity}]**`, hasText(f.id) ? `\`${f.id.trim()}\`` : '', fmtLoc(f)].filter(Boolean).join(' ');
    lines.push(`${i + 1}. ${head} — ${String(f.summary || '').trim()}`);
    if (hasText(f.trigger)) lines.push(`   - 触发：${f.trigger.trim()}`);
    if (hasText(f.impact)) lines.push(`   - 后果：${f.impact.trim()}`);
    if (hasText(f.suggestion)) lines.push(`   - 建议：${f.suggestion.trim()}`);
  });
  lines.push('', '## 已闭环回顾');
  if (!closedList.length) lines.push('- 无');
  else closedList.forEach((f, i) => {
    const head = [`**[${f.severity} / ${f.status}]**`, hasText(f.id) ? `\`${f.id.trim()}\`` : '', fmtLoc(f)].filter(Boolean).join(' ');
    lines.push(`${i + 1}. ${head} — ${String(f.summary || '').trim()}`);
    if (hasText(f.resolution)) lines.push(`   - 闭环依据：${f.resolution.trim()}`);
  });
  lines.push('', '## 已检查且没问题', ...(checked.length ? checked.map((item) => `- ${item.trim()}`) : ['- 无']));
  return `${lines.join('\n')}\n`;
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(path.resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  const file = process.argv[2] || '.kelin/review-gate.json';
  if (file === '--help' || file === '-h') { console.error('Usage: node review-gate.mjs [FILE]'); process.exit(2); }
  if (!existsSync(file)) { console.error(`missing: ${file}`); process.exit(2); }
  let spec;
  try { spec = JSON.parse(readFileSync(file, 'utf8')); }
  catch (err) { console.error(`${file}: ${err.message}`); process.exit(2); }
  const checked = validateReviewGate(spec);
  console.log(JSON.stringify({ file, ...checked }, null, 2));
  process.exit(checked.ok ? 0 : 1);
}
