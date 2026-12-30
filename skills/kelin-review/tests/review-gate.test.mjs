import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { renderReviewMarkdown, validateReviewGate } from '../scripts/review-gate.mjs';

const reviewCheckScript = path.resolve(import.meta.dirname, '..', 'scripts', 'review-check.mjs');
const reviewGateScript = path.resolve(import.meta.dirname, '..', 'scripts', 'review-gate.mjs');
const schemaPath = path.resolve(import.meta.dirname, '..', 'schemas', 'review-gate.schema.json');

const baseGate = (overrides = {}) => ({
  verdict: 'clean',
  intent: 'verify pure JSON review gate',
  reviewers: [{ name: 'codex', status: 'ok', model: null }],
  findings: [],
  checked: ['unit tests', 'security'],
  report: null,
  ...overrides,
});

const initRepo = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kelin-review-gate-'));
  const git = (...args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  writeFileSync(path.join(dir, '.gitignore'), '.kelin/\n');
  writeFileSync(path.join(dir, 'app.mjs'), 'export const v = 1;\n');
  git('init', '-q', '-b', 'feat/review-gate');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  mkdirSync(path.join(dir, '.kelin'), { recursive: true });
  return dir;
};

test('review-gate.schema.json is valid strict Draft-07 JSON Schema (OpenAI / codex --output-schema compatible)', () => {
  const schema = JSON.parse(readFileSync(schemaPath, 'utf8'));
  assert.equal(schema.$schema, 'http://json-schema.org/draft-07/schema#');
  assert.equal(schema.type, 'object');

  const visitObjectSchemas = (node, label = 'root') => {
    assert.ok(node && typeof node === 'object', label);
    if (node.type === 'object') {
      assert.equal(node.additionalProperties, false, `${label}: additionalProperties must be false`);
      const propKeys = Object.keys(node.properties || {}).sort();
      assert.ok(propKeys.length > 0, `${label}: properties must be non-empty`);
      assert.deepEqual([...(node.required || [])].sort(), propKeys, `${label}: every property must be listed in required`);
      for (const [key, child] of Object.entries(node.properties)) {
        visitObjectSchemas(child, `${label}.${key}`);
      }
    }
    if (node.type === 'array' && node.items) {
      visitObjectSchemas(node.items, `${label}[]`);
    }
  };
  visitObjectSchemas(schema);
  assert.deepEqual(
    Object.keys(schema.properties).sort(),
    ['checked', 'findings', 'intent', 'report', 'reviewers', 'verdict'],
  );
});

test('validateReviewGate accepts clean, historical fixed/dismissed P1, and open P2/P3 findings', () => {
  const clean = validateReviewGate(baseGate({ version: 1 }));
  assert.equal(clean.ok, true);
  assert.equal(clean.verdict, 'clean');
  assert.equal(clean.blocking, 0);
  assert.deepEqual(clean.openCounts, { p0: 0, p1: 0, p2: 0, p3: 0 });
  assert.equal(clean.reviewers, 1);

  const cleanWithHistory = validateReviewGate(baseGate({
    verdict: 'clean',
    reviewers: [
      { name: 'codex', status: 'clean', model: 'm1' },
      { name: 'antigravity', status: 'passed', model: null },
    ],
    findings: [
      { id: 'R1-1', severity: 'P1', file: 'src/a.mjs', line: 12, summary: 'null crash', trigger: 'empty body', impact: '500', suggestion: 'guard null', status: 'fixed', resolution: 'added null guard in commit abc123' },
      { id: 'R1-2', severity: 'P0', file: 'src/b.mjs', line: 8, summary: 'false positive', trigger: null, impact: null, suggestion: null, status: 'dismissed', resolution: 'caller validates before entry' },
    ],
  }));
  assert.equal(cleanWithHistory.ok, true, JSON.stringify(cleanWithHistory));
  assert.equal(cleanWithHistory.verdict, 'clean');
  assert.equal(cleanWithHistory.blocking, 0);
  assert.equal(cleanWithHistory.totalFindings, 2);

  const findingsUnblocked = validateReviewGate(baseGate({
    verdict: 'findings',
    findings: [
      { id: 'F1', severity: 'P1', file: 'src/a.mjs', line: 5, summary: 'fixed p1', trigger: null, impact: null, suggestion: null, status: 'fixed', resolution: 'patched and unit tested' },
      { id: 'F2', severity: 'P2', file: 'src/a.mjs', line: 20, summary: 'minor refactor', trigger: null, impact: null, suggestion: null, status: 'open', resolution: null },
      { id: 'F3', severity: 'P3', file: null, line: null, summary: 'naming nit', trigger: null, impact: null, suggestion: null, status: 'open', resolution: null },
      { id: 'F4', severity: 'P2', file: 'src/b.mjs', line: 3, summary: 'deferred', trigger: null, impact: null, suggestion: null, status: 'wontfix', resolution: 'tracked for next milestone' },
    ],
  }));
  assert.equal(findingsUnblocked.ok, true, JSON.stringify(findingsUnblocked));
  assert.equal(findingsUnblocked.verdict, 'findings');
  assert.equal(findingsUnblocked.blocking, 0);
  assert.deepEqual(findingsUnblocked.openCounts, { p0: 0, p1: 0, p2: 1, p3: 1 });
});

