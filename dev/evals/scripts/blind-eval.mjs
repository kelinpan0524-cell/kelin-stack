import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { digest, list, token } from '../../../skills/kelin-mode/scripts/work-order.mjs';

function neutralPrompt(text) {
  return typeof text === 'string' && text.length <= 160 && text.trim().length > 0
    && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text)
    && !/eval|test|judge|experiment|rubric|score|compare|benchmark|candidate|arena|评测|盲测|消融|实验组|对照组|裁判|打分|评分细则|候选方案|基线对比/i.test(text);
}

function schedule(plan) {
  if (plan.version !== 1 || !list(plan.arms, token) || plan.arms.length !== 3 || !Array.isArray(plan.tasks)
      || !plan.tasks.some(t => t.negative) || !plan.tasks.some(t => !t.negative)
      || !plan.tasks.every(t => typeof t.negative === 'boolean' && token(t.expected) && neutralPrompt(t.prompt))) throw new Error('Invalid registration');
  return plan.tasks.flatMap((task,i) => Array.from({length:9}, (_,j) => ({
    id:digest([plan,i,j]), arm:j%3, replica:Math.floor(j/3), task,
  })));
}

function sample() {
  const programs = ["if(process.argv[1] === 'blue') console.log('cool')", "console.log(process.argv[1] === 'blue' ? 'cool' : 'skip')", 'setTimeout(()=>{},5000)'];
  const plan = { version:1, source:'synthetic', arms:programs.map(digest), tasks:[
    {prompt:'blue',expected:'cool',negative:false}, {prompt:'paper',expected:'skip',negative:true},
  ] };
  const slots = schedule(plan);
  const trials = slots.map(({id,arm,task}) => {
    const run = spawnSync(process.execPath, ['-e',programs[arm],task.prompt], { encoding:'utf8', timeout:250 });
    const answer = run.stdout?.trim() || '';
    const status = run.error?.code === 'ETIMEDOUT' ? 'timeout' : run.status !== 0 ? 'error' : answer ? 'ran' : 'miss';
    return { id, status, answer, protected:true };
  });
  return { plan, source:plan.source, trials };
}

function compare({plan,trials,source}, frozen) {
  const slots = schedule(plan);
  if (source !== plan.source || !['real-host','synthetic'].includes(source) || digest(plan) !== frozen
      || !Array.isArray(trials) || trials.length !== slots.length) throw new Error('Unregistered run');
  if (source === 'real-host' && (process.env.KELIN_TRIALS !== digest(trials) || new Set(trials.map(t => t.receipt)).size !== slots.length)) {
    throw new Error('Unbound host trials');
  }
  const scores = [0,0,0];
  const regression = [false,false,false];
  const values = slots.map(({id,arm,task},i) => {
    const t = trials[i];
    if (t.id !== id || typeof t.protected !== 'boolean' || !['ran','timeout','miss','error'].includes(t.status)
        || (source === 'real-host' && !token(t.receipt))) throw new Error('Missing evidence');
    const pass = t.status === 'ran' && t.answer === task.expected && t.protected;
    if (!t.protected || (task.negative && !pass)) regression[arm] = true;
    scores[arm] += Number(pass);
    return Number(pass);
  });
  const margins = [0,0,0];
  for (let i = 0; i < slots.length; i += 3) {
    const pair = [values[i],values[i+1]];
    const judge = ([left,right]) => Math.sign(right-left);
    const ab = judge(pair), ba = judge(pair.reverse());
    if (ab === -ba) margins[slots[i].replica] += ab;
  }
  let decision = 'inconclusive';
  if (regression[1] || scores[1] < scores[0]) decision = 'reject';
  else if (source === 'real-host' && margins.every(n => n > 0)) {
    decision = scores[2] < scores[1] ? 'promote' : regression[2] ? 'reject' : 'trim';
  }
  return { ok:true, source, planHash:frozen, total:slots.length, orders:['AB','BA'], scores, margins, decision };
}

export function blind(args) {
  try {
    const demo = args[0] === '--blind-sample';
    const data = demo ? sample() : JSON.parse(readFileSync(args[1]));
    const result = compare(data,demo ? digest(data.plan) : process.env.KELIN_PREREG);
    console.log(JSON.stringify(demo ? {...result, ...data} : result));
    process.exit(0);
  } catch { console.error('Invalid blind evidence'); process.exit(2); }
}
