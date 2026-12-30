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

test('structured frontmatter open_p0/open_p1 counts allow narrative P0/P1 recaps, record metadata, and preserve legacy behavior', () => {
  const dir = initRepo();
  try {
    mkdirSync(path.join(dir, '.kelin'), { recursive: true });
    const reportPath = path.join(dir, '.kelin', 'review.md');
    const stampPath = path.join(dir, '.kelin', 'review.json');

    // Positive 1: verdict: clean + open_p0: 0 + open_p1: 0 with narrative P1 recap without [已关闭] prefix
    writeFileSync(
      reportPath,
      '---\nverdict: clean\nopen_p0: 0 # no p0\nOPEN_P1: 0 # cleared\n---\n## 审查结论\n上轮 2 条 P1 已修复验证通过，无新增阻塞。\n',
    );
    const cleanRes = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.equal(cleanRes.status, 0, cleanRes.stdout + cleanRes.stderr);
    const cleanJson = JSON.parse(cleanRes.stdout);
    assert.equal(cleanJson.status, 'CURRENT');
    assert.equal(cleanJson.countSource, 'frontmatter');
    assert.deepEqual(cleanJson.openCounts, { p0: 0, p1: 0 });
    const stamp = JSON.parse(readFileSync(stampPath, 'utf8'));
    assert.equal(stamp.countSource, 'frontmatter');
    assert.deepEqual(stamp.openCounts, { p0: 0, p1: 0 });
    const recheck = JSON.parse(spawnSync(process.execPath, [script, '--root', dir], { encoding: 'utf8' }).stdout);
    assert.equal(recheck.status, 'CURRENT');
    assert.equal(recheck.countSource, 'frontmatter');
    assert.deepEqual(recheck.openCounts, { p0: 0, p1: 0 });

    // Positive 2: verdict: findings + open_p0: 0 + open_p1: 0 with P2/P3 findings + narrative P1 recap
    writeFileSync(
      reportPath,
      '---\nverdict: findings\nopen_p0: 0\nopen_p1: 0\n---\n## 审查结论\nP0: 0 / P1: 0 / P2: 1\n上轮 P1-1（src/a.mjs:12）已修复通过复验。\n## P2\n1. `src/b.mjs:4` 可精简条件\n',
    );
    const findingsRes = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.equal(findingsRes.status, 0, findingsRes.stdout + findingsRes.stderr);
    assert.equal(JSON.parse(findingsRes.stdout).status, 'CURRENT');

    // Positive 3: ## P1 with zero placeholder, closed checkbox/tag/status/table, and ## P0-P3 summary heading
    for (const body of [
      '## P0\n无\n## P1\n无\n',
      '## P1\nP0：0 / P1：0\n',
      '## P1\n- none\n',
      '## P1\n- [x] src/a.mjs:10 已修复\n- [已关闭] src/b.mjs:20\n- src/c.mjs:30 (status: fixed)\n',
      '## P1\n### details\n- [x] src/a.mjs:10 已修复\n## P2\n1. minor\n',
      '## P1\n| 编号 | 位置 | 状态 |\n| --- | --- | --- |\n| P1-1 | src/a.mjs:10 | 已修复 |\n',
      '## P0-P3 汇总\n上轮 P1 已清零，本轮无新增问题。\n',
      '## 审查结论\n- P0: 0 / P1: 0 / P2: 2 —— 无阻塞\n- P1: 无（上轮已修）\n- 上轮 P1-1（src/a.mjs:10）已修复验证通过\n- [x] P1: src/a.mjs:10 已修复\n- P1: src/a.mjs:10 (status: fixed)\n',
      '## 审查结论\n示例引用：\n```md\nP1: 1\n## P1\n1. quoted\n```\n<!-- P1: 2 -->\n上轮 P1 已修复。\n',
    ]) {
      const md = `---\nverdict: clean\nopen_p0: 0\nopen_p1: 0\n---\n${body}`;
      assert.equal(evaluateReviewReport(md).ok, true, body);
      assert.equal(hasUnresolvedHighSeverity(md), false, body);
    }

    // Trailing CLEAN/FINDINGS inside an otherwise-empty ## P1 section stays unblocked
    for (const trail of ['CLEAN', 'FINDINGS']) {
      const md = `---\nopen_p0: 0\nopen_p1: 0\n---\n## P1\n无\n${trail}\n`;
      assert.equal(evaluateReviewReport(md).ok, true, trail);
      assert.equal(hasUnresolvedHighSeverity(md), false, trail);
    }

    // Uniformly-indented frontmatter preserves reviewer failure & valid count parsing
    const indentedFail = '---\n  verdict: findings\n  reviewers:\n    codex: timeout\n---\n## 审查结论\n正文\nFINDINGS\n';
    assert.equal(evaluateReviewReport(indentedFail).ok, false);
    assert.equal(evaluateReviewReport(indentedFail).reason, 'frontmatter-reviewer-failed');
    const indentedOk = '---\n  verdict: clean\n  open_p0: 0\n  open_p1: 0\n---\n## 审查结论\n上轮 P1 已修复。\n';
    assert.equal(evaluateReviewReport(indentedOk).ok, true);
    assert.equal(hasUnresolvedHighSeverity(indentedOk), false);

    // BOM + CRLF support
    const bomCrlfOk = '\uFEFF---\r\nverdict: clean\r\nopen_p0: 0\r\nopen_p1: 0\r\n---\r\n## 审查结论\r\n上轮 P1 已修复。\r\n';
    assert.equal(evaluateReviewReport(bomCrlfOk).ok, true);
    assert.equal(hasUnresolvedHighSeverity(bomCrlfOk), false);
    const bomCrlfBlocked = '\uFEFF---\r\nverdict: findings\r\nopen_p0: 0\r\nopen_p1: 1\r\n---\r\n## 审查结论\r\nClean body.\r\n';
    assert.equal(hasUnresolvedHighSeverity(bomCrlfBlocked), true);

    // Legacy report without open_p0/open_p1 keeps body-scan behavior and metadata
    const legacyNarrative = '---\nverdict: clean\n---\n## 审查结论\n上轮 2 条 P1 已修复验证通过，无新增阻塞。\n';
    assert.equal(hasUnresolvedHighSeverity(legacyNarrative), true, 'legacy report without counts still blocks free P1 mention');
    writeFileSync(reportPath, '---\nverdict: clean\n---\n## 审查结论\nP0: 0 / P1: 0\n');
    const legacyOk = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.equal(legacyOk.status, 0, legacyOk.stdout + legacyOk.stderr);
    const legacyPayload = JSON.parse(legacyOk.stdout);
    assert.equal(legacyPayload.countSource, 'body-scan');
    assert.equal(legacyPayload.openCounts, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('structured frontmatter open_p0/open_p1 fails closed on non-zero, mismatch, malformed, half-pair, duplicate, and body contradictions', () => {
  const dir = initRepo();
  try {
    mkdirSync(path.join(dir, '.kelin'), { recursive: true });
    const reportPath = path.join(dir, '.kelin', 'review.md');
    const stampPath = path.join(dir, '.kelin', 'review.json');

    // Non-zero open_p1 / open_p0 with findings verdict -> BLOCKED even with clean-looking body
    for (const fm of ['open_p0: 0\nopen_p1: 1', 'open_p0: 1\nopen_p1: 0']) {
      writeFileSync(reportPath, `---\nverdict: findings\n${fm}\n---\n## 审查结论\nEverything looks clean.\n`);
      const res = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
      assert.equal(res.status, 1, fm);
      const payload = JSON.parse(res.stdout);
      assert.equal(payload.status, 'BLOCKED');
      assert.equal(payload.countSource, 'frontmatter');
      assert.ok(payload.openCounts.p0 + payload.openCounts.p1 === 1);
    }

    // verdict: clean (or trailing CLEAN) + non-zero open_p0/open_p1 -> mismatch + blocked + --write refuses (exit 2)
    rmSync(stampPath, { force: true });
    for (const md of [
      '---\nverdict: clean\nopen_p0: 0\nopen_p1: 1\n---\n## 审查结论\nAll good.\n',
      '---\nverdict: clean\nopen_p0: 2\nopen_p1: 0\n---\n## 审查结论\nAll good.\n',
      '---\nopen_p0: 0\nopen_p1: 1\n---\n## 审查结论\nAll good.\nCLEAN\n',
    ]) {
      const ev = evaluateReviewReport(md);
      assert.equal(ev.ok, false, md);
      assert.equal(ev.verdict, 'failed', md);
      assert.equal(ev.reason, 'frontmatter-verdict-count-mismatch', md);
      assert.equal(hasUnresolvedHighSeverity(md), true, md);
      writeFileSync(reportPath, md);
      const res = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
      assert.equal(res.status, 2, md);
      assert.match(res.stderr, /frontmatter-verdict-count-mismatch/);
      assert.equal(existsSync(stampPath), false);
    }

    // Half-pairs, invalid formats, and duplicate keys -> frontmatter-invalid-counts + blocked + --write refuses (exit 2)
    const invalidFrontmatters = [
      'open_p0: 0',
      'open_p1: 0',
      'open_p0: -1\nopen_p1: 0',
      'open_p0: 0\nopen_p1: 1.5',
      'open_p0: "0"\nopen_p1: 0',
      "open_p0: 0\nopen_p1: '0'",
      'open_p0: none\nopen_p1: 0',
      'open_p0:\nopen_p1: 0',
      'open_p0: 0\nopen_p1: # comment only',
      'open_p0: +0\nopen_p1: 0',
      'open_p0: 0\nopen_p1: 0\nopen_p1: 0',
      'open_p0: 0\nOPEN_P0: 1\nopen_p1: 0',
    ];
    for (const fm of invalidFrontmatters) {
      const md = `---\nverdict: clean\n${fm}\n---\n## 审查结论\n无问题\n`;
      const ev = evaluateReviewReport(md);
      assert.equal(ev.ok, false, fm);
      assert.equal(ev.verdict, 'failed', fm);
      assert.equal(ev.reason, 'frontmatter-invalid-counts', fm);
      assert.equal(hasUnresolvedHighSeverity(md), true, fm);
      writeFileSync(reportPath, md);
      const res = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
      assert.equal(res.status, 2, fm);
      assert.match(res.stderr, /frontmatter-invalid-counts/);
      assert.equal(existsSync(stampPath), false);
    }

    // Indented nested open_p0/open_p1 under another key must not spoof top-level counts
    const nestedSpoof = '---\nverdict: clean\nmeta:\n  open_p0: 0\n  open_p1: 0\n---\n## 审查结论\n上轮 P1 未消解\n';
    assert.equal(hasUnresolvedHighSeverity(nestedSpoof), true);

    // Structural contradictions when open_p0: 0 / open_p1: 0
    const contradictions = [
      '## 审查结论\nP0: 0 / P1: 1\n',
      '## 审查结论\nP0：0 / P1：1 / P2：0\n',
      '## 审查结论\nP0=2\n',
      '# 审查结论\n- P1: src/app.mjs:1 缺少校验\n',
      '# 审查结论\n1. P0: src/auth.mjs:5 越权\n',
      '# 审查结论\n- [ ] P1: src/app.mjs:1 未修复\n',
      '# 审查结论\n- **P1**: src/app.mjs:1 缺少校验\n',
      '# 审查结论\n- **P1:** src/app.mjs:1 缺少校验\n',
      '# 审查结论\n- [P1] src/app.mjs:1 缺少校验\n',
      '# 审查结论\n- P1-1: src/app.mjs:1 缺少校验\n',
      '# 审查结论\n- P1: 0 division bug in quote.ts\n',
      '# 审查结论\n- P1: 无校验导致越权\n',
      '## P1\n1. `src/a.ts:10` bug\n',
      '## P1\n### details\n1. `src/a.ts:10` nested open bug\n',
      '## P0/P1\n- `src/auth.ts:5` combined heading open issue\n',
      '## P0\n- `src/auth.ts:5` missing auth check\n',
      '## 未解决的 P0/P1\n- `src/x.ts:9` crash on null\n',
      '## P1\n- [ ] `src/a.ts:10` unchecked (status: fixed)\n',
      '## P1\n| 编号 | 位置 | 状态 |\n| --- | --- | --- |\n| P1-1 | src/a.ts:10 | 待修 |\n',
      '## P1\n- [x] `src/a.ts:10` fixed\n- `src/b.ts:20` still open\n',
    ];
    for (const body of contradictions) {
      const md = `---\nverdict: clean\nopen_p0: 0\nopen_p1: 0\n---\n${body}`;
      assert.equal(hasUnresolvedHighSeverity(md), true, body);
      writeFileSync(reportPath, md);
      const res = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
      assert.equal(res.status, 1, body);
      assert.equal(JSON.parse(res.stdout).status, 'BLOCKED', body);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
