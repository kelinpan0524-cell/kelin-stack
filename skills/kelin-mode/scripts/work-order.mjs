import { createHash } from 'node:crypto';

export const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
export const token = s => typeof s === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,79}$/.test(s);
export const list = (xs, valid) => Array.isArray(xs) && xs.length <= 100 && xs.every(valid) && new Set(xs).size === xs.length;
const relative = s => typeof s === 'string' && s.length <= 160 && s.split('/').every(token);
const under = (file, dirs) => dirs.some(dir => file === dir || file.startsWith(dir + '/'));
const pathKey = s => s.toLowerCase();
export const allowed = (s, scope) => relative(s) && under(s, scope.allowedPaths) && !under(pathKey(s), scope.forbiddenPaths.map(pathKey));
export const limits = ['attempts','wallSec','diffAddDel','reviewCap'];
export const stamp = s => typeof s === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?(?:Z|[+-]\d\d:\d\d)$/.test(s) ? Date.parse(s) : NaN;

export function validateOrder(order) {
  const { version, id, scope, acceptance, budget, dependsOn, output, receipt } = order;
  if (version !== 1 || !token(id) || !list(dependsOn, token) || dependsOn.includes(id)
      || /[$`;|&<>\\]/.test(JSON.stringify(order))
      || !['goal','success','tradeoff','abandon'].every(k => typeof order[k] === 'string' && /^[ -~]{1,160}$/.test(order[k]) && order[k].trim())
      || !list(scope.allowedPaths, relative) || !list(scope.forbiddenPaths, relative) || !list(scope.forbiddenActions, token)
      || !allowed(output, scope) || !allowed(receipt, scope) || pathKey(output) === pathKey(receipt)
      || !list(acceptance.commands, token) || !acceptance.commands.length || !token(acceptance.independentVerifier)
      || !Number.isFinite(stamp(budget.deadline)) || !limits.every(k => Number.isSafeInteger(budget[k]) && budget[k] > 0)) {
    throw new Error('Invalid order');
  }
  return { ok:true, id, orderHash:digest(order) };
}
