import assert from 'node:assert/strict';
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { matchesWorkspace, parseTranscriptLines, redactSensitive } from '../skills/kelin-reflect/scripts/mine-history.mjs';

const script = path.resolve(import.meta.dirname, '..', 'skills', 'kelin-reflect', 'scripts', 'mine-history.mjs');
const fakeSk = ['sk', '-', 'test1234567890abcdef123456'].join('');
const fakeGh = ['ghp', '_', 'ABCDEFGHIJKLMNOPQRST123456'].join('');
const fakePhone = ['138', '0013', '8000'].join('');
const fakeId = ['110101', '19900101', '1234'].join('');

function makeTemp(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'kelin-mine-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeJsonl(file, entries, mtime = null) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`, 'utf8');
  if (mtime) utimesSync(file, mtime, mtime);
}

const fakeJsonTok = ['demo', '_', 'json_token_987654'].join('');
const fakeJsonPwd = ['demo', '_', 'json_pass_987654'].join('');

test('redactSensitive masks keys, tokens, JSON quoted credentials, passphrases with spaces/semicolons, phones and IDs', () => {
  const phrase = ['blue', 'river', 'stone', '42'].join(' ');
  const semiPhrase = ['a1;b2', 'c3\\"d4'].join(' ');
  const sample = `key=${fakeSk} tok=${fakeGh} api_key="mysecretvalue999" {"access_token": "${fakeJsonTok}", "password": "${fakeJsonPwd}"} {"password": "${phrase}"} {"secret": "${semiPhrase}"} tel=${fakePhone} id=${fakeId}`;
  const out = redactSensitive(sample);
  assert.ok(out.count >= 9);
  assert.ok(!out.text.includes(fakeSk));
  assert.ok(!out.text.includes(fakeGh));
  assert.ok(!out.text.includes('mysecretvalue999'));
  assert.ok(!out.text.includes(fakeJsonTok));
  assert.ok(!out.text.includes(fakeJsonPwd));
  assert.ok(!out.text.includes('blue'));
  assert.ok(!out.text.includes('stone'));
  assert.ok(!out.text.includes('a1;b2'));
  assert.ok(!out.text.includes(fakePhone));
  assert.ok(!out.text.includes(fakeId));
  assert.match(out.text, /\[REDACTED_SECRET\]/);
  assert.match(out.text, /\[REDACTED_PII\]/);
});

test('parseTranscriptLines handles Antigravity, Codex and Claude Code with asymmetric truncation', () => {
  const agy = [
    JSON.stringify({ type: 'SYSTEM_MESSAGE', content: 'system noise ignored' }),
    JSON.stringify({ type: 'USER_INPUT', cwd: '/proj/app', content: `请修复导出最后一行丢失的问题 ${'U'.repeat(200)}` }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', content: null }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', content: `好的我来检查并处理这个导出逻辑 ${'A'.repeat(200)}` }),
  ].join('\n');
  const agyParsed = parseTranscriptLines(agy, { userChars: 80, assistantChars: 30, minChars: 12 });
  assert.deepEqual(agyParsed.workspaces, ['/proj/app']);
  assert.equal(agyParsed.messages.length, 2);
  assert.ok(agyParsed.messages[0].startsWith('[USER]: '));
  assert.ok(agyParsed.messages[0].length <= 92);
  assert.ok(agyParsed.messages[1].startsWith('[ASSISTANT]: '));
  assert.ok(agyParsed.messages[1].length <= 45);

  const codex = [
    JSON.stringify({ type: 'session_meta', payload: { cwd: '/proj/app' } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'developer prompt should skip' }] } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Codex user correction repeated again' }] } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Codex assistant reply acknowledged' }] } }),
  ].join('\n');
  const codexParsed = parseTranscriptLines(codex);
  assert.deepEqual(codexParsed.workspaces, ['/proj/app']);
  assert.equal(codexParsed.messages.length, 2);
  assert.ok(codexParsed.messages.every((m) => !m.includes('developer prompt')));

  const claude = [
    JSON.stringify({ type: 'user', isMeta: true, cwd: '/proj/app', message: { content: 'meta message must be skipped' } }),
    JSON.stringify({ type: 'user', cwd: '/proj/app', message: { content: '<system-reminder>reminder only ignored</system-reminder>' } }),
    JSON.stringify({ type: 'user', cwd: '/proj/app', message: { content: [{ type: 'text', text: 'Claude user note about flaky lint step' }] } }),
    JSON.stringify({ type: 'assistant', message: { content: 'Claude assistant confirmed root cause' } }),
  ].join('\n');
  const claudeParsed = parseTranscriptLines(claude);
  assert.equal(claudeParsed.messages.length, 2);
  assert.ok(claudeParsed.messages[0].includes('flaky lint'));

  const multiWs = JSON.stringify({ type: 'USER_INPUT', workspacePaths: ['/proj/a', '/proj/b'], content: 'mixed workspace paths array entry must be detected' });
  const multiParsed = parseTranscriptLines(multiWs);
  assert.deepEqual(multiParsed.workspaces, ['/proj/a', '/proj/b']);
  assert.deepEqual(matchesWorkspace(multiParsed.workspaces, '/proj/a'), { match: false, reason: 'mixed-workspace' });
});

