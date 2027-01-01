import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { allowed, limits, list, stamp, token, validateOrder } from '../../kelin-mode/scripts/work-order.mjs';
import { activeWriter } from './agy-jobs.mjs';

function classify(row, now) {
  const { order, state, usage, candidate, writer, proof } = row;
  const { id, orderHash } = validateOrder(order);
  const result = (result, reason = result) => ({ id, result, reason });
  if (!token(writer) || writer === order.acceptance.independentVerifier || typeof candidate !== 'string' || !/^[a-f0-9]{40}$/.test(candidate)) return result('unknown');
  if (state === 'completed') {
    if (proof?.orderHash !== orderHash || proof.candidate !== candidate || proof.verifier !== order.acceptance.independentVerifier
        || proof.receipt !== order.receipt || !/^[a-f0-9]{64}$/.test(proof.digest) || !['pass','fail'].includes(proof.result)) return result('unknown');
    return result(proof.result);
  }
  if (state === 'skipped' && token(row.reason)) return result('skipped',row.reason);
  if (state === 'failed') return result('fail');
  if (state === 'active' || (state === 'interrupted' && row.stopped !== true)) return result('stop','writer');
  if (!['ready','interrupted'].includes(state)) return result('unknown');
  if (!list(row.paths, s => allowed(s,order.scope)) || !row.paths.length
      || !list(row.actions, s => ['read','edit','test','review'].includes(s) && !order.scope.forbiddenActions.includes(s)) || !row.actions.length) return result('stop','scope');
  if (!limits.every(k => Number.isSafeInteger(usage[k]) && usage[k] >= 0 && usage[k] < order.budget[k])
      || now >= stamp(order.budget.deadline)) return result('stop','budget');
  if ((state === 'ready') !== (usage.attempts === 0)) return result('unknown');
  return result('pending');
}

export function dispatch(board, workspace, morning) {
  const now = Date.now();
  const { records, revision, agents } = board;
  const age = now - stamp(board.capturedAt);
  const stop = { ok:false, action:'stop' };
  if (board.version !== 1 || !token(revision) || !(age >= 0 && age < 60000) || ![0,1,2].includes(agents)
      || !Array.isArray(records) || !list(records.map(r => r.order.id),token)) return stop;
  const summary = records.map(r => classify(r,now));
  const passed = new Set(summary.filter(s => s.result === 'pass').map(s => s.id));
  const roots = [];
  for (const [i, row] of records.entries()) {
    if (summary[i].result !== 'pending') continue;
    if (!row.order.dependsOn.every(id => passed.has(id))) {
      Object.assign(summary[i], {result:'skipped',reason:'dependency'});
      continue;
    }
    const dir = realpathSync(row.workspace);
    if (!path.isAbsolute(row.workspace) || roots.some(r => dir === r || dir.startsWith(r + path.sep) || r.startsWith(dir + path.sep))) return stop;
    roots.push(dir);
    for (const rel of [...row.paths,row.order.receipt,row.order.output]) {
      let part = dir;
      for (const name of rel.split('/')) {
        part = path.join(part,name);
        if (lstatSync(part,{throwIfNoEntry:false})?.isSymbolicLink()) return stop;
      }
    }
  }
  const blocked = agents >= 2 || summary.some(s => ['unknown','stop','fail'].includes(s.result));
  const index = summary.findIndex(s => s.result === 'pending');
  const report = { ok:morning, action:'stop', summary, revision };
  if (blocked || index < 0) return report;
  const row = records[index];
  if (realpathSync(workspace) !== realpathSync(row.workspace) || activeWriter(workspace)) return report;
  const { id, orderHash } = validateOrder(row.order);
  return { ok:true, action:morning ? 'propose' : 'admit', revision, summary,
    next:{ id, orderHash, candidate:row.candidate, attempt:row.usage.attempts + 1, revision } };
}
