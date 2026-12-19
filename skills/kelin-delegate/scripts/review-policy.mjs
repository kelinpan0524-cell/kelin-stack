import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

const MAX_REVIEW_POLICY_CHARS = 8000;
const emptyPolicy = (skipped = null) => ({ text: null, truncated: false, source: null, skipped });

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
    if (!baseRef) return emptyPolicy(hasWorktreePolicy ? 'untrusted-worktree-policy' : null);
    const blob = spawnSync('git', ['-C', gitRoot, 'show', `${baseRef}:${gitPolicyRel}`], { encoding: 'utf8' });
    if (blob.status !== 0) return emptyPolicy(hasWorktreePolicy ? 'untrusted-worktree-policy' : null);
    const clipped = clipPolicyText(blob.stdout);
    if (!clipped.text) return emptyPolicy('empty');
    return { text: clipped.text, truncated: clipped.truncated, source: `git:${baseRef}`, skipped: null };
  }

  const policyPath = path.join(workspace, 'REVIEW.md');
  try {
    lstatSync(policyPath);
  } catch {
    return emptyPolicy(null);
  }
  try {
    const wsReal = realpathSync(workspace);
    const targetReal = realpathSync(policyPath);
    if (targetReal !== wsReal && !targetReal.startsWith(`${wsReal}${path.sep}`)) {
      return emptyPolicy('outside-workspace');
    }
    if (!statSync(targetReal).isFile()) return emptyPolicy('not-a-file');
    const clipped = clipPolicyText(readFileSync(targetReal, 'utf8'));
    if (!clipped.text) return emptyPolicy('empty');
    return { text: clipped.text, truncated: clipped.truncated, source: 'worktree', skipped: null };
  } catch {
    return emptyPolicy('unreadable');
  }
}

export function attachReviewPolicy(prompt, policyText) {
  if (!prompt || !policyText) return prompt;
  return `${prompt}\n\n---\n# 仓库审查契约（REVIEW.md，按此口径判定阻断与免拦范围）\n${policyText}`;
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
