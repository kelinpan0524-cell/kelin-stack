import { readFileSync } from 'node:fs';
import { digest, list } from '../../kelin-mode/scripts/work-order.mjs';
import { isHighRiskPath } from './merge-lane.mjs';

const checkName = s => typeof s === 'string' && /^[ -~]{1,160}$/.test(s) && !/[<>`]/.test(s) && s.trim().length > 0;
const oid = s => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s);
const safePath = s => typeof s === 'string' && s.length <= 160 && /^[\w./-]+$/.test(s) && !s.split('/').some(x => !x || x === '.' || x === '..');
function recommend(data) {
  const { heads, baseRefOid, required, testedComboDigest, checks, previous, consumed, queueSeconds } = data;
  const hold = { ok:false, action:'retest' };
  if (data.version !== 1 || !oid(baseRefOid) || !Array.isArray(heads) || !heads.length || heads.length > 3
      || !list(heads.map(h => h.id), n => Number.isSafeInteger(n) && n > 0) || !list(heads.map(h => h.headRefOid),oid)
      || heads.some(h => typeof h.core !== 'boolean' || !list(h.files,safePath) || !h.files.length)
      || !list(required,checkName) || !required.length || digest({baseRefOid,heads,required}) !== testedComboDigest) return hold;
  if (previous !== undefined) {
    const { receipt, ...prior } = previous;
    if (receipt !== digest(prior) || consumed !== receipt || prior.action !== 'split' || prior.baseRefOid !== baseRefOid
        || heads.length >= prior.ids.length || !heads.every(h => prior.ids.includes(h.id))) return hold;
  }
  const batch = heads.length > 1;
  if (batch && (!Number.isSafeInteger(queueSeconds) || queueSeconds <= 0 || heads.some(h => h.core || h.files.some(isHighRiskPath)))) {
    return { ok:false, action:'solo', retest:true };
  }
  if (!Array.isArray(checks) || checks.length !== required.length || !list(checks.map(c => c.name),n => required.includes(n))
      || checks.some(c => c.testedComboDigest !== testedComboDigest || !['SUCCESS','FAILURE'].includes(c.conclusion))) return hold;
  const green = checks.every(c => c.conclusion === 'SUCCESS');
  const proof = { ok:green, action:green ? (batch ? 'batch' : 'solo') : (batch ? 'split' : 'hold'),
    baseRefOid, ids:heads.map(h => h.id), testedComboDigest, checksHash:digest(checks), possibleInteraction:batch && !green,
    retest:!green, queueSeconds:Number.isSafeInteger(queueSeconds) && queueSeconds >= 0 ? queueSeconds : null };
  return { ...proof, receipt:digest(proof) };
}

export function landing(file) {
  let proof;
  try { proof = recommend(JSON.parse(readFileSync(file))); }
  catch { proof = {ok:false,action:'retest'}; }
  console.log(JSON.stringify(proof));
  process.exit(proof.ok ? 0 : 1);
}