test('matchesWorkspace blocks prefix collisions, mixed metadata and unscoped inputs by default', () => {
  assert.equal(matchesWorkspace(['/proj/a'], '/proj/a').match, true);
  assert.equal(matchesWorkspace(['/proj/a/sub'], '/proj/a').match, true);
  assert.equal(matchesWorkspace(['/proj/a-other'], '/proj/a').match, false);
  assert.deepEqual(matchesWorkspace(['/proj/a', '/proj/b'], '/proj/a'), { match: false, reason: 'mixed-workspace' });
  assert.deepEqual(matchesWorkspace([], '/proj/a'), { match: false, reason: 'missing-workspace' });
  assert.deepEqual(matchesWorkspace([], '/proj/a', { allowUnscoped: true }), { match: true, reason: 'unscoped-allowed' });
});

test('CLI enforces explicit inputs, filters workspace/date, batches output and redacts secrets before writing', (t) => {
  const dir = makeTemp(t);
  const logs = path.join(dir, 'logs');
  const out = path.join(dir, 'out');
  const wsA = path.join(dir, 'proj-a');
  const wsAOther = path.join(dir, 'proj-a-other');
  const wsB = path.join(dir, 'proj-b');
  mkdirSync(wsA, { recursive: true });
  mkdirSync(wsAOther, { recursive: true });
  mkdirSync(wsB, { recursive: true });

  const noInput = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(noInput.status, 2);

  const badDate = spawnSync(process.execPath, [script, '--dir', logs, '--from', '2026-02-30'], { encoding: 'utf8' });
  assert.equal(badDate.status, 2);

  const badNum = spawnSync(process.execPath, [script, '--dir', logs, '--user-chars', 'abc'], { encoding: 'utf8' });
  assert.equal(badNum.status, 2);

  const recent = new Date('2026-12-20T10:00:00Z');
  const old = new Date('2026-11-01T10:00:00Z');
  writeJsonl(path.join(logs, 'match1.jsonl'), [
    { type: 'USER_INPUT', cwd: wsA, content: `请记住不要用旧命令并脱敏 ${fakeSk} 和 ${fakePhone} 以及足够长的说明文字` },
    { type: 'PLANNER_RESPONSE', content: `好的，已确认并记录这个修正规则与验证方式 ${'x'.repeat(120)}` },
  ], recent);
  writeJsonl(path.join(logs, 'match2.jsonl'), [
    { type: 'USER_INPUT', cwd: path.join(wsA, 'pkg'), content: `另一个子目录会话，说明同样需要避免的重复错误模式与测试校验 ${'y'.repeat(120)}` },
  ], recent);
  writeJsonl(path.join(logs, 'prefix.jsonl'), [
    { type: 'USER_INPUT', cwd: wsAOther, content: `前缀相似但属于其他项目，绝不能被误纳入当前工程的挖掘输出中 ${'z'.repeat(120)}` },
  ], recent);
  writeJsonl(path.join(logs, 'mixed.jsonl'), [
    { type: 'USER_INPUT', cwd: wsA, content: `混排会话第一条来自工程A，内容足够长以通过最小长度过滤器 ${'m'.repeat(120)}` },
    { type: 'USER_INPUT', cwd: wsB, content: `混排会话第二条来自工程B，因此整份文件应当被默认隔离跳过 ${'n'.repeat(120)}` },
  ], recent);
  writeJsonl(path.join(logs, 'unscoped.jsonl'), [
    { type: 'USER_INPUT', content: `缺失 workspace 元数据的历史会话文件，默认应该跳过不导出 ${'u'.repeat(120)}` },
  ], recent);
  writeJsonl(path.join(logs, 'old.jsonl'), [
    { type: 'USER_INPUT', cwd: wsA, content: `太早的历史会话，应该被日期筛选参数直接过滤掉而不计入导出 ${'o'.repeat(120)}` },
  ], old);
  symlinkSync(path.join(logs, 'match1.jsonl'), path.join(logs, 'link.jsonl'));

  const res = spawnSync(process.execPath, [
    script, '--dir', logs, '--workspace', wsA, '--from', '2026-12-01', '--batches', '2', '--out', out, '--min-size', '10',
  ], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(res.stdout);
  assert.equal(report.exported, 2);
  assert.equal(report.skippedUnscoped, 1);
  assert.equal(report.skippedMixed, 1);
  assert.equal(report.skippedWorkspace, 1);
  assert.equal(report.skippedDate, 1);
  assert.equal(report.skippedSymlink, 1);
  assert.equal(report.batches, 2);
  assert.ok(report.redactions >= 2);
  for (const f of report.outFiles) {
    const content = readFileSync(f, 'utf8');
    assert.ok(!content.includes(fakeSk));
    assert.ok(!content.includes(fakePhone));
  }

  const resAllow = spawnSync(process.execPath, [
    script, '--dir', logs, '--workspace', wsA, '--allow-unscoped', '--from', '2026-12-01', '--min-size', '10',
  ], { encoding: 'utf8' });
  assert.equal(resAllow.status, 0, resAllow.stderr);
  assert.equal(JSON.parse(resAllow.stdout).exported, 3);

  const symOut = path.join(dir, 'sym-out');
  symlinkSync(wsB, symOut);
  const resSym = spawnSync(process.execPath, [script, '--dir', logs, '--out', symOut], { encoding: 'utf8' });
  assert.equal(resSym.status, 2);

  const resReuse = spawnSync(process.execPath, [
    script, '--dir', logs, '--workspace', wsA, '--from', '2026-12-01', '--batches', '1', '--out', out, '--min-size', '10',
  ], { encoding: 'utf8' });
  assert.equal(resReuse.status, 2);
  assert.match(resReuse.stderr, /must be empty/);

  const nestedOut = path.join(dir, 'nested-out');
  const outsideFile = path.join(dir, 'outside.txt');
  writeFileSync(outsideFile, 'keep-intact\n', 'utf8');
  mkdirSync(path.join(nestedOut, 'batches'), { recursive: true });
  symlinkSync(outsideFile, path.join(nestedOut, 'batches', 'batch_0.txt'));
  const resNestedSym = spawnSync(process.execPath, [script, '--dir', logs, '--out', nestedOut], { encoding: 'utf8' });
  assert.equal(resNestedSym.status, 2);
  assert.equal(readFileSync(outsideFile, 'utf8'), 'keep-intact\n');
});
