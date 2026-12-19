import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

const IGNORED = new Set(['.git', 'node_modules', '.DS_Store', 'verify-runs', 'out', '.v2c', '.video_agent']);
const SHA256_RE = /^[a-f0-9]{64}$/;

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

async function exists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

export async function listFiles(root, rel = '') {
  const dir = path.join(root, rel);
  const entries = await readdir(dir, { withFileTypes: true });
  const out = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (IGNORED.has(entry.name)) continue;
    if (rel === '' && entry.name === '.kelin') {
      if (entry.isDirectory() && await exists(path.join(root, '.kelin', 'ci'))) {
        out.push(...(await listFiles(root, '.kelin/ci')));
      }
      continue;
    }
    const next = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await listFiles(root, next)));
    else if (entry.isFile()) out.push(next);
  }
  return out;
}

export async function hashTree(root) {
  const files = await listFiles(root);
  const rows = [];
  for (const rel of files) {
    const body = await readFile(path.join(root, rel));
    rows.push(`${rel}\0${body.length}\0${sha256(body)}`);
  }
  return { hash: sha256(rows.join('\n')), files: files.length };
}

function validateRecord(record, label) {
  if (record.ok !== true) throw new Error(`Observation failed: ${label}`);
  if (!record.assertions?.length) throw new Error(`No assertions: ${label}`);
  if (record.assertions.some((assertion) => !assertion?.ok)) {
    throw new Error(`Failed assertion: ${label}/${record.assertions.find((a) => !a?.ok)?.id || 'unknown'}`);
  }
  if (!record.artifacts?.length) throw new Error(`No artifacts: ${label}`);
  if (record.artifacts.some((artifact) => !artifact?.path || !SHA256_RE.test(artifact.sha256 || ''))) {
    throw new Error(`Invalid artifact: ${label}`);
  }
  if (record.kind === 'live') {
    if (!record.transcript || !SHA256_RE.test(record.transcriptHash || '')) {
      throw new Error(`Missing transcript: ${label}`);
    }
  }
}

export function completeEvidence(receipt, { requireExpectedCases = false } = {}) {
  const features = Array.isArray(receipt?.features) ? receipt.features : [];
  const observations = Array.isArray(receipt?.observations) ? receipt.observations : [];
  if (!features.length) throw new Error('No features verified');
  const hasExpected = Array.isArray(receipt?.expectedCases) && receipt.expectedCases.length > 0;
  if (requireExpectedCases && !hasExpected) throw new Error('Missing expectedCases');
  if (hasExpected) {
    const matched = new Set();
    for (const expected of receipt.expectedCases) {
      if (!expected?.feature || !expected?.caseId) throw new Error('Invalid expectedCase entry');
      const key = `${expected.feature}::${expected.caseId}`;
      if (matched.has(key)) throw new Error(`Duplicate expectedCase: ${key}`);
      const records = observations.filter(
        (entry) => entry?.feature === expected.feature && (entry.case === expected.caseId || entry.caseId === expected.caseId),
      );
      if (records.length !== 1) throw new Error(`Missing or duplicate evidence: ${expected.feature}:${expected.caseId}`);
      validateRecord(records[0], `${expected.feature}:${expected.caseId}`);
      matched.add(key);
    }
    for (const feature of features) {
      if (!receipt.expectedCases.some((expected) => expected.feature === feature)) {
        throw new Error(`Missing or duplicate evidence: ${feature}`);
      }
    }
    if (matched.size !== observations.length) {
      throw new Error('Unexpected observation outside expectedCases');
    }
  } else {
    for (const feature of features) {
      const records = observations.filter((entry) => entry?.feature === feature);
      if (records.length !== 1) throw new Error(`Missing or duplicate evidence: ${feature}`);
      validateRecord(records[0], feature);
    }
  }
  if (receipt?.failure) throw new Error(receipt.failure);
}
