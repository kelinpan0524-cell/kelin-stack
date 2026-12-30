import assert from 'node:assert/strict';
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { auditSkillsAndDocs, redactSnapshotContent } from '../skills/kelin-neat/scripts/skill-audit.mjs';

const script = path.resolve(import.meta.dirname, '..', 'skills', 'kelin-neat', 'scripts', 'skill-audit.mjs');
const fakeSk = ['sk', '-', 'audit1234567890abcdef12345'].join('');
const fakePhone = ['139', '1234', '5678'].join('');
const fakeJsonTok = ['demo', '_', 'snap_tok_987654'].join('');
const fakeJsonPwd = ['demo', '_', 'snap_pwd_987654'].join('');

function makeTemp(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'kelin-skill-audit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeFile(file, body) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body, 'utf8');
}

test('clean skills dir reports active vs silent description totals and early exit', (t) => {
  const dir = makeTemp(t);
  const skills = path.join(dir, 'skills');
  writeFile(path.join(skills, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Short active skill.\n---\n\n# Alpha\n');
  writeFile(path.join(skills, 'beta', 'SKILL.md'), '---\nname: beta\ndescription: Silent opt-in helper.\ndisable-model-invocation: true\n---\n\n# Beta\n');

  const report = auditSkillsAndDocs({ skillsDirs: [skills] });
  assert.equal(report.ok, true);
  assert.equal(report.totalSkills, 2);
  assert.equal(report.activeSkills, 1);
  assert.equal(report.silentSkills, 1);
  assert.equal(report.activeDescChars, 'Short active skill.'.length);
  assert.equal(report.silentDescChars, 'Silent opt-in helper.'.length);
  assert.equal(report.earlyExitRecommended, true);
  assert.equal(report.findings.length, 0);
});

test('dirty skills and docs trigger expected checks, orphan detection and redacted snapshot', (t) => {
  const dir = makeTemp(t);
  const skills = path.join(dir, 'skills');
  const docs = path.join(dir, 'docs');
  const snap = path.join(dir, 'snapshot.md');

  writeFile(path.join(skills, 'bad', 'SKILL.md'), [
    '---',
    'name: wrong-name',
    `description: ${'d'.repeat(180)}`,
    '---',
    '',
    '# Title',
    '# Title',
    '[missing](refs/missing.md)',
    `leak=${fakeSk} tel=${fakePhone}`,
    ...Array.from({ length: 225 }, (_, i) => `line ${i}`),
  ].join('\n'));

  writeFile(path.join(docs, 'index.md'), '# Index\n\n- [linked](a.md)\n- [[b]]\n');
  writeFile(path.join(docs, 'a.md'), '# A\n\nOk note.\n');
  writeFile(path.join(docs, 'b.md'), '# B\n\nWiki-linked note.\n');
  writeFile(path.join(docs, 'orphan.md'), `# Orphan\n\n${fakeSk}\n{"access_token": "${fakeJsonTok}", "password": "${fakeJsonPwd}"}\n`);

  const report = auditSkillsAndDocs({ skillsDirs: [skills], docsDirs: [docs], snapshot: snap });
  assert.equal(report.ok, false);
  assert.equal(report.earlyExitRecommended, false);
  const codes = new Set(report.findings.map((f) => f.code));
  for (const expected of ['name-mismatch', 'description-too-long', 'body-too-long', 'duplicate-heading', 'broken-link', 'secret-hit', 'orphaned-note']) {
    assert.ok(codes.has(expected), `missing finding code: ${expected}`);
  }
  const orphanDetails = report.findings.filter((f) => f.code === 'orphaned-note').map((f) => f.detail);
  assert.deepEqual(orphanDetails, ['docs/orphan.md']);
  assert.ok(report.snapshotRedactions >= 5);
  const snapText = readFileSync(snap, 'utf8');
  assert.match(snapText, /=== skills\/bad\/SKILL\.md ===/);
  assert.match(snapText, /=== docs\/orphan\.md ===/);
  assert.ok(!snapText.includes(fakeSk));
  assert.ok(!snapText.includes(fakePhone));
  assert.ok(!snapText.includes(fakeJsonTok));
  assert.ok(!snapText.includes(fakeJsonPwd));
  assert.match(snapText, /\[REDACTED_SECRET\]/);
  assert.match(snapText, /\[REDACTED_PII\]/);
  assert.ok(redactSnapshotContent(fakeSk).text.includes('[REDACTED_SECRET]'));
  const phrase = ['blue', 'river', 'stone', '42'].join(' ');
  const passDir = path.join(makeTemp(t), 'pass-docs');
  const passSnap = path.join(makeTemp(t), 'pass-snap.md');
  writeFile(path.join(passDir, 'cred.md'), `# Cred\n\n{"password": "${phrase}"}\n`);
  const passReport = auditSkillsAndDocs({ docsDirs: [passDir], snapshot: passSnap });
  assert.equal(passReport.ok, false);
  assert.ok(passReport.findings.some((f) => f.code === 'secret-hit'));
  assert.equal(passReport.snapshotRedactions, 1);
  assert.ok(!readFileSync(passSnap, 'utf8').includes('blue'));
  assert.ok(!readFileSync(passSnap, 'utf8').includes('42'));
  assert.ok(redactSnapshotContent(`{"access_token":"${fakeJsonTok}"}`).text.includes('[REDACTED_SECRET]'));
});

test('symlinked skill directory is recorded in skippedSymlinks and disables early exit', (t) => {
  const dir = makeTemp(t);
  const target = path.join(dir, 'target-skill');
  const skills = path.join(dir, 'skills');
  writeFile(path.join(target, 'SKILL.md'), '---\nname: linked\ndescription: Linked skill.\n---\n\n# Linked\n');
  mkdirSync(skills, { recursive: true });
  symlinkSync(target, path.join(skills, 'linked'));

  const report = auditSkillsAndDocs({ skillsDirs: [skills] });
  assert.equal(report.totalSkills, 0);
  assert.deepEqual(report.skippedSymlinks, ['skills/linked']);
  assert.equal(report.earlyExitRecommended, false);
});

test('CLI rejects missing inputs, invalid numbers and symlink snapshot targets', (t) => {
  const dir = makeTemp(t);
  const skills = path.join(dir, 'skills');
  writeFile(path.join(skills, 'ok', 'SKILL.md'), '---\nname: ok\ndescription: Valid skill.\n---\n\n# Ok\n');

  assert.equal(spawnSync(process.execPath, [script], { encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(process.execPath, [script, '--skills', skills, '--max-desc', 'zero'], { encoding: 'utf8' }).status, 2);

  const realTarget = path.join(dir, 'real.md');
  writeFile(realTarget, 'existing\n');
  const symSnap = path.join(dir, 'link.md');
  symlinkSync(realTarget, symSnap);
  const symRes = spawnSync(process.execPath, [script, '--skills', skills, '--snapshot', symSnap], { encoding: 'utf8' });
  assert.equal(symRes.status, 2);
});
