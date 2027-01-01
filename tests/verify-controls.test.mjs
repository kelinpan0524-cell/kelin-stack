import test from 'node:test';
import assert from 'node:assert/strict';
import { cli, file } from './factory-cli.mjs';
import { spec } from './export-spec.mjs';
import { digest } from '../skills/kelin-mode/scripts/work-order.mjs';
const verify = ({check,env}, ok = true) => cli('skills/kelin-verify/scripts/run-acceptance.mjs', [file({checks:[check]}),'--root','.','--json'],ok,env);
test('a repeated truncation or unrelated mismatch cannot certify other faults', () => {
  for (const [bad,fault] of [['[rows[0].id]','duplicate'], ['["extra"]','truncate']]) {
    const {check,env} = spec();
    check.cmd = `node -e 'const {rows,filter}=JSON.parse(process.env.CONTROL_INPUT);`
      + `const ids=process.env.CONTROL_CASE==="normal"?rows.filter(r=>r.group===filter).map(r=>r.id):${bad};`
      + `require("node:fs").writeFileSync(process.env.CONTROL_OUTPUT,JSON.stringify({feature:"paginated-export",columns:["id"],filter,ids}))'`;
    env.KELIN_ASSERTION = digest(check);
    const report = verify({check,env},false);
    assert.notEqual(report.verdict,'VERIFIED');
    const last = report.rows[0].controls.cases.at(-1);
    assert.deepEqual([last.name,last.actual],[fault,'UNEXPECTED_MULTISET']);
  }
});
test('one independent assertion detects three broken exports', () => {
  const report = verify(spec());
  assert.equal(report.verdict,'VERIFIED');
  assert.deepEqual(report.rows[0].controls.cases.map(c => c.actual), ['PASS', ...Array(3).fill('MULTISET_MISMATCH')]);
  assert.equal(report.rows[0].controls.candidate, report.worktreeFingerprint);
  assert.equal(new Set(report.rows[0].controls.cases.map(c => c.expectedIdsHash)).size,4);
  verify(spec('', ['DEMO-01','DEMO-02','DEMO-03'], ['truncate','duplicate','wrong-filter']));
  verify(spec('Z', [], ['wrong-filter']));
  verify(spec('Z', [], ['duplicate','wrong-filter']),false);
});
test('no proof from unrelated exits, empty runs, stale samples, timeouts or self', () => {
  for (const change of [{cmd:'true'},{cmd:'exit 1'},{cmd:'missing-export-tool'},{cmd:'sleep 1',timeoutMs:10},{skipped:true,skipReason:'none'}]) {
    const {check,env} = spec(); Object.assign(check,change); env.KELIN_ASSERTION = digest(check);
    verify({check,env},false);
  }
  for (const override of [{KELIN_VERIFIER:''},{KELIN_VERIFIER:'writer'},{KELIN_CANDIDATE:'stale'},{KELIN_ASSERTION:'stale'}]) {
    const {check,env} = spec(); verify({check,env:{...env,...override}},false);
  }
});
