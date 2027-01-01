import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

export const root = mkdtempSync(join(tmpdir(), 'delivery-'));
export function file(value, name = 'input.json') {
  const path = join(root, name);
  writeFileSync(path, JSON.stringify(value));
  return path;
}
export function cli(script, args, success = true, env = {}) {
  const p = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
  assert.ok(Number.isInteger(p.status));
  assert.equal(p.status === 0, success, p.stderr + p.stdout.slice(0, 300));
  return p.stdout ? JSON.parse(p.stdout) : null;
}
export const mode = 'skills/kelin-mode/scripts/mode.mjs';
export const delegate = 'skills/kelin-delegate/scripts/delegate.mjs';
