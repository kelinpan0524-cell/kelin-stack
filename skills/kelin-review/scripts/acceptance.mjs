import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { computeWorktreeFingerprint } from './fingerprint.mjs';

const isWithinDir = (parentReal, childReal) => {
  const rel = path.relative(parentReal, childReal);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

export const checkAcceptance = (acceptanceFile, verifyFile, missing, root) => {
  if (!existsSync(verifyFile)) {
    missing.push('verify.json (missing)');
    return;
  }
  let spec;
  try {
    spec = JSON.parse(readFileSync(verifyFile, 'utf8'));
  } catch {
    missing.push('verify.json (unreadable)');
    return;
  }
  const checksList = Array.isArray(spec?.checks) ? spec.checks : [];
  const specIds = checksList.map((c) => c?.id).filter((id) => typeof id === 'string' && id.trim());
  if (!specIds.length) {
    missing.push('verify.json (checks must be a non-empty array)');
    return;
  }

  let receipt;
  try {
    receipt = JSON.parse(readFileSync(acceptanceFile, 'utf8'));
  } catch {
    missing.push('acceptance.json (unreadable)');
    return;
  }
  if (!receipt || typeof receipt !== 'object' || receipt.ok !== true) {
    missing.push('acceptance.json (ok must be true)');
    return;
  }
  if (receipt.verdict !== 'VERIFIED') {
    missing.push(`acceptance.json (verdict is ${receipt.verdict || 'missing'}, expected VERIFIED)`);
    return;
  }
  if (receipt.worktreeMutated === true) {
    missing.push('acceptance.json (worktree mutated during checks)');
    return;
  }
  const currentSpecHash = createHash('sha256').update(readFileSync(verifyFile)).digest('hex');
  if (receipt.specHash !== currentSpecHash) {
    missing.push('acceptance.json (stale: verify.json changed or specHash missing)');
    return;
  }
  const rootReal = existsSync(root) ? realpathSync(root) : path.resolve(root);
  const specCwdRaw = typeof spec?.cwd === 'string' && spec.cwd.trim() ? path.resolve(rootReal, spec.cwd) : rootReal;
  const specCwdReal = existsSync(specCwdRaw) ? realpathSync(specCwdRaw) : '';
  if (!specCwdReal || !isWithinDir(rootReal, specCwdReal)) {
    missing.push('verify.json (cwd does not exist or escapes root)');
    return;
  }
  const receiptCwdReal = typeof receipt.cwd === 'string' && existsSync(receipt.cwd) ? realpathSync(receipt.cwd) : '';
  if (!receiptCwdReal || receiptCwdReal !== specCwdReal) {
    missing.push(`acceptance.json (cwd mismatch: expected ${specCwdReal})`);
    return;
  }
  if (!Array.isArray(receipt.requiredIds) || specIds.some((id) => !receipt.requiredIds.includes(id))) {
    missing.push('acceptance.json (requiredIds missing or incomplete)');
    return;
  }
  const checkMap = new Map(checksList.filter((c) => c?.id).map((c) => [c.id, c]));
  const rowMap = new Map(Array.isArray(receipt.rows) ? receipt.rows.map((r) => [r?.id, r]) : []);
  const failedOrMissing = specIds.find((id) => {
    const row = rowMap.get(id);
    if (!row || row.skipped || row.timedOut || row.error || row.exit !== 0) return true;
    const def = checkMap.get(id);
    const expRaw = typeof def?.cwd === 'string' && def.cwd.trim() ? path.resolve(specCwdReal, def.cwd) : specCwdReal;
    const expReal = existsSync(expRaw) ? realpathSync(expRaw) : '';
    if (!expReal || !isWithinDir(rootReal, expReal)) return true;
    const rowReal = typeof row.cwd === 'string' && existsSync(row.cwd) ? realpathSync(row.cwd) : '';
    return !rowReal || rowReal !== expReal;
  });
  if (failedOrMissing) {
    missing.push(`acceptance.json (required check not passing or cwd mismatch: ${failedOrMissing})`);
    return;
  }
  const wt = computeWorktreeFingerprint(root);
  if (wt.isGit && receipt.worktreeFingerprint !== wt.fingerprint) {
    missing.push('acceptance.json (stale: worktree changed or fingerprint missing)');
  }
};
