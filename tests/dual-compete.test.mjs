import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cli, file, delegate, root } from './factory-cli.mjs';
import { contest } from './contest-data.mjs';
import { digest } from '../skills/kelin-mode/scripts/work-order.mjs';
const packet = (data,ok=true) => cli(delegate,['run','--host','hermes','--compete',file(data)],ok,{KELIN_RULES:digest(data.rules)});
function judge(data, scores, ok=true, reviewer='third') {
  const { packetHash } = packet(data);
  return cli('skills/kelin-review/scripts/review-check.mjs',['--compete',file({...data,packetHash,scores})],ok,{KELIN_REVIEWER:reviewer,KELIN_RULES:digest(data.rules)});
}
function gitChanges(source) {
  const data = contest();
  const cwd = mkdtempSync(join(root,'patch-'));
  writeFileSync(join(cwd,'lib.js'),source);
  for (const [i,args] of [['/dev/null','lib.js'],['lib.js','/dev/null']].entries()) {
    const git = spawnSync('git',['diff','--no-index','--no-color','--no-ext-diff',...args],{cwd,encoding:'utf8'});
    assert.equal(git.status,1,git.stderr);
    data.candidates[i].diff = git.stdout;
  }
  return data;
}
test('Git null device is allowed only in add/delete headers', () => {
  const data = gitChanges('const count = 2;\n');
  assert.equal(judge(data,[[5,5],[5,5]]).result,'tie');
  for (const line of ['--- /dev/null','+++ /dev/null','+/dev/null','--- /dev/null.bak']) {
    const bad = structuredClone(data);
    bad.candidates[0].diff += line;
    packet(bad,false);
  }
});

const marker = '\\ No newline at end of file';
test('Git additions and deletions preserve missing final newline', () => {
  const data = gitChanges('const n = 3;\nexport default n;');
  for (const c of data.candidates) assert.ok(c.diff.endsWith(marker+'\n'));
  for (const {diff} of packet(data).packet) assert.ok(diff.includes(marker));
  assert.equal(judge(data,[[5,5],[5,5]]).result,'tie');
});
test('newline marker must be exact and follow the last line of its hunk side', () => {
  for (const diff of [
    `+text\n${marker}`, `@@ -0,0 +1 @@\n${marker}\n+text`,
    `@@ -0,0 +1,2 @@\n+text\n${marker}\n+more`,
    `@@ -0,0 +1 @@\n+text\n+extra\n${marker}`,
    ...[`${marker} `, `${marker}\n${marker}`, '\\other', '+C:\\tmp', '+alpha', '+/private/file']
      .map(line => `@@ -0,0 +1 @@\n+text\n${line}`),
  ]) {
    const data = contest();
    data.candidates[0].diff = diff;
    packet(data,false);
  }
});
test('blind packet and stable winner only', () => {
  const data = contest();
  assert.doesNotMatch(JSON.stringify(packet(data)), /alpha|beta|tree0|method1/);
  assert.equal(judge(data,[[8,5],[5,8]]).result,'winner');
  assert.equal(judge(data,[[8,5],[8,5]]).result,'tie');
  assert.equal(judge(data,[[5,5],[5,5]]).result,'tie');
  judge(data,[[5,5],[5,5]],false,'alpha');
  for (const c of data.candidates) c.metrics.safe=false;
  assert.equal(judge(data,[[8,5],[5,8]]).result,'both_fail');
});
test('real relative Git hunks survive blind review without section context', () => {
  const data = contest();
  for (const c of data.candidates) {
    const cwd = mkdtempSync(join(root, 'build-'));
    writeFileSync(join(cwd,'old.js'), 'export const n = 0;\n');
    writeFileSync(join(cwd,'new.js'), 'export const n = 1;\n');
    const git = spawnSync('git',['diff','--no-index','--no-color','--no-ext-diff','old.js','new.js'],{cwd,encoding:'utf8'});
    assert.equal(git.status,1,git.stderr);
    assert.match(git.stdout,/^@@ -1 \+1 @@$/m);
    c.diff = git.stdout;
  }
  data.candidates[1].diff = data.candidates[1].diff.replace('@@\n','@@ alpha@private /private/source\n');
  const result = packet(data);
  assert.doesNotMatch(JSON.stringify(result),/alpha|private/);
  for (const {diff} of result.packet) {
    for (const line of ['--- a/old.js','+++ b/new.js','@@ -1 +1 @@','-export const n = 0;','+export const n = 1;']) assert.ok(diff.includes(line));
  }
  assert.equal(judge(data,[[7,7],[7,7]]).result,'tie');
  judge(data,[[7,7],[7,7]],false,'beta');
  for (const line of ['+name@example.org','@@ fake @@','+Author: me','+/private/source','+alpha','+a<b','+'+'x'.repeat(160)]) {
    const bad = structuredClone(data);
    bad.candidates[0].diff += line;
    packet(bad,false);
  }
});
test('reject leaks, budget drift, shared roots and overlapping writers', () => {
  for (const override of [{diff:'+Author: me'},{diff:'+/Users/test/file'},{diff:'+alpha'}, {workspace:'tree0'}, {start:1},{end:999},{rulesHash:'old'}]) {
    const data=contest(); Object.assign(data.candidates[1],override); packet(data,false);
  }
});
