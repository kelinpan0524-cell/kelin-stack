import { computeWorktreeFingerprint } from '../skills/kelin-review/scripts/fingerprint.mjs';
import { digest } from '../skills/kelin-mode/scripts/work-order.mjs';
export const rows = ['A','B','A'].map((group,i) => ({id:`DEMO-0${i+1}`,group}));
export function spec(filter = 'A', ids = ['DEMO-01','DEMO-03'], faults = ['truncate','duplicate','wrong-filter']) {
  const controls = { version:1, input:{rows,filter}, columns:['id'], ids, faults };
  const check = { id:'export', feature:'paginated-export', cmd:'node tests/fixtures/paginated-export/export.mjs', controls };
  const env = { KELIN_BUILDER:'writer', KELIN_VERIFIER:'observer', KELIN_CANDIDATE:computeWorktreeFingerprint('.').fingerprint, KELIN_ASSERTION:digest(check) };
  return { check, env };
}
