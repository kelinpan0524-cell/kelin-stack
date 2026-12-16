import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { validatePlanGate } from './plan-gate.mjs';

const coding = new Set(['feature', 'fix', 'legacy', 'light']);
const postDesign = new Set(['build', 'verify', 'review', 'refine', 'ship']);
const read = file => JSON.parse(readFileSync(file, 'utf8'));

// Respect nested project scopes, including non-Git workspaces. Don't inherit a parent repo.
export function workflowRoot(start) {
  let root = path.resolve(start);
  for (;;) {
    if (['state.json', 'plan.md', 'plan-gate.json'].some(f => existsSync(path.join(root, '.kelin', f)))) return root;
    if (existsSync(path.join(root, '.git')) || path.dirname(root) === root) return null;
    root = path.dirname(root);
  }
}

export function checkWorkflow(start, { target, action = 'write' } = {}) {
  const root = workflowRoot(start);
  if (!root) return {};
  const dir = path.join(root, '.kelin');
  // Planning, review and verification must still be able to write their receipts.
  if (target && /^\.kelin\/(?!ci(?:\/|$))/.test(path.relative(root, target).split(path.sep).join('/'))) return {};
  const file = path.join(dir, 'state.json');
  const planFile = path.join(dir, 'plan.md');
  const info = { root };
  try {
    if (existsSync(file)) {
      const { mode, phase } = read(file);
      if (!mode || !phase) return { error: 'state.json (invalid)' };
      if (['done', 'reflect'].includes(phase)) return {};
      if (['audit', 'investigate'].includes(mode)) return { error: 'read-only workflow' };
      if (!coding.has(mode)) return {};
      info.mode = mode;
      info.phase = phase;
      if (!postDesign.has(phase)) return { ...info, error: 'Complete design and independent plan review first' };
      if (action === 'ship' && phase !== 'ship') return { ...info, error: 'Advance to ship before delivery' };
    }
    const receipt = read(path.join(dir, 'plan-gate.json'));
    const result = validatePlanGate(receipt, { baseDir: dir, planFile, requireResolved: true });
    if (!result.ok) info.error = 'plan-gate.json (' + result.problems.map(p => p.code).join(', ') + ')';
  } catch {
    info.error = 'Check state.json, plan.md and plan-gate.json (missing or unreadable)';
  }
  return info;
}
