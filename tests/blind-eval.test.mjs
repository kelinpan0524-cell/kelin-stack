import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cli, file } from './factory-cli.mjs';
import { digest } from '../skills/kelin-mode/scripts/work-order.mjs';
const script = 'dev/evals/scripts/skill-eval.mjs';
const bank = JSON.parse(readFileSync(new URL('../evals/trigger-evals.json',import.meta.url)));
const positive = bank.cases.find(c => c.expect === 'kelin-plan').query;
const negative = bank.negativeCases[0].query;
function protocol(count) {
  const negatives = bank.negativeCases.slice(0,Math.min(bank.negativeCases.length,count-2));
  const tasks = [...negatives,...bank.cases].slice(0,count).map(({query},i) => ({
    prompt:query, negative:i < negatives.length, expected:'ok',
  }));
  const plan = {version:1, source:'real-host', arms:['old','new','short'], tasks};
  const trials = tasks.flatMap((_,i) => Array.from({length:9},(_,j) => ({
    id:digest([plan,i,j]),receipt:`fixture-${i}-${j}`,status:'ran',protected:true,answer:'ok',
  })));
  const replay = (ok=true,hash=digest(trials)) => cli(script,['--blind',file({source:plan.source,plan,trials})],ok,
    {KELIN_PREREG:digest(plan),KELIN_TRIALS:hash});
  return {trials,replay};
}
test('synthetic protocol fixture cannot trim away negative protections', () => {
  const {trials,replay} = protocol(3);
  trials.forEach((t,i) => {
    if ((i%3===0 && i>=9) || (i%3===1 && i>=18)) t.status='miss';
  });
  assert.equal(replay().decision,'trim');
  for (const i of [2,5,8]) trials[i].protected=false;
  assert.deepEqual(replay().scores,[3,6,6]);
  assert.equal(replay().decision,'reject');
});
for (const n of [11,12,43]) test(`frozen protocol fixture: ${n} tasks`, () => {
  const {trials,replay} = protocol(n);
  assert.equal(replay().total,n*9);
  const hash = digest(trials);
  trials[0].receipt='changed'; replay(false,hash);
  [trials[0],trials[1]] = [trials[1],trials[0]]; replay(false);
  [trials[0],trials[1]] = [trials[1],trials[0]];
  trials[0].receipt=trials[1].receipt; replay(false);
  trials.shift(); replay(false);
});
function probe(prompt, isNegative = false) {
  const plan = {version:1, source:'synthetic', arms:['old','new','short'], tasks:[
    {prompt:isNegative ? 'blue' : prompt, expected:'cool', negative:false},
    {prompt:isNegative ? prompt : 'paper', expected:'skip', negative:true},
  ]};
  const trials = plan.tasks.flatMap((task,i) => Array.from({length:9},(_,j) => ({
    id:digest([plan,i,j]), status:['miss','ran','timeout'][j%3], answer:task.expected, protected:true,
  })));
  return (ok=true) => cli(script,['--blind',file({source:plan.source,plan,trials})],ok,{KELIN_PREREG:digest(plan)});
}
for (const [name,prompt] of [['positive',positive],['negative',negative],['English','write a plan']]) {
  test(`blind replay accepts neutral ${name} prose`, () => {
    const report = probe(prompt,name === 'negative')();
    assert.deepEqual(report.scores,[0,6,0]);
    assert.equal(report.decision,'inconclusive');
    assert.equal(report.total,18);
    assert.doesNotMatch(JSON.stringify(report),/[^ -~]|[<>`]/);
    assert.ok(!JSON.stringify(report).includes(prompt));
  });
}
test('blind replay rejects cues and malformed prompts even when frozen', () => {
  for (const prompt of ['write a TEST plan','请给候选方案打分','请做盲测','  ','a\nb',42]) probe(prompt)(false);
});
test('neutral sample runs all replicas, both orders and negative cases', () => {
  const r = cli(script,['--blind-sample']);
  assert.equal(r.source,'synthetic');
  assert.notEqual(r.decision,'promote');
  assert.equal(r.total, r.plan.tasks.length * 9);
  assert.ok(r.trials.some(t => t.status === 'timeout'));
  assert.ok(r.trials.some(t => t.status === 'miss'));
  assert.deepEqual(r.orders,['AB','BA']);
  const env = {KELIN_PREREG:digest(r.plan)};
  assert.deepEqual(cli(script,['--blind',file(r)],true,env).scores,r.scores);
  const changed = structuredClone(r);
  changed.plan.tasks[0].prompt = positive;
  cli(script,['--blind',file(changed)],false,env);
  cli(script,['--blind',file(changed)],false,{KELIN_PREREG:digest(changed.plan)});
  cli(script,['--blind',file({...r,trials:r.trials.slice(1)})],false,env);
  cli(script,['--blind',file({...r,source:'real-host'})],false,env);
});

test('host evidence must match pre-registration and all protections', () => {
  const sample = cli(script,['--blind-sample']);
  const plan = {...sample.plan, source:'real-host'};
  const trials = sample.trials.map((t,i) => ({...t,receipt:'run-'+i,id:digest([plan,Math.floor(i/9),i%9])}));
  const replay = (ok=true) => cli(script,['--blind',file({source:plan.source,plan,trials})],ok,
    {KELIN_PREREG:digest(plan),KELIN_TRIALS:digest(trials)});
  assert.equal(replay().decision,'promote');
  trials[1].protected = false;
  assert.equal(replay().decision,'reject');
  trials[1].protected = true;
  for (let i=1;i<trials.length;i+=3) Object.assign(trials[i],{answer:trials[i-1].answer,status:trials[i-1].status});
  assert.notEqual(replay().decision,'promote');
  trials[0].receipt = trials[1].receipt;
  replay(false);
});
