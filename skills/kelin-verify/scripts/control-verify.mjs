import { mkdtempSync, readFileSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertExport, exportSignatures } from '../../kelin-guard/scripts/export-assert.mjs';
import { digest, token, list } from '../../kelin-mode/scripts/work-order.mjs';

export function bindControls(raw, validated) {
  raw.checks.forEach((c,i) => {
    const check = validated.checks[i];
    if ('controls' in c) Object.assign(check, { controls:c.controls, evidence:freeze(c,check), signatures:exportSignatures(c.controls), run:runControls });
  });
}

function freeze(raw, check) {
  const { KELIN_BUILDER:builder, KELIN_VERIFIER:verifier, KELIN_CANDIDATE:candidate, KELIN_ASSERTION:hash } = process.env;
  const c = raw.controls;
  if (!token(builder) || !token(verifier) || builder === verifier || !candidate || hash !== digest(raw)
      || check.skipped || !token(check.feature) || c?.version !== 1 || typeof c.input?.filter !== 'string'
      || !list(c.columns,token) || !c.columns.length || !Array.isArray(c.ids) || !c.ids.every(token)
      || !list(c.faults,token) || !c.faults.length || c.faults.includes('normal')) throw new Error('Invalid frozen controls');
  return { version:1, checkId:check.id, assertion:hash, inputHash:digest(c.input), builder, verifier, candidate, cases:[] };
}

export async function runControls(run, check, cwd, state, fingerprint) {
  const { controls, evidence } = check;
  const start = Date.now();
  const row = { id:check.id, feature:check.feature, cmd:check.cmd, cwd, exit:1, timedOut:false, skipped:false, controls:evidence };
  for (const name of ['normal', ...controls.faults]) {
    const expected = name === 'normal' ? 'PASS' : 'MULTISET_MISMATCH';
    let actual = 'INVALID_RUN';
    if (state.interrupted || fingerprint() !== evidence.candidate) return { ...row, error:'Candidate changed' };
    const output = join(mkdtempSync(join(tmpdir(),'control-')), check.feature + '.json');
    const env = { ...process.env, CONTROL_INPUT:JSON.stringify(controls.input), CONTROL_CASE:name, CONTROL_OUTPUT:output };
    const result = await run({ ...check, env },cwd,state);
    row.durationMs = Date.now() - start;
    row.timedOut = result.timedOut;
    if (!result.timedOut && !result.error && !result.signal && result.exit === 0 && !result.skipped) {
      try {
        const stat = lstatSync(output);
        if (stat.isFile() && stat.size <= 1048576) actual = assertExport(JSON.parse(readFileSync(output)),check.feature,controls,check.signatures.get(name));
      } catch { actual = 'INVALID_ARTIFACT'; }
    }
    evidence.cases.push({ name, expected, actual, expectedIdsHash:digest(check.signatures.get(name)) });
    if (actual !== expected) return { ...row, error:actual };
  }
  return { ...row, exit:0 };
}
