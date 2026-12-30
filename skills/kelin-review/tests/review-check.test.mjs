import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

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

test('hasUnresolvedHighSeverity allows closed retrospective sections and narrative closure summaries while keeping active P0/P1 fail-closed', () => {
  const dir = initRepo();
  try {
    mkdirSync(path.join(dir, '.kelin'), { recursive: true });
    const reportPath = path.join(dir, '.kelin', 'review.md');
    const checkWrite = (body) => {
      writeFileSync(reportPath, body);
      const res = spawnSync(process.execPath, [script, '--root', dir, '--write'], { encoding: 'utf8' });
      return { status: res.status, json: res.stdout ? JSON.parse(res.stdout) : null, stderr: res.stderr };
    };

    // Positive: anchored closed retrospective sections and whole-clause universal-cleared declarations pass as CURRENT
    const passCases = [
      [
        '## 审查结论（无 P0/P1 问题）',
        '首轮 2 条 P1 均已修复，当前 P0/P1 清零，无新增阻塞。',
        '',
        '## 已修复问题回顾',
        '- P1-1：skills/kelin-plan/scripts/check-plan.mjs:110 保留嵌套父任务（已补回归测试）',
        '- P1-2：skills/kelin-plan/scripts/check-plan.mjs:79 收紧相对路径判定',
        '',
        '## P2/P3 建议',
        '- P2：补充文档说明',
        'CLEAN',
      ].join('\n'),
      '## 审查结论\nP1-1、P1-2 均已关闭，本轮未修改其他模块。\nCLEAN\n',
      '## Summary\nAll P0/P1 findings have been fixed and verified.\n\n## Resolved Issues\n- P1-1: closed parser edge case with regression tests\nCLEAN\n',
      '## 已修复的 P1 问题\n- P1: src/a.mjs:10 补齐空值校验\n\n## 审查结论\n通过\nCLEAN\n',
      '## 审查结论\n首轮 2 条 P1 均已修复，无新增阻塞，仅剩 P2/P3 建议。\nCLEAN\n',
    ];
    for (const body of passCases) {
      const res = checkWrite(body);
      assert.equal(res.status, 0, `expected CURRENT for:\n${body}\ngot: ${JSON.stringify(res)}`);
      assert.equal(res.json?.status, 'CURRENT');
    }

    // Negative: mixed headings, partial/contrast/unquantified prose, unchecked box, active counts, and active sections stay BLOCKED
    const blockCases = [
      '## 审查结论\n首轮 2 条 P1 已修复，仍有 1 条 P1 待修。\nFINDINGS\n',
      '## 审查结论\n上轮 2 条 P1 已修复 1 条。\nFINDINGS\n',
      '## 审查结论\nP1 已修复一半，空文件导出仍然崩溃。\nFINDINGS\n',
      '## Summary\nP1 fixed in the parser but still reproducible in the CLI.\nFINDINGS\n',
      '## Summary\nFixed 1 P1, 1 P1 remaining.\nFINDINGS\n',
      '## Summary\nFixed P1-1, found P1-2 in auth handler.\nFINDINGS\n',
      '## Summary\nP1 修复中，稍后补测。\nFINDINGS\n',
      '## Summary\nAll P0/P1 issues are fixed?\nFINDINGS\n',
      '## Summary\nP0/P1 清零？\nFINDINGS\n',
      '## Summary\n- P1 fixed buffer overflow crashes on empty input\nFINDINGS\n',
      '## Summary\nP1: 1 fixed\nFINDINGS\n',
      '## 已修复问题\n- [ ] P1: 漏修空值校验\nFINDINGS\n',
      '## 已修复问题\n- P1: 1 尚未完成\nFINDINGS\n',
      '## 已修复问题\n- P1: src/a.mjs:10 阻塞合并\nFINDINGS\n',
      '## 已修复问题\n- P1: src/a.mjs:10 still open\nFINDINGS\n',
      '## 已修复问题\n### 未解决\n- P1: src/a.mjs:10 遗漏边界\nFINDINGS\n',
      '## 已修复问题\n### 备注\n- P1: src/a.mjs:10 未关闭项\nFINDINGS\n',
      '## 已修复问题\n## 审查结论\n- P1: src/a.mjs:10 缺失校验\nFINDINGS\n',
      '## 未修复的 P1\n- P1: src/a.mjs:10 缺失校验\nFINDINGS\n',
      '## 已修复与遗留问题\n- P1: src/a.mjs:10 遗留空值风险\nFINDINGS\n',
      '## 已闭环与未闭环问题\n- P1: src/a.mjs:10 仍未闭环\nFINDINGS\n',
      '## Findings\n- P0/P1 均已修复\nFINDINGS\n',
      '## P1\n- src/a.mjs:10 缺失校验\nFINDINGS\n',
      '## 问题\n- P0/P1 均已修复\nFINDINGS\n',
      '## 历史问题\n- P1: src/a.mjs:10 遗留空值风险\nFINDINGS\n',
      '## 复审回顾\nsrc/export.ts:42 P1 新增回归，空文件导出时进程崩溃\nFINDINGS\n',
      '## 已修复问题与新增发现\n- P1: src/export.ts:42 空文件导出崩溃\nFINDINGS\n',
      '## Resolved and New Findings\n- P1: src/export.ts:42 crash on empty export\nFINDINGS\n',
      '## 已修复问题\n### 新增\n- P1: src/export.ts:42 新回归\nFINDINGS\n',
      '## 审查结论\nsrc/export.ts:42 P1 修完后再合并。当前空文件导出会崩溃。\nFINDINGS\n',
      '## 审查结论\nP1 全部修完后再合并。\nFINDINGS\n',
      '## 审查结论\n并非全部 P1 已修复。\nFINDINGS\n',
      '## 审查结论\n部分已修复 P1。\nFINDINGS\n',
      '## 审查结论\n须先修复 P1 才能发版。\nFINDINGS\n',
      '## Summary\nNot all P1 issues have been resolved.\nFINDINGS\n',
      '## Summary\nOnly 1 of 2 P1 issues fixed.\nFINDINGS\n',
      '## Summary\nPartially fixed P1 regression.\nFINDINGS\n',
      '## 审查结论\n部分 P1 已修复。\nFINDINGS\n',
      '## 审查结论\n仅修复了 1 条 P1。\nFINDINGS\n',
      '## Summary\nSome P1 issues were fixed.\nFINDINGS\n',
      "## Summary\nHaven't fixed P1 yet.\nFINDINGS\n",
      '## 已修复问题\n- P1: 新增回归，空文件导出崩溃\nFINDINGS\n',
    ];
    for (const body of blockCases) {
      const res = checkWrite(body);
      assert.equal(res.status, 1, `expected BLOCKED for:\n${body}\ngot: ${JSON.stringify(res)}`);
      assert.equal(res.json?.status, 'BLOCKED');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
