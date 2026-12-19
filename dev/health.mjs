#!/usr/bin/env node
import { existsSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const args = process.argv.slice(2);
const rootIndex = args.indexOf('--root');
const root = path.resolve(rootIndex >= 0 && args[rootIndex + 1] ? args[rootIndex + 1] : process.cwd());
const testFiles = [];

const rootTestsDir = path.join(root, 'tests');
if (existsSync(rootTestsDir)) {
  for (const file of readdirSync(rootTestsDir).filter((f) => f.endsWith('.test.mjs')).sort()) {
    testFiles.push(path.join('tests', file));
  }
}

const skillsDir = path.join(root, 'skills');
if (existsSync(skillsDir)) {
  for (const skill of readdirSync(skillsDir).sort()) {
    const testsDir = path.join(skillsDir, skill, 'tests');
    if (!existsSync(testsDir)) continue;
    for (const file of readdirSync(testsDir).filter((f) => f.endsWith('.test.mjs')).sort()) {
      testFiles.push(path.join('skills', skill, 'tests', file));
    }
  }
}

const candidates = [
  ...(testFiles.length ? [{ id: 'unit-tests', args: ['--test', ...testFiles], needs: testFiles[0] }] : []),
  { id: 'offline', args: ['dev/verify-stack/scripts/offline-check.mjs'], needs: 'dev/verify-stack/scripts/offline-check.mjs' },
  { id: 'skill-eval', args: ['dev/evals/scripts/skill-eval.mjs', '--root', '.'], needs: 'dev/evals/scripts/skill-eval.mjs' },
  { id: 'neat', args: ['skills/kelin-neat/scripts/neat-check.mjs', 'neat.json'], needs: 'skills/kelin-neat/scripts/neat-check.mjs' },
  { id: 'docs', args: ['dev/docs/gen-docs.mjs', '--check'], needs: 'dev/docs/gen-docs.mjs' },
  { id: 'agents', args: ['skills/kelin-agents/scripts/agents-check.mjs', 'AGENTS.md'], needs: 'skills/kelin-agents/scripts/agents-check.mjs' },
  { id: 'guards', args: ['skills/kelin-guard/scripts/guard-check.mjs', 'guards.json'], needs: 'skills/kelin-guard/scripts/guard-check.mjs' },
];

const checks = [];
for (const candidate of candidates) {
  if (!existsSync(path.join(root, candidate.needs))) continue;
  const started = Date.now();
  const result = spawnSync(process.execPath, candidate.args, { cwd: root, encoding: 'utf8', timeout: 120_000 });
  const output = `${result.stdout || ''}${result.stderr || ''}`.trim().replace(/\s+/g, ' ');
  checks.push({
    id: candidate.id,
    command: `node ${candidate.args.join(' ')}`,
    exit: result.status ?? 1,
    ok: result.status === 0,
    ms: Date.now() - started,
    summary: output.slice(0, 160),
  });
}

const failed = checks.filter((check) => !check.ok);
const ok = checks.length > 0 && failed.length === 0;
const result = {
  root,
  ok,
  total: checks.length,
  failed: checks.length === 0 ? ['no-checks-found'] : failed.map((check) => check.id),
  ...(checks.length === 0 ? { error: 'no kelin-stack self-check targets found under root' } : {}),
  checks,
};
console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