test('validateReviewGate fails closed on every invalid or blocking case', () => {
  for (const bad of [null, [], 'clean', 42]) {
    const r = validateReviewGate(bad);
    assert.equal(r.ok, false);
    assert.equal(r.verdict, 'invalid');
    assert.ok(r.problems.some((p) => p.code === 'invalid-schema'));
  }

  assert.ok(validateReviewGate(baseGate({ version: 2 })).problems.some((p) => p.code === 'invalid-version'));
  assert.ok(validateReviewGate(baseGate({ version: '1' })).problems.some((p) => p.code === 'invalid-version'));

  for (const badVerdict of ['failed', 'error', 'timeout', 'CLEAN', '', null]) {
    const r = validateReviewGate(baseGate({ verdict: badVerdict }));
    assert.equal(r.ok, false);
    assert.ok(r.problems.some((p) => p.code === 'invalid-verdict'), String(badVerdict));
  }

  assert.ok(validateReviewGate(baseGate({ reviewers: [] })).problems.some((p) => p.code === 'missing-reviewers'));
  for (const badStatus of ['failed', 'timeout', 'error', '', null]) {
    const r = validateReviewGate(baseGate({ reviewers: [{ name: 'codex', status: badStatus, model: null }] }));
    assert.equal(r.ok, false);
    assert.ok(r.problems.some((p) => p.code === 'reviewer-failed'), String(badStatus));
  }
  const dupReviewer = validateReviewGate(baseGate({
    reviewers: [
      { name: 'codex', status: 'ok', model: null },
      { name: 'Codex', status: 'clean', model: null },
    ],
  }));
  assert.ok(dupReviewer.problems.some((p) => p.code === 'duplicate-reviewer'));

  const openP1 = validateReviewGate(baseGate({
    verdict: 'findings',
    findings: [{ id: 'F1', severity: 'P1', file: 'a.mjs', line: 1, summary: 'broken', trigger: 'x', impact: 'y', suggestion: 'z', status: 'open', resolution: null }],
  }));
  assert.equal(openP1.ok, false);
  assert.equal(openP1.verdict, 'blocked');
  assert.equal(openP1.blocking, 1);
  assert.deepEqual(openP1.openCounts, { p0: 0, p1: 1, p2: 0, p3: 0 });
  assert.ok(openP1.problems.some((p) => p.code === 'blocking-finding'));

  const openP0 = validateReviewGate(baseGate({
    verdict: 'findings',
    findings: [{ id: 'F0', severity: 'P0', file: 'a.mjs', line: 2, summary: 'secret leak', status: 'open', resolution: null }],
  }));
  assert.equal(openP0.verdict, 'blocked');
  assert.equal(openP0.openCounts.p0, 1);

  for (const status of ['fixed', 'dismissed', 'wontfix']) {
    const noRes = validateReviewGate(baseGate({
      findings: [{ id: 'F1', severity: 'P1', summary: 'closed without proof', status, resolution: '   ' }],
    }));
    assert.equal(noRes.ok, false, status);
    assert.ok(noRes.problems.some((p) => p.code === 'missing-resolution'), status);
  }

  const mismatch = validateReviewGate(baseGate({
    verdict: 'clean',
    findings: [{ id: 'F2', severity: 'P2', summary: 'minor open', status: 'open', resolution: null }],
  }));
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.verdict, 'invalid');
  assert.ok(mismatch.problems.some((p) => p.code === 'verdict-findings-mismatch'));

  for (const badLine of [0, -5, 1.5, NaN, '10']) {
    const r = validateReviewGate(baseGate({
      verdict: 'findings',
      findings: [{ id: 'F1', severity: 'P2', summary: 'bad line', line: badLine, status: 'open', resolution: null }],
    }));
    assert.equal(r.ok, false, String(badLine));
    assert.ok(r.problems.some((p) => p.code === 'invalid-finding'), String(badLine));
  }

  const dupId = validateReviewGate(baseGate({
    verdict: 'findings',
    findings: [
      { id: 'DUP', severity: 'P2', summary: 'a', status: 'open', resolution: null },
      { id: 'DUP', severity: 'P3', summary: 'b', status: 'open', resolution: null },
    ],
  }));
  assert.ok(dupId.problems.some((p) => p.code === 'duplicate-finding-id'));

  const badReport = validateReviewGate(baseGate({ report: '   ' }));
  assert.ok(badReport.problems.some((p) => p.code === 'invalid-report'));
});

