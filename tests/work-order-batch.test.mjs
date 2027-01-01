import test from 'node:test';
import assert from 'node:assert/strict';
import { cli, file, mode, delegate, root } from './factory-cli.mjs';
import { readFileSync } from 'node:fs';
const order = JSON.parse(readFileSync('docs/examples/study.json'));
test('scope and distinct artifacts survive case aliases', () => {
  admit([{...row,paths:['docs/Private/result.txt']}],false);
  for (const output of ['docs/RESULT.json','docs/PRIVATE/output']) cli(mode,['order',file({...order,output})],false);
  assert.equal(admit([{...row,paths:['docs/PrivateNotes/result.txt']}]).action,'admit');
});
const admit = (records, ok = true, cmd = 'run') => cli(delegate, [cmd,'--host','hermes','--workspace',root,'--board',file({ version:1, capturedAt:new Date().toISOString(), revision:'r1', agents:0, records })], ok);
const row = { order, workspace:root, candidate:'a'.repeat(40), writer:'builder', state:'interrupted', stopped:true,
  paths:['docs/report.md'], actions:['edit'], usage:{attempts:2,wallSec:1,diffAddDel:1,reviewCap:0} };
test('host admission resumes once and stops at each cap', () => {
  assert.equal(cli(mode,['order','docs/examples/study.json']).ok,true);
  assert.equal(admit([row]).next.attempt,3);
  for (const key of Object.keys(row.usage)) assert.equal(admit([{...row,usage:{...row.usage,[key]:order.budget[key]}}],false).action,'stop');
  for (const override of [{stopped:false},{paths:['docs/private/a']},{paths:['docs/../x']},{actions:['merge']},{state:'lost'},
    {order:{...order,goal:'$(id)'}},{order:{...order,dependsOn:['missing']}},{state:'active'}]) admit([{...row,...override}],false);
  admit([row,row],false);
});
test('no rerun on missing proof and morning accounts for skips', () => {
  const done = {...row,state:'completed'};
  admit([done],false);
  assert.equal(admit([done],true,'status').summary[0].result,'unknown');
  assert.equal(admit([{...row,state:'skipped',reason:'paused'}],true,'status').summary[0].reason,'paused');
});
