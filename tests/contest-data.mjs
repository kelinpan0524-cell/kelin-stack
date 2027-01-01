import { digest } from '../skills/kelin-mode/scripts/work-order.mjs';
export function contest(target = 'export') {
  const rules = {version:1, risk:'high', target, input:digest(target), seconds:90, required:['correct','safe'], criterion:'clarity'};
  const candidates = ['alpha','beta'].map((builder,i) => ({
    builder, route:`method${i}`, workspace:`tree${i}`, start:i*20, end:i*20+10,
    rulesHash:digest(rules), diff:`diff --git a/lib/export.js b/lib/export.js
+return ${i};`, metrics:{correct:true,safe:true},
  }));
  return {rules,candidates};
}
