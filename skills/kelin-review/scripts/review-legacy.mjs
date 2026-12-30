const OK_REVIEWER_STATES = new Set(['ok', 'pass', 'passed', 'clean', 'findings']);
const VALID_FM_VERDICTS = new Set(['clean', 'findings']);
const FAILED_FM_VERDICTS = new Set(['failed', 'fail', 'error', 'timeout']);
const FAILURE_DECLARATION_RE = /^\s*#{0,6}\s*(审查失败|review\s+failure)\s*[:：]/im;
const EXPLICIT_TABLE_CELL_RE = /^\|.*\|\s*(?:已修复|已解决|已关闭|fixed|resolved|closed|wontfix|dismissed)\s*\|/i;
const EXPLICIT_STATUS_FIELD_RE = /(?:^|[\s|;；,，(（\[【])(?:状态|status)\s*[:：]\s*(?:已修复|已解决|已关闭|fixed|resolved|closed|wontfix|dismissed)(?=$|[\s|;；,，)）\]】.。])/i;
const LEADING_TAG_RE = /^(?:[-*+]|\d+\.)\s*(?:\[|【)\s*(?:已修复|已解决|已关闭|fixed|resolved|closed|wontfix|dismissed)\s*(?:\]|】)(?:\s|$|:|：)/i;

const stripLineHtmlComments = (line, inComment) => {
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
      while (close >= 0 && (line[close - 1] === '`' || line[close + ticks] === '`')) close = line.indexOf(delim, close + 1);
      if (close >= 0) { out += line.slice(i, close + ticks); i = close + ticks; continue; }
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
    out += line[i++];
  }
  return { text: out, inComment: false };
};

const stripMarkdownComments = (text, { dropFenced = false } = {}) => {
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
        out.push(dropFenced ? '' : rawLine);
        continue;
      }
      if (fenceChar) {
        if (new RegExp(`^${fenceChar === '~' ? '~' : '`'}{${fenceLen},}\\s*$`).test(trimmed)) { fenceChar = ''; fenceLen = 0; }
        out.push(dropFenced ? '' : rawLine);
        continue;
      }
    }
    const stripped = stripLineHtmlComments(rawLine, inComment);
    inComment = stripped.inComment;
    out.push(!inComment || stripped.text.trim() ? stripped.text : '');
  }
  return out.join('\n');
};

