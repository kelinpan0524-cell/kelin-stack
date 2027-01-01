import { digest } from '../skills/kelin-mode/scripts/work-order.mjs';
export function landing(n = 2) {
  const baseRefOid = 'a'.repeat(40);
  const heads = Array.from({length:n}, (_,i) => ({id:i+1,headRefOid:String(i+1).repeat(40),files:['docs/sample.md'],core:false}));
  const required = ['unit','lint'];
  const testedComboDigest = digest({baseRefOid,heads,required});
  const checks = required.map(name => ({name, testedComboDigest, conclusion:'SUCCESS'}));
  return {version:1,baseRefOid,heads,required,testedComboDigest,checks,queueSeconds:600};
}
