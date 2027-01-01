import test from 'node:test';
import assert from 'node:assert/strict';
import { cli, file, root } from './factory-cli.mjs';
import { readdirSync } from 'node:fs';
import { digest } from '../skills/kelin-mode/scripts/work-order.mjs';
import { landing } from './landing-data.mjs';
for (const script of ['skills/kelin-ship/scripts/merge-lane.mjs','skills/kelin-watch/scripts/watch.mjs']) test(script, () => {
  const run = (data,ok=true) => cli(script,['--landing',file(data)],ok);
  for (const n of [1,2]) {
    const data = landing(n);
    const {heads,baseRefOid} = data;
    const required = data.required = ['Unit tests (22)','build / tests'];
    data.testedComboDigest = digest({baseRefOid,heads,required});
    data.checks.forEach((c,i) => Object.assign(c,{name:required[i],testedComboDigest:data.testedComboDigest}));
    assert.equal(run(data).action,n===1?'solo':'batch');
    for (const name of ['Unit tests (21)',required[1]]) {
      data.checks[0].name = name;
      assert.equal(run(data,false).action,'retest');
    }
  }
  assert.equal(run(landing(3)).action,'batch');
  const files = readdirSync(root);
  for (const mutate of [d=>d.heads.reverse(),d=>d.heads[0].headRefOid='b'.repeat(40),d=>d.baseRefOid='b'.repeat(40),
    d=>d.checks.pop(),d=>d.checks[1].conclusion='PENDING',d=>d.heads[0].core=true,d=>delete d.queueSeconds]) {
    const data=landing(); mutate(data); run(data,false);
  }
  run(landing(4),false);
  const data=landing(); data.checks[0].conclusion='FAILURE';
  const split=run(data,false); assert.equal(split.action,'split');
  const rest={...landing(1),previous:split}; run(rest,false);
  assert.equal(run({...rest,consumed:split.receipt}).action,'solo');
  assert.deepEqual(readdirSync(root),files);
});
