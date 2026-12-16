#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { activeWriter } from '../../kelin-delegate/scripts/agy-jobs.mjs';
import { checkWorkflow } from '../../kelin-plan/scripts/workflow.mjs';
import { checkAcceptance } from '../../kelin-review/scripts/acceptance.mjs';

const args = process.argv.slice(2);
const option = (name, fallback = '') => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const root = path.resolve(option('--root', process.cwd()));
const workflow = checkWorkflow(root, { action: 'ship' });
const mandatory = Boolean(workflow.mode && workflow.mode !== 'light');
const noReview = !mandatory && args.includes('--no-review');
const requireReview = mandatory || args.includes('--require-review');
const strictGates = args.includes('--strict-gates');
const git = (argv) => spawnSync('git', ['-C', root, ...argv], { encoding: 'utf8' });
const must = (argv) => {
  const result = git(argv);
  if (result.status !== 0) {
    console.error(`git ${argv.join(' ')}: ${(result.stderr || '').trim() || 'failed'}`);
    process.exit(2);
  }
  return result.stdout.trim();
};

const branch = must(['rev-parse', '--abbrev-ref', 'HEAD']);
const staged = must(['diff', '--cached', '--name-only']).split('\n').filter(Boolean);
const diff = git(['diff', '--cached', '--unified=0']).stdout || '';

const findings = [];
const warnings = [];
const add = (code, severity, detail) => findings.push({ code, severity, detail });

if (['main', 'master'].includes(branch)) {
  add('default-branch', 'P0', `on ${branch}; create a task branch`);
}

const writer = activeWriter(root);
if (writer) add('writer-pending', 'P0', 'Check background writer ' + writer + ' before delivery');
if (workflow.error) add('workflow', 'P0', workflow.error);
if (workflow.mode) {
  const dir = path.join(workflow.root, '.kelin');
  const missing = [];
  checkAcceptance(path.join(dir, 'acceptance.json'), path.join(dir, 'verify.json'), missing, workflow.root);
  for (const reason of missing) add('acceptance', 'P0', reason);
}

let review = null;
const reviewRoot = workflow.root || root;
const reviewFile = path.join(reviewRoot, '.kelin', 'review.json');
if (!noReview) {
  if (existsSync(reviewFile)) {
    const script = path.resolve(import.meta.dirname, '..', '..', '..', 'skills', 'kelin-review', 'scripts', 'review-check.mjs');
    if (!existsSync(script)) {
      add('review-check-missing', 'P0', 'review stamp exists but review-check.mjs is unavailable');
    } else {
      const check = spawnSync(process.execPath, [script, '--root', reviewRoot], { cwd: root, encoding: 'utf8' });
      let payload = null;
      try {
        payload = JSON.parse(check.stdout);
      } catch {
        payload = null;
      }
      review = payload ? { status: payload.status, fingerprint: payload.fingerprint } : { status: 'UNVERIFIED' };
      if (!payload || payload.status !== 'CURRENT') {
        add(`review-${(payload?.status || 'UNVERIFIED').toLowerCase()}`, 'P0', `review is ${payload?.status || 'UNVERIFIED'}; rerun kelin-review and stamp again`);
      }
    }
  } else if (requireReview) {
    add('review-missing', 'P0', 'no .kelin/review.json; run kelin-review and stamp it first');
  }
}

for (const file of staged) {
  if (/\.(xlsx|xls|csv|tsv|numbers)$/i.test(file)) add('real-data', 'P0', file);
  if (/^\.env(\.|$)/.test(file) || file.endsWith('.pem') || file.endsWith('.key')) add('secret-file', 'P0', file);
}

const patterns = [
  [/sk-[A-Za-z0-9]{20,}/, 'provider key'],
  [/gh[pousr]_[A-Za-z0-9]{20,}/, 'github token'],
  [/AKIA[0-9A-Z]{16}/, 'aws key'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
  [/(api[_-]?key|secret|token|password)\s*[:=]\s*["'][^"']{8,}["']/i, 'credential assignment'],
];

let current = '';
for (const line of diff.split('\n')) {
  const header = /^\+\+\+ b\/(.+)$/.exec(line);
  if (header) current = header[1];
  if (!line.startsWith('+') || line.startsWith('+++')) continue;
  for (const [pattern, label] of patterns) {
    if (pattern.test(line)) add('secret-pattern', 'P0', `${label} in ${current || 'unknown file'}`);
  }
}

if (staged.length > 0) {
  const gateScript = path.resolve(import.meta.dirname, '..', '..', '..', 'skills', 'kelin-review', 'scripts', 'gate-scan.mjs');
  if (!existsSync(gateScript)) {
    add('gate-scan-error', strictGates ? 'P0' : 'P1', 'gate-scan.mjs is missing');
  } else {
    const scan = spawnSync(process.execPath, [gateScript, '--root', root, '--staged'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    let scanPayload = null;
    try {
      scanPayload = scan.stdout ? JSON.parse(scan.stdout) : null;
    } catch {
      scanPayload = null;
    }
    if (scan.error || (scan.status !== 0 && scan.status !== 1) || !scanPayload || !Array.isArray(scanPayload.findings)) {
      const detail = (scan.stderr || scan.error?.message || `exit ${scan.status}`).trim().slice(0, 160);
      add('gate-scan-error', strictGates ? 'P0' : 'P1', `gate-scan failed: ${detail}`);
    } else if (scanPayload.findings.length) {
      for (const item of scanPayload.findings) {
        const msg = `${item.tag} ${item.path}:${item.line} ${item.question}`;
        if (strictGates) add('gate-scan', 'P1', msg);
        else warnings.push(msg);
      }
    }
  }
}

const result = {
  ok: findings.length === 0,
  branch,
  staged: staged.length,
  review,
  gateWarnings: warnings,
  findings,
};

console.log(JSON.stringify(result, null, 2));
process.exit(findings.length ? 1 : 0);
