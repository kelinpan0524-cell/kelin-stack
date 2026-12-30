import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { evaluateReviewReport, hasUnresolvedHighSeverity } from '../scripts/review-check.mjs';

const script = path.resolve(import.meta.dirname, '..', 'scripts', 'review-check.mjs');

const initRepo = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kelin-review-check-'));
  const git = (...args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  writeFileSync(path.join(dir, '.gitignore'), '.kelin/\n');
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  git('add', '.gitignore');
  git('commit', '--allow-empty', '-q', '-m', 'init');
  return dir;
};

test('review-check --write refuses to stamp CURRENT without a review report', () => {
  const dir = initRepo();
  try {
    const res = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /report/i);
    assert.equal(existsSync(path.join(dir, '.kelin', 'review.json')), false, 'no stamp file may be written without a report');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('review-check --write stamps CURRENT with a report and stays CURRENT on re-check', () => {
  const dir = initRepo();
  try {
    mkdirSync(path.join(dir, '.kelin'), { recursive: true });
    writeFileSync(path.join(dir, '.kelin', 'review.md'), '## 审查结论\nP0: 0 / P1: 0\nCLEAN\n');
    const writeRes = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.equal(writeRes.status, 0, writeRes.stdout + writeRes.stderr);
    assert.equal(JSON.parse(writeRes.stdout).status, 'CURRENT');
    const checkRes = spawnSync(process.execPath, [script, '--root', dir], { encoding: 'utf8' });
    assert.equal(checkRes.status, 0, checkRes.stdout + checkRes.stderr);
    assert.equal(JSON.parse(checkRes.stdout).status, 'CURRENT');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('review-check --write refuses empty or verdict-free reports', () => {
  const dir = initRepo();
  try {
    mkdirSync(path.join(dir, '.kelin'), { recursive: true });
    writeFileSync(path.join(dir, '.kelin', 'review.md'), '   \n');
    const empty = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.notEqual(empty.status, 0);
    assert.match(empty.stderr, /verdict/i);
    assert.equal(existsSync(path.join(dir, '.kelin', 'review.json')), false, 'no stamp may be written for an empty report');

    writeFileSync(path.join(dir, '.kelin', 'review.md'), '随手记：今天天气不错\n');
    const noVerdict = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.notEqual(noVerdict.status, 0);
    assert.match(noVerdict.stderr, /verdict/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a stamp-only receipt without a report hash never reads as CURRENT', () => {
  const dir = initRepo();
  try {
    mkdirSync(path.join(dir, '.kelin'), { recursive: true });
    const printed = spawnSync(process.execPath, [script, '--root', dir, '--print'], { encoding: 'utf8' });
    assert.equal(printed.status, 0, printed.stdout + printed.stderr);
    const { fingerprint } = JSON.parse(printed.stdout);
    writeFileSync(
      path.join(dir, '.kelin', 'review.json'),
      `${JSON.stringify({ fingerprint, verdict: 'stamp-only', createdAt: new Date().toISOString() }, null, 2)}\n`,
    );
    const check = spawnSync(process.execPath, [script, '--root', dir], { encoding: 'utf8' });
    assert.notEqual(check.status, 0, 'stamp-only receipt must not pass as CURRENT');
    const payload = JSON.parse(check.stdout);
    assert.equal(payload.status, 'UNVERIFIED');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('review-check --write refuses a heading-only template report (no verdict record)', () => {
  const dir = initRepo();
  try {
    mkdirSync(path.join(dir, '.kelin'), { recursive: true });
    writeFileSync(path.join(dir, '.kelin', 'review.md'), '## 审查结论\n');
    const res = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /verdict/i);
    assert.equal(existsSync(path.join(dir, '.kelin', 'review.json')), false, 'heading-only template must not stamp');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('review-check --write refuses reports declaring unresolved review failure (never CURRENT)', () => {
  const dir = initRepo();
  try {
    mkdirSync(path.join(dir, '.kelin'), { recursive: true });
    writeFileSync(path.join(dir, '.kelin', 'review.md'), '审查失败：必需审查者超时\n');
    const res = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /(verdict|失败)/i);
    assert.equal(existsSync(path.join(dir, '.kelin', 'review.json')), false, 'failure declaration must not stamp');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('review-check --write requires an explicit machine verdict line (Chinese conclusions alone are not enough)', () => {
  const dir = initRepo();
  try {
    mkdirSync(path.join(dir, '.kelin'), { recursive: true });
    writeFileSync(path.join(dir, '.kelin', 'review.md'), '## 审查结论\n结论：P0: 0 / P1: 0\n');
    const res = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.notEqual(res.status, 0);
    assert.equal(existsSync(path.join(dir, '.kelin', 'review.json')), false, 'report without a verdict line must not stamp');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('review-check --write refuses failure declarations in headings and accepts findings prose with a verdict line', () => {
  const dir = initRepo();
  try {
    mkdirSync(path.join(dir, '.kelin'), { recursive: true });
    writeFileSync(path.join(dir, '.kelin', 'review.md'), '## 审查失败：必需审查者超时\n');
    const heading = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.notEqual(heading.status, 0, 'failure declaration in a heading must not stamp');

    writeFileSync(path.join(dir, '.kelin', 'review.md'), '## 审查结论\n10 起审查失败均已在上一轮关闭\n无审查失败\nFINDINGS\n');
    const findings = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.equal(findings.status, 0, findings.stdout + findings.stderr);
    assert.equal(JSON.parse(findings.stdout).status, 'CURRENT');

    writeFileSync(path.join(dir, '.kelin', 'review.md'), '## 审查结论\n无审查失败\n结论：通过\nCLEAN\n');
    const clean = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.equal(clean.status, 0, clean.stdout + clean.stderr);
    assert.equal(JSON.parse(clean.stdout).verdict, 'clean');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('verdict line inside a fenced code block counts as the machine contract', () => {
  const dir = initRepo();
  try {
    mkdirSync(path.join(dir, '.kelin'), { recursive: true });
    writeFileSync(path.join(dir, '.kelin', 'review.md'), '## 审查结论\n```\nCLEAN\n```\n');
    const res = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.equal(JSON.parse(res.stdout).status, 'CURRENT');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('explicit --review path enforces the verdict line too (stale-check cannot bypass the new gate)', () => {
  const dir = initRepo();
  try {
    mkdirSync(path.join(dir, '.kelin'), { recursive: true });
    const reportPath = path.join(dir, '.kelin', 'review.md');
    writeFileSync(reportPath, '# Review\n结论：无问题\n');
    const printed = spawnSync(process.execPath, [script, '--root', dir, '--print'], { encoding: 'utf8' });
    assert.equal(printed.status, 0, printed.stdout + printed.stderr);
    const { fingerprint } = JSON.parse(printed.stdout);

    writeFileSync(reportPath, `# Review\nWorktree-Fingerprint: ${fingerprint}\n结论：无问题\n`);
    const noVerdict = spawnSync(process.execPath, [script, '--root', dir, '--review', '.kelin/review.md'], { encoding: 'utf8' });
    assert.notEqual(noVerdict.status, 0, 'verdict-line-less report must not read as CURRENT via --review');
    assert.equal(JSON.parse(noVerdict.stdout).status, 'UNVERIFIED');

    writeFileSync(reportPath, `# Review\nWorktree-Fingerprint: ${fingerprint}\nCLEAN\n`);
    const withVerdict = spawnSync(process.execPath, [script, '--root', dir, '--review', '.kelin/review.md'], { encoding: 'utf8' });
    assert.equal(withVerdict.status, 0, withVerdict.stdout + withVerdict.stderr);
    assert.equal(JSON.parse(withVerdict.stdout).status, 'CURRENT');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('review-check --write accepts an explicitly passed report file', () => {
  const dir = initRepo();
  try {
    writeFileSync(path.join(dir, 'review.md'), '## 审查结论\nP0: 0 / P1: 0\nCLEAN\n');
    const res = spawnSync(process.execPath, [script, '--root', dir, '--write', '--review', 'review.md'], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.equal(JSON.parse(res.stdout).status, 'CURRENT');
    assert.equal(JSON.parse(res.stdout).verdict, 'clean');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('structured frontmatter verdict allows free prose and rejects failed reviewers or empty bodies', () => {
  const dir = initRepo();
  try {
    mkdirSync(path.join(dir, '.kelin'), { recursive: true });
    const reportPath = path.join(dir, '.kelin', 'review.md');

    writeFileSync(
      reportPath,
      '---\nverdict: clean\nreviewers:\n  codex: ok\n---\n## 审查结论\n上一轮审查失败：codex 超时，本轮重跑已全过。\n',
    );
    const freeProse = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.equal(freeProse.status, 0, freeProse.stdout + freeProse.stderr);
    assert.equal(JSON.parse(freeProse.stdout).status, 'CURRENT');

    writeFileSync(reportPath, '---\nverdict: clean\n---\n## 审查结论\n');
    const emptyBody = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.equal(emptyBody.status, 2);
    assert.match(emptyBody.stderr, /frontmatter-empty-body/);

    writeFileSync(reportPath, '---\nverdict: failed\n---\n## 审查结论\ncodex 超时\n');
    const failedFm = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.equal(failedFm.status, 2);
    assert.match(failedFm.stderr, /frontmatter-failed/);

    writeFileSync(reportPath, '---\nverdict: clean\nreviewers:\n  codex: timeout\n---\n## 审查结论\n其余通过\n');
    const failedReviewer = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.equal(failedReviewer.status, 2);
    assert.match(failedReviewer.stderr, /frontmatter-reviewer-failed/);

    writeFileSync(reportPath, '---\nverdict: clean\n---\n## P1\n- P1: src/a.mjs:10 未处理空值\n');
    const blockedP1 = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.equal(blockedP1.status, 1);
    assert.equal(JSON.parse(blockedP1.stdout).status, 'BLOCKED');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('trailing verdict gate blocks title-case English failure, HTML comment bypass, and mid-doc CLEAN while allowing fenced failure quotes', () => {
  const dir = initRepo();
  try {
    mkdirSync(path.join(dir, '.kelin'), { recursive: true });
    const reportPath = path.join(dir, '.kelin', 'review.md');

    writeFileSync(reportPath, 'Review Failure: codex timed out\nCLEAN\n');
    const titleCaseFail = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.equal(titleCaseFail.status, 2);
    assert.match(titleCaseFail.stderr, /failure-declaration/);

    writeFileSync(reportPath, '## 审查结论\n<!--\nCLEAN\n-->\n');
    const htmlHidden = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.equal(htmlHidden.status, 2);
    assert.match(htmlHidden.stderr, /missing-verdict/);

    writeFileSync(reportPath, '## 审查结论\n示例：\n```\nCLEAN\n```\n待补充\n');
    const midDocFence = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.equal(midDocFence.status, 2);
    assert.match(midDocFence.stderr, /missing-verdict/);

    writeFileSync(reportPath, '## 审查结论\n夹具回归验证：\n```md\n审查失败：超时\nReview Failure: timeout\n```\nCLEAN\n');
    const fencedQuote = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.equal(fencedQuote.status, 0, fencedQuote.stdout + fencedQuote.stderr);
    assert.equal(JSON.parse(fencedQuote.stdout).status, 'CURRENT');

    writeFileSync(reportPath, '## 审查结论\n已核对行内代码 `<!--` 注释起始标记不会吞掉裁决行。\nCLEAN\n');
    const inlineCommentOpen = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.equal(inlineCommentOpen.status, 0, inlineCommentOpen.stdout + inlineCommentOpen.stderr);
    assert.equal(JSON.parse(inlineCommentOpen.stdout).status, 'CURRENT');

    writeFileSync(reportPath, '## 审查结论\n```js\nconst openComment = "<!--";\n```\nCLEAN\n');
    const fencedCommentOpen = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.equal(fencedCommentOpen.status, 0, fencedCommentOpen.stdout + fencedCommentOpen.stderr);
    assert.equal(JSON.parse(fencedCommentOpen.stdout).status, 'CURRENT');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test('review-check auto-discovers .kelin/review-gate.json over legacy .kelin/review.md and preserves ESM re-exports', async () => {
  const mod = await import('../scripts/review-check.mjs');
  for (const name of ['validateReviewGate', 'renderReviewMarkdown', 'evaluateReviewReport', 'hasUnresolvedHighSeverity', 'hasVerdictRecord', 'extractTrailingVerdict']) {
    assert.equal(typeof mod[name], 'function', `missing export ${name}`);
  }
  const dir = initRepo();
  try {
    mkdirSync(path.join(dir, '.kelin'), { recursive: true });
    writeFileSync(path.join(dir, '.kelin', 'review.md'), '# Recap\n上轮 P1: src/a.mjs:10 已修，正文未加标签。\n');
    writeFileSync(path.join(dir, '.kelin', 'review-gate.json'), JSON.stringify({
      verdict: 'clean',
      intent: 'auto-discovery priority test',
      reviewers: [{ name: 'codex', status: 'clean', model: null }],
      findings: [{ id: 'R1', severity: 'P1', file: 'src/a.mjs', line: 10, summary: 'fixed issue', status: 'fixed', resolution: 'patched and verified' }],
      checked: ['tests'],
      report: null,
    }));
    const stamped = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.equal(stamped.status, 0, stamped.stdout + stamped.stderr);
    const payload = JSON.parse(stamped.stdout);
    assert.equal(payload.status, 'CURRENT');
    assert.equal(payload.sourceKind, 'json-gate');
    assert.match(payload.gateHash, /^[a-f0-9]{64}$/);
    assert.match(payload.reportHash, /^[a-f0-9]{64}$/);
    assert.equal(JSON.parse(spawnSync(process.execPath, [script, '--root', dir], { encoding: 'utf8' }).stdout).status, 'CURRENT');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('review-check --write --render generates .kelin/review.md and rejects --render in legacy Markdown mode', () => {
  const dir = initRepo();
  try {
    mkdirSync(path.join(dir, '.kelin'), { recursive: true });
    writeFileSync(path.join(dir, '.kelin', 'review.md'), '## 审查结论\nP0: 0 / P1: 0\nCLEAN\n');
    const badRender = spawnSync(process.execPath, [script, '--root', dir, '--render'], { encoding: 'utf8' });
    assert.equal(badRender.status, 2);
    assert.match(badRender.stderr, /--render requires/);

    writeFileSync(path.join(dir, '.kelin', 'review-gate.json'), JSON.stringify({
      verdict: 'findings',
      intent: 'dual-layer render test',
      reviewers: [{ name: 'codex', status: 'findings', model: null }],
      findings: [{ id: 'P2-1', severity: 'P2', file: 'src/x.mjs', line: 4, summary: 'minor nit', status: 'open', resolution: null }],
      checked: ['security'],
      report: '.kelin/review.md',
    }));
    const okRender = spawnSync(process.execPath, [script, '--root', dir, '--write', '--render'], { encoding: 'utf8' });
    assert.equal(okRender.status, 0, okRender.stdout + okRender.stderr);
    const md = readFileSync(path.join(dir, '.kelin', 'review.md'), 'utf8');
    assert.match(md, /^# 审查报告/m);
    assert.match(md, /P0: 0 \/ P1: 0 \/ P2: 1 \/ P3: 0/);
    assert.equal(JSON.parse(spawnSync(process.execPath, [script, '--root', dir], { encoding: 'utf8' }).stdout).status, 'CURRENT');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('review-check refuses combining --gate and --review and detects switching between stamped JSON gate and legacy Markdown', () => {
  const dir = initRepo();
  try {
    mkdirSync(path.join(dir, '.kelin'), { recursive: true });
    writeFileSync(path.join(dir, '.kelin', 'review.md'), '## 审查结论\nP0: 0 / P1: 0\nCLEAN\n');
    assert.equal(spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' }).status, 0);

    writeFileSync(path.join(dir, '.kelin', 'review-gate.json'), JSON.stringify({
      verdict: 'clean',
      intent: 'switch test',
      reviewers: [{ name: 'codex', status: 'ok', model: null }],
      findings: [],
      checked: [],
      report: null,
    }));
    const switched = spawnSync(process.execPath, [script, '--root', dir], { encoding: 'utf8' });
    assert.equal(switched.status, 1);
    assert.equal(JSON.parse(switched.stdout).status, 'STALE');

    const conflict = spawnSync(process.execPath, [script, '--root', dir, '--gate', '.kelin/review-gate.json', '--review', '.kelin/review.md'], { encoding: 'utf8' });
    assert.equal(conflict.status, 2);
    assert.match(conflict.stderr, /cannot combine/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('legacy review.md still fails closed on v0.35.1 non-zero or malformed open_p0/open_p1 frontmatter without body-scan bypass', () => {
  const dir = initRepo();
  try {
    mkdirSync(path.join(dir, '.kelin'), { recursive: true });
    const reportPath = path.join(dir, '.kelin', 'review.md');

    writeFileSync(reportPath, '---\nverdict: findings\nopen_p0: 0\nopen_p1: 1\n---\n## 审查结论\nLooks clean.\n');
    const openBlocked = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.equal(openBlocked.status, 1);
    assert.equal(JSON.parse(openBlocked.stdout).status, 'BLOCKED');

    for (const md of [
      '---\nverdict: clean\nopen_p0: 0\nopen_p1: 1\n---\n## 审查结论\nClean.\n',
      '---\nopen_p0: 1\n---\n## 审查结论\nClean.\nCLEAN\n',
    ]) {
      assert.equal(evaluateReviewReport(md).reason, 'frontmatter-verdict-count-mismatch', md);
      assert.equal(hasUnresolvedHighSeverity(md), true, md);
      writeFileSync(reportPath, md);
      assert.equal(spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' }).status, 2, md);
    }

    for (const badFm of ['open_p0: -1', 'open_p1: "0"', 'open_p0: 01', 'open_p1: abc', 'open_p0: 0\nopen_p0: 0']) {
      const md = `---\nverdict: clean\n${badFm}\n---\n## 审查结论\n无问题\n`;
      assert.equal(evaluateReviewReport(md).reason, 'frontmatter-invalid-counts', badFm);
      assert.equal(hasUnresolvedHighSeverity(md), true, badFm);
      writeFileSync(reportPath, md);
      assert.equal(spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' }).status, 2, badFm);
    }

    // Zero counts do NOT bypass normal legacy body scan (structured gates belong in review-gate.json)
    const zeroBodyScan = '---\nverdict: clean\nopen_p0: 0\nopen_p1: 0\n---\n## 审查结论\n上轮 P1 未打标\n';
    assert.equal(hasUnresolvedHighSeverity(zeroBodyScan), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