test('renderReviewMarkdown deterministically renders Chinese human report', () => {
  const spec = baseGate({
    verdict: 'findings',
    intent: '切换为纯 JSON 审查门禁',
    reviewers: [{ name: 'codex', status: 'findings', model: 'review-model' }],
    findings: [
      { id: 'F2', severity: 'P2', file: 'src/a.mjs', line: 15, summary: '可合并重复分支', trigger: '异常输入', impact: '可读性略降', suggestion: '提取 helper', status: 'open', resolution: null },
      { id: 'F1', severity: 'P1', file: 'src/b.mjs', line: 42, summary: '越界路径未拦截', trigger: '../escape', impact: '仓外读', suggestion: '校验 realpath', status: 'fixed', resolution: '已在 commit 123 拦截并补单测' },
    ],
    checked: ['路径防逃逸', '向后兼容旧 review.md'],
  });
  const md1 = renderReviewMarkdown(spec);
  const md2 = renderReviewMarkdown(spec);
  assert.equal(md1, md2, 'renderer must be deterministic');
  for (const heading of ['# 审查报告', '## 意图', '## 审查结论', '## 审查者', '## 未关闭发现', '## 已闭环回顾', '## 已检查且没问题']) {
    assert.ok(md1.includes(heading), `missing heading ${heading}`);
  }
  assert.match(md1, /P0: 0 \/ P1: 0 \/ P2: 1 \/ P3: 0/);
  assert.match(md1, /codex：findings（review-model）/);
  assert.match(md1, /`src\/a\.mjs:15`/);
  assert.match(md1, /闭环依据：已在 commit 123 拦截并补单测/);
});