const parseFrontmatter = (text) => {
  const raw = String(text || '').replace(/^\uFEFF/, '');
  const lines = raw.split(/\r?\n/);
  if (!/^---[ \t]*$/.test(lines[0] || '')) return { present: false, verdict: null, failedReviewers: [], countsInvalid: false, hasOpenCounts: false, body: raw };
  const closeIdx = lines.findIndex((line, i) => i > 0 && /^(---|\.\.\.)[ \t]*$/.test(line));
  if (closeIdx < 0) return { present: false, verdict: null, failedReviewers: [], countsInvalid: false, hasOpenCounts: false, body: raw };

  let verdict = null;
  const failedReviewers = [];
  let blockKey = '';
  let countsInvalid = false;
  let hasOpenCounts = false;
  const seenCounts = new Set();
  const checkReviewer = (name, rawStatus) => {
    const status = rawStatus.replace(/^['"]|['"]$/g, '').trim().toLowerCase();
    if (!OK_REVIEWER_STATES.has(status)) failedReviewers.push(`${name.trim()}:${status || 'empty'}`);
  };
  const fmLines = lines.slice(1, closeIdx);
  let rootIndent = Infinity;
  for (const line of fmLines) {
    const t = line.trim();
    if (t && !t.startsWith('#')) rootIndent = Math.min(rootIndent, /^[ \t]*/.exec(line)[0].length);
  }
  for (const line of fmLines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = /^[ \t]*/.exec(line)[0].length;
    if (indent > rootIndent || (blockKey && /^-\s/.test(trimmed))) {
      if (blockKey === 'reviewers') {
        const pair = /^(?:-\s*)?([^:#\s][^:#]*?)\s*:\s*(.*)$/.exec(trimmed);
        if (pair) checkReviewer(pair[1], pair[2].replace(/\s+#.*$/, ''));
      } else if (blockKey === 'failed_reviewers') {
        const item = /^-\s*(.+?)\s*$/.exec(trimmed);
        const val = item ? item[1].replace(/\s+#.*$/, '').replace(/^['"]|['"]$/g, '').trim() : '';
        if (val && !/^(none|null|false)$/i.test(val)) failedReviewers.push(val);
      }
      continue;
    }
    blockKey = '';
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    if (key === 'open_p0' || key === 'open_p1') {
      const rawCount = kv[2].replace(/(?:^|\s+)#.*$/, '').trim();
      const parsed = /^(0|[1-9]\d*)$/.test(rawCount) ? Number(rawCount) : NaN;
      if (seenCounts.has(key) || !Number.isSafeInteger(parsed)) countsInvalid = true;
      else if (parsed > 0) hasOpenCounts = true;
      seenCounts.add(key);
      continue;
    }
    const val = kv[2].replace(/\s+#.*$/, '').replace(/^['"]|['"]$/g, '').trim();
    if (key === 'verdict') verdict = val.toLowerCase();
    else if (key === 'reviewers') {
      if (!val) blockKey = 'reviewers';
      else if (val.startsWith('{') && val.endsWith('}')) {
        for (const entry of val.slice(1, -1).split(',')) {
          const pair = /^\s*([^:#\s][^:#]*?)\s*:\s*(.+?)\s*$/.exec(entry);
          if (pair) checkReviewer(pair[1], pair[2]);
        }
      }
    } else if (key === 'failed_reviewers') {
      if (!val) blockKey = 'failed_reviewers';
      else if (!/^(\[\s*\]|none|null|0|false)$/i.test(val)) failedReviewers.push(val);
    }
  }
  return { present: true, verdict, failedReviewers, countsInvalid, hasOpenCounts, body: lines.slice(closeIdx + 1).join('\n') };
};

const hasBodySubstance = (body) => stripMarkdownComments(body).split(/\r?\n/).some((raw) => {
  const line = raw.trim();
  return Boolean(line) && !/^#{1,6}(?:\s|$)|^[-*_]{3,}$|^(`{3,}|~{3,})|^Worktree-Fingerprint\s*:/i.test(line);
});

export const extractTrailingVerdict = (text) => {
  const lines = stripMarkdownComments(text).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return null;
  let last = lines[lines.length - 1];
  if (/^(`{3,}|~{3,})$/.test(last) && lines.length >= 2) last = lines[lines.length - 2];
  return last === 'CLEAN' || last === 'FINDINGS' ? last.toLowerCase() : null;
};

export function evaluateReviewReport(markdown) {
  const fail = (verdict, source, reason) => ({ ok: false, verdict, source, reason });
  const raw = String(markdown || '');
  if (!raw.trim()) return fail(null, 'none', 'empty');
  const fm = parseFrontmatter(raw);
  if (fm.failedReviewers.length > 0) return fail('failed', 'frontmatter', 'frontmatter-reviewer-failed');
  if (fm.countsInvalid) return fail('failed', 'frontmatter', 'frontmatter-invalid-counts');
  if (fm.present && fm.verdict !== null) {
    if (FAILED_FM_VERDICTS.has(fm.verdict)) return fail('failed', 'frontmatter', 'frontmatter-failed');
    if (!VALID_FM_VERDICTS.has(fm.verdict)) return fail(null, 'frontmatter', 'frontmatter-invalid-verdict');
    if (fm.hasOpenCounts && fm.verdict === 'clean') return fail('failed', 'frontmatter', 'frontmatter-verdict-count-mismatch');
    if (!hasBodySubstance(fm.body)) return fail(null, 'frontmatter', 'frontmatter-empty-body');
    return { ok: true, verdict: fm.verdict, source: 'frontmatter', reason: null };
  }
  if (FAILURE_DECLARATION_RE.test(stripMarkdownComments(fm.body, { dropFenced: true }))) return fail('failed', 'none', 'failure-declaration');
  const trailing = extractTrailingVerdict(fm.body);
  if (!trailing) return fail(null, 'none', 'missing-verdict');
  if (fm.hasOpenCounts && trailing === 'clean') return fail('failed', 'frontmatter', 'frontmatter-verdict-count-mismatch');
  return { ok: true, verdict: trailing, source: 'trailing-line', reason: null };
}

export const hasVerdictRecord = (text) => evaluateReviewReport(text).ok;

export function hasUnresolvedHighSeverity(markdown) {
  const fm = parseFrontmatter(markdown);
  if (fm.countsInvalid || fm.hasOpenCounts) return true;
  const clean = stripMarkdownComments(fm.body, { dropFenced: true });
  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^\|?[\s:-]+\|[\s|:-]*$/.test(line)) continue;
    if (/\bP[01]\s*[:=]\s*[1-9]\d*\b/i.test(line)) return true;
    if (/^[-*+]\s*\[[xX]\]/.test(line)) continue;
    if (!/^[-*+]\s*\[\s\]/.test(line) && (EXPLICIT_TABLE_CELL_RE.test(line) || EXPLICIT_STATUS_FIELD_RE.test(line) || LEADING_TAG_RE.test(line))) continue;
    const scrubbed = line
      .replace(/\bP0\s*[-–—~]\s*P[123]\b/gi, '')
      .replace(/\bP[01](?:\s*[/、,]\s*P[01])*\s*[:=]\s*0\b/gi, '')
      .replace(/\b0\s*(?:个|条|项)?\s*P[01]\b/gi, '')
      .replace(/(?:无|没有|未发现|\bno\b)\s*(?:未解决的?\s*)?P[01](?:\s*[/、或,]\s*P[01])*(?:\s*(?:问题|发现|findings?|issues?))?/gi, '')
      .replace(/(?:^|[\s|:-])P[01](?:\s*[/、,]\s*P[01])*\s*(?:\|\s*|[:：]\s*)(?:无|没有|none|0|n\/a)(?:问题|发现)?(?=$|[\s|,.;:!?。；，])/gi, '');
    if (/\bP[01](?:[-:]\d+)?\b/i.test(scrubbed)) return true;
  }
  return false;
}
