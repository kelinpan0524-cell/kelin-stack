#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function computeBudget({ freeGB, swapUsedMB, load1, cores }) {
  let maxAgents = 2;
  let maxSearchAgents = 8;
  let allowHeavy = true;
  const reasons = [];

  if (freeGB < 2 || swapUsedMB > 8192) {
    maxAgents = 0;
    maxSearchAgents = 0;
    allowHeavy = false;
    reasons.push(freeGB < 2 ? `available memory ${freeGB}GB < 2GB` : `swap used ${swapUsedMB}MB > 8192MB`);
  } else if (freeGB < 4 || swapUsedMB > 4096 || load1 > cores) {
    maxAgents = 1;
    maxSearchAgents = 4;
    allowHeavy = false;
    reasons.push(freeGB < 4 ? `available memory ${freeGB}GB < 4GB` : swapUsedMB > 4096 ? `swap used ${swapUsedMB}MB > 4096MB` : `load ${load1} > cores ${cores}`);
  }

  return {
    ok: maxAgents > 0,
    maxAgents,
    maxSearchAgents,
    allowHeavy,
    reasons,
    advice: maxAgents === 0
      ? 'run solo, no subagents, no parallel build/test'
      : maxAgents === 1
        ? 'up to 1 engineering subagent; up to 4 read-only search subagents; keep builds and tests sequential'
        : 'up to 2 engineering subagents (1 writer, 1 reader); up to 8 read-only search subagents',
  };
}

function readSystemBudget() {
  const swap = (() => {
    try {
      const text = execFileSync('sysctl', ['-n', 'vm.swapusage'], { encoding: 'utf8' });
      const used = /used = ([\d.]+)([MG])/.exec(text);
      if (!used) return { usedMB: 0, raw: text.trim() };
      return { usedMB: Math.round(Number(used[1]) * (used[2] === 'G' ? 1024 : 1)), raw: text.trim() };
    } catch {
      return { usedMB: 0, raw: 'unavailable' };
    }
  })();

  const availableGB = (() => {
    try {
      const text = execFileSync('vm_stat', [], { encoding: 'utf8' });
      const pageSize = Number(/page size of (\d+) bytes/.exec(text)?.[1] || 4096);
      const pages = (name) => Number(new RegExp(`${name}:\\s+(\\d+)`).exec(text)?.[1] || 0);
      const bytes = (pages('Pages free') + pages('Pages inactive') + pages('Pages speculative') + pages('Pages purgeable')) * pageSize;
      return Math.round((bytes / 1024 ** 3) * 10) / 10;
    } catch {
      return Math.round((os.freemem() / 1024 ** 3) * 10) / 10;
    }
  })();

  const totalGB = Math.round((os.totalmem() / 1024 ** 3) * 10) / 10;
  const freeGB = availableGB;
  const load1 = Math.round(os.loadavg()[0] * 100) / 100;
  const cores = os.cpus().length;
  const budget = computeBudget({ freeGB, swapUsedMB: swap.usedMB, load1, cores });

  return {
    ok: budget.ok,
    totalGB,
    freeGB,
    swapUsedMB: swap.usedMB,
    swapRaw: swap.raw,
    load1,
    cores,
    maxAgents: budget.maxAgents,
    maxSearchAgents: budget.maxSearchAgents,
    allowHeavy: budget.allowHeavy,
    reasons: budget.reasons,
    advice: budget.advice,
  };
}

function main() {
  const strict = process.argv.slice(2).includes('--strict');
  const result = readSystemBudget();
  console.log(JSON.stringify(result, null, 2));
  process.exit(strict && !result.ok ? 1 : 0);
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(path.resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  main();
}
