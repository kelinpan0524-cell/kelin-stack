import { token, list, digest } from '../../kelin-mode/scripts/work-order.mjs';

function nullHeader(lines, i) {
  const added = lines[i] === '--- /dev/null';
  if (!added && lines[i] !== '+++ /dev/null') return false;
  const start = added ? i : i-1;
  const mode = added ? /^new file mode [0-7]{6}$/ : /^deleted file mode [0-7]{6}$/;
  const peer = added ? /^\+\+\+ b\/(.+)$/.exec(lines[start+1]) : /^--- a\/(.+)$/.exec(lines[start]);
  return peer && mode.test(lines[start-1]) && lines[start-2] === `diff --git a/${peer[1]} b/${peer[1]}`
    && /^@@ /.test(lines[start+2]);
}

const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@(?= |$)/;
const newlineMarker = '\\ No newline at end of file';

function validateMarkers(lines) {
  let oldLeft = 0, newLeft = 0, marked = false, canMark = false;
  for (const line of lines) {
    if (line === newlineMarker) {
      if (!canMark) throw new Error('Invalid newline marker');
      marked = true;
      canMark = false;
      continue;
    }
    canMark = false;
    if ((oldLeft || newLeft) && /^[ +\-]/.test(line)) {
      if (line[0] !== '+') oldLeft--;
      if (line[0] !== '-') newLeft--;
      canMark = (line[0] === '+' || oldLeft === 0) && (line[0] === '-' || newLeft === 0);
    } else {
      if (marked && (oldLeft || newLeft || /^[ +\-]/.test(line))) throw new Error('Invalid marked hunk');
      const header = line.match(hunk);
      oldLeft = header ? Number(header[1] ?? 1) : 0;
      newLeft = header ? Number(header[2] ?? 1) : 0;
      marked = false;
    }
    if (oldLeft < 0 || newLeft < 0) throw new Error('Invalid hunk range');
  }
  if (marked && (oldLeft || newLeft)) throw new Error('Incomplete marked hunk');
}

function normalized(diff, identities) {
  if (typeof diff !== 'string' || diff.length > 64000) throw new Error('Malformed diff');
  const raw = diff.split(/\r?\n/);
  if (raw.includes(newlineMarker)) validateMarkers(raw);
  const lines = raw.filter(s => !/^(?:commit |Author:|Date:|index )/.test(s))
    .map(s => s.match(hunk)?.[0] ?? s);
  if (!lines.some(s => /^[+-](?![+-])/.test(s)) || lines.some((s,i) => s.length > 160 || (s.includes('@') && !hunk.test(s))
      || (s.includes('\\') && s !== newlineMarker)
      || /[^ -~]|[<>`]|(?:author|branch|session|workspace|refs\/|https?:|file:|\.\.\/)/i.test(s)
      || (/(?:^|[+\s='"-])\/[^/]/.test(s) && !nullHeader(lines,i))
      || identities.some(id => s.toLowerCase().includes(id.toLowerCase())))) throw new Error('Identity leak');
  return lines;
}

export function prepare({rules,candidates}) {
  const hash = digest(rules);
  if (hash !== process.env.KELIN_RULES || rules.version !== 1 || rules.risk !== 'high' || !token(rules.target)
      || !token(rules.criterion) || !/^[a-f0-9]{64}$/.test(rules.input) || !Number.isSafeInteger(rules.seconds) || rules.seconds <= 0
      || !list(rules.required, token) || !rules.required.length || !Array.isArray(candidates) || candidates.length !== 2) throw new Error('Invalid contest');
  const identities = [];
  for (const key of ['workspace','builder','route']) {
    const pair = candidates.map(c => c[key]);
    if (!list(pair, token)) throw new Error('Shared identity');
    identities.push(...pair);
  }
  if (candidates[0].end > candidates[1].start) throw new Error('Concurrent builders');
  const packet = candidates.map((c,i) => {
    if (c.rulesHash !== hash || ![c.start,c.end].every(Number.isSafeInteger) || c.start < 0 || c.end <= c.start || c.end-c.start > rules.seconds
        || !rules.required.every(k => typeof c.metrics[k] === 'boolean')) throw new Error('Not comparable');
    return { label:i ? 'candidate-B' : 'candidate-A', diff:normalized(c.diff, identities),
      metrics:Object.fromEntries(rules.required.map(k => [k,c.metrics[k]])) };
  });
  return { ok:true, criterion:rules.criterion, packet, packetHash:digest([hash,packet]) };
}
