import { prepare } from '../../kelin-plan/scripts/compete.mjs';
import { token } from '../../kelin-mode/scripts/work-order.mjs';

export function judge(data) {
  const reviewer = process.env.KELIN_REVIEWER;
  const { packet, packetHash } = prepare(data);
  const { scores } = data;
  if (data.packetHash !== packetHash || !token(reviewer) || data.candidates.some(c => c.builder === reviewer)
      || !Array.isArray(scores) || scores.length !== 2 || !scores.every(pair => Array.isArray(pair) && pair.length === 2
        && pair.every(n => Number.isFinite(n) && n >= 0 && n <= 10))) throw new Error('Invalid review');
  const eligible = packet.filter(c => Object.values(c.metrics).every(Boolean));
  const comparison = { seconds:data.candidates.map(c => c.end-c.start), single:'unknown', cost:'unknown', firstPass:'unknown', rework:'unknown' };
  const report = { ok:true, packetHash, comparison, result:'tie' };
  if (!eligible.length) return { ...report, result:'both_fail' };
  const [[a,b],[reverseB,reverseA]] = scores;
  if (eligible.length === 2 && (a-b)*(reverseA-reverseB) <= 0) return report;
  return { ...report, result:'winner', winner:eligible.length === 1 ? eligible[0].label : packet[Number(a < b)].label };
}