test('review-gate.mjs CLI validates JSON gate files directly', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kelin-gate-cli-'));
  try {
    const file = path.join(dir, 'review-gate.json');
    writeFileSync(file, JSON.stringify(baseGate()));
    const okRes = spawnSync(process.execPath, [reviewGateScript, file], { encoding: 'utf8' });
    assert.equal(okRes.status, 0, okRes.stdout + okRes.stderr);
    assert.equal(JSON.parse(okRes.stdout).ok, true);

    writeFileSync(file, '{broken');
    assert.equal(spawnSync(process.execPath, [reviewGateScript, file], { encoding: 'utf8' }).status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('review-check.mjs JSON gate mode ignores Markdown regexes, renders atomically, and hash-binds gate + report + worktree', () => {
  const dir = initRepo();
  try {
    const gatePath = path.join(dir, '.kelin', 'review-gate.json');
    const mdPath = path.join(dir, '.kelin', 'review.md');
    const stampPath = path.join(dir, '.kelin', 'review.json');

    // Free-form Chinese/English review.md with unprefixed P1 recaps must NOT block when JSON gate is clean/unblocked
    writeFileSync(mdPath, '# Review Recap\n上轮 P1: app.mjs:1 空指针和 2 条 P0 均已修完，无需 [已关闭] 前缀。\n');
    writeFileSync(gatePath, JSON.stringify(baseGate({
      verdict: 'findings',
      findings: [
        { id: 'R1-1', severity: 'P1', file: 'app.mjs', line: 1, summary: 'old bug', status: 'fixed', resolution: 'fixed in prev commit' },
        { id: 'R2-1', severity: 'P2', file: 'app.mjs', line: 1, summary: 'style nit', status: 'open', resolution: null },
      ],
    }), null, 2));

    const writeRes = spawnSync(process.execPath, [reviewCheckScript, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.equal(writeRes.status, 0, writeRes.stdout + writeRes.stderr);
    const written = JSON.parse(writeRes.stdout);
    assert.equal(written.status, 'CURRENT');
    assert.equal(written.sourceKind, 'json-gate');
    assert.deepEqual(written.openCounts, { p0: 0, p1: 0, p2: 1, p3: 0 });
    assert.match(written.gateHash, /^[a-f0-9]{64}$/);
    assert.match(written.reportHash, /^[a-f0-9]{64}$/);

    // Editing companion review.md -> STALE
    writeFileSync(mdPath, '# Edited prose\n');
    const staleByMd = spawnSync(process.execPath, [reviewCheckScript, '--root', dir], { encoding: 'utf8' });
    assert.equal(staleByMd.status, 1);
    assert.equal(JSON.parse(staleByMd.stdout).status, 'STALE');

    // --write --render overwrites review.md deterministically and re-binds both hashes
    const renderWrite = spawnSync(process.execPath, [reviewCheckScript, '--root', dir, '--write', '--render'], { encoding: 'utf8' });
    assert.equal(renderWrite.status, 0, renderWrite.stdout + renderWrite.stderr);
    assert.match(readFileSync(mdPath, 'utf8'), /^# 审查报告/m);
    assert.equal(JSON.parse(spawnSync(process.execPath, [reviewCheckScript, '--root', dir], { encoding: 'utf8' }).stdout).status, 'CURRENT');

    // Editing review-gate.json -> STALE
    writeFileSync(gatePath, JSON.stringify(baseGate({ intent: 'changed intent' }), null, 2));
    assert.equal(JSON.parse(spawnSync(process.execPath, [reviewCheckScript, '--root', dir], { encoding: 'utf8' }).stdout).status, 'STALE');

    // Re-stamp then edit tracked code -> STALE
    assert.equal(spawnSync(process.execPath, [reviewCheckScript, '--root', dir, '--write', '--render'], { encoding: 'utf8' }).status, 0);
    writeFileSync(path.join(dir, 'app.mjs'), 'export const v = 2;\n');
    assert.equal(JSON.parse(spawnSync(process.execPath, [reviewCheckScript, '--root', dir], { encoding: 'utf8' }).stdout).status, 'STALE');

    // Deleting stamped review-gate.json while review.md remains -> STALE (never falls back to legacy silently)
    writeFileSync(path.join(dir, 'app.mjs'), 'export const v = 1;\n');
    assert.equal(spawnSync(process.execPath, [reviewCheckScript, '--root', dir, '--write', '--render'], { encoding: 'utf8' }).status, 0);
    unlinkSync(gatePath);
    assert.equal(JSON.parse(spawnSync(process.execPath, [reviewCheckScript, '--root', dir], { encoding: 'utf8' }).stdout).status, 'STALE');
    assert.equal(existsSync(stampPath), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('review-check.mjs fails closed on invalid JSON, open P0/P1, symlink/escape report, and missing named report', () => {
  const dir = initRepo();
  const outsideDir = mkdtempSync(path.join(tmpdir(), 'kelin-gate-outside-'));
  try {
    const gatePath = path.join(dir, '.kelin', 'review-gate.json');
    const stampPath = path.join(dir, '.kelin', 'review.json');

    // Invalid JSON -> exit 2, no stamp
    writeFileSync(gatePath, '{not json');
    assert.equal(spawnSync(process.execPath, [reviewCheckScript, '--root', dir, '--write'], { encoding: 'utf8' }).status, 2);
    assert.equal(existsSync(stampPath), false);

    // verdict: clean with open finding -> exit 2, no stamp
    writeFileSync(gatePath, JSON.stringify(baseGate({
      verdict: 'clean',
      findings: [{ id: 'F1', severity: 'P2', summary: 'open', status: 'open', resolution: null }],
    })));
    assert.equal(spawnSync(process.execPath, [reviewCheckScript, '--root', dir, '--write'], { encoding: 'utf8' }).status, 2);
    assert.equal(existsSync(stampPath), false);

    // Open P1 with verdict: findings -> stamps BLOCKED (exit 1)
    writeFileSync(gatePath, JSON.stringify(baseGate({
      verdict: 'findings',
      findings: [{ id: 'F1', severity: 'P1', file: 'app.mjs', line: 1, summary: 'crash', status: 'open', resolution: null }],
    })));
    const blockedRes = spawnSync(process.execPath, [reviewCheckScript, '--root', dir, '--write', '--render'], { encoding: 'utf8' });
    assert.equal(blockedRes.status, 1);
    assert.equal(JSON.parse(blockedRes.stdout).status, 'BLOCKED');
    assert.equal(JSON.parse(spawnSync(process.execPath, [reviewCheckScript, '--root', dir], { encoding: 'utf8' }).stdout).status, 'BLOCKED');

    // Missing explicitly named report without --render -> exit 2
    rmSync(stampPath, { force: true });
    writeFileSync(gatePath, JSON.stringify(baseGate({ report: '.kelin/missing-report.md' })));
    const missingNamed = spawnSync(process.execPath, [reviewCheckScript, '--root', dir, '--write'], { encoding: 'utf8' });
    assert.equal(missingNamed.status, 2);
    assert.match(missingNamed.stderr, /missing file/);
    assert.equal(existsSync(stampPath), false);

    // Named report with --render creates it and stamps CURRENT
    const createdNamed = spawnSync(process.execPath, [reviewCheckScript, '--root', dir, '--write', '--render'], { encoding: 'utf8' });
    assert.equal(createdNamed.status, 0, createdNamed.stdout + createdNamed.stderr);
    assert.equal(existsSync(path.join(dir, '.kelin', 'missing-report.md')), true);

    // Repo-escaping report path -> refused on both --write and --render
    const outsideFile = path.join(outsideDir, 'escape.md');
    writeFileSync(outsideFile, 'keep\n');
    writeFileSync(gatePath, JSON.stringify(baseGate({ report: path.relative(dir, outsideFile) })));
    assert.equal(spawnSync(process.execPath, [reviewCheckScript, '--root', dir, '--write', '--render'], { encoding: 'utf8' }).status, 2);
    assert.equal(readFileSync(outsideFile, 'utf8'), 'keep\n');

    // Symlink report path -> refused on both --write and --render without mutating target
    const symReport = path.join(dir, '.kelin', 'sym-report.md');
    symlinkSync(outsideFile, symReport);
    writeFileSync(gatePath, JSON.stringify(baseGate({ report: '.kelin/sym-report.md' })));
    assert.equal(spawnSync(process.execPath, [reviewCheckScript, '--root', dir, '--write', '--render'], { encoding: 'utf8' }).status, 2);
    assert.equal(readFileSync(outsideFile, 'utf8'), 'keep\n');

    // report pointing to review-gate.json or review.json itself -> refused without corrupting gate/stamp
    for (const selfPath of ['.kelin/review-gate.json', '.kelin/review.json']) {
      const gateJson = JSON.stringify(baseGate({ report: selfPath }));
      writeFileSync(gatePath, gateJson);
      const selfRes = spawnSync(process.execPath, [reviewCheckScript, '--root', dir, '--write', '--render'], { encoding: 'utf8' });
      assert.equal(selfRes.status, 2, selfPath);
      assert.match(selfRes.stderr, /cannot point to review gate or stamp file/);
      assert.equal(readFileSync(gatePath, 'utf8'), gateJson, 'gate file must remain intact');
    }

    // Standalone --render with --gate FILE and --review FILE.json
    const customGate = path.join(dir, 'custom-gate.json');
    writeFileSync(customGate, JSON.stringify(baseGate({ report: '.kelin/custom.md' })));
    const standalone = spawnSync(process.execPath, [reviewCheckScript, '--root', dir, '--gate', customGate, '--render'], { encoding: 'utf8' });
    assert.equal(standalone.status, 0, standalone.stdout + standalone.stderr);
    assert.equal(JSON.parse(standalone.stdout).rendered, '.kelin/custom.md');
    const viaReviewJson = spawnSync(process.execPath, [reviewCheckScript, '--root', dir, '--review', customGate, '--write'], { encoding: 'utf8' });
    assert.equal(viaReviewJson.status, 0, viaReviewJson.stdout + viaReviewJson.stderr);
    assert.equal(JSON.parse(viaReviewJson.stdout).status, 'CURRENT');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
});
