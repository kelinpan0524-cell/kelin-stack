#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeTask } from './mode-route.mjs';
import { validateOrder } from './work-order.mjs';
import { runSetup } from './mode-setup.mjs';
import {
  assertSafeWriteTarget, hasCrossModuleHint, hasSubstantiveRisk, inspect, loadState, MODES,
  parseJsonSafe, PHASE_TABLE, phaseMeta, PHASES_BY_MODE, phasesFor, planAdvancePath, required,
  resolvePhase, RUN_ARTIFACTS, stageContext, writeStateSafe,
} from './mode-state.mjs';

export { PHASE_TABLE, PHASES_BY_MODE, phaseMeta, resolvePhase, routeTask, runSetup };

const emit = (payload, code = 0) => { console.log(JSON.stringify(payload, null, 2)); process.exit(code); };
const fail = (msg, code = 1) => { console.error(msg); process.exit(code); };

function main(argv = process.argv.slice(2)) {
  const command = argv[0];
  const option = (name, fallback = '') => {
    const index = argv.indexOf(name);
    return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback;
  };
  const root = path.resolve(option('--root', process.cwd()));
  const dir = path.join(root, '.kelin');
  const stateFile = path.join(dir, 'state.json');
  const explicitMode = option('--mode', '');
  const taskArg = option('--task', '');
  const host = option('--host', '');

  if (command === 'order') {
    try { emit(validateOrder(JSON.parse(readFileSync(argv[1], 'utf8')))); }
    catch { fail('Invalid work order', 2); }
  }

  if (command === 'route') {
    const fallbackTask = taskArg || argv.find((a, i) => i > 0 && !a.startsWith('-') && !['--host', '--root'].includes(argv[i - 1])) || '';
    emit(routeTask(fallbackTask, root, host));
  }

  if (command === 'setup') {
    const report = runSetup({
      root, host: option('--host', ''), apply: argv.includes('--apply'),
      withVerifyApp: argv.includes('--with-verify-app'), withPrecommit: argv.includes('--with-precommit'),
      withReviewPolicy: argv.includes('--with-review-policy'),
    });
    emit(report, report.ok ? 0 : 2);
  }

  if (command === 'init') {
    if (argv.includes('--mode') && !explicitMode) fail('Missing --mode value', 2);
    const decision = !explicitMode && taskArg ? routeTask(taskArg, root, host) : null;
    if (decision?.mode === 'setup') emit(decision);
    const mode = explicitMode || decision?.mode || 'feature';
    if (!MODES.includes(mode)) fail(`--mode must be one of ${MODES.join(', ')}`, 2);
    if (mode === 'light' && (argv.includes('--cross-module') || hasSubstantiveRisk(taskArg))) {
      fail('light mode only allows single-file low-risk edits; use --mode feature for cross-module or high-risk changes', 2);
    }
    try { assertSafeWriteTarget(root, dir); assertSafeWriteTarget(root, stateFile); }
    catch (error) { fail(error.message); }

    let archived = '';
    let archivePlan = null;
    if (existsSync(stateFile)) {
      const parsedExisting = parseJsonSafe(readFileSync(stateFile, 'utf8'));
      const existing = parsedExisting.ok ? parsedExisting.value : null;
      if (existing && resolvePhase(existing.mode, existing.phase) === 'done') {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const historyDir = path.join(dir, 'history');
        const archiveDir = path.join(historyDir, `${stamp}-${existing.mode || 'run'}`);
        const archiveState = path.join(archiveDir, 'state.json');
        try {
          assertSafeWriteTarget(root, historyDir);
          assertSafeWriteTarget(root, archiveDir);
          assertSafeWriteTarget(root, archiveState);
          for (const name of RUN_ARTIFACTS) {
            assertSafeWriteTarget(root, path.join(dir, name));
            assertSafeWriteTarget(root, path.join(archiveDir, name));
          }
        } catch (error) { fail(error.message); }
        archivePlan = { existing, archiveDir, archiveState };
      } else fail(`Already initialized: ${stateFile}`);
    }
    if (archivePlan) {
      mkdirSync(archivePlan.archiveDir, { recursive: true });
      writeFileSync(archivePlan.archiveState, `${JSON.stringify(archivePlan.existing, null, 2)}\n`);
      for (const name of RUN_ARTIFACTS) {
        const src = path.join(dir, name);
        if (existsSync(src)) renameSync(src, path.join(archivePlan.archiveDir, name));
      }
      archived = path.relative(root, archivePlan.archiveDir);
    }
    mkdirSync(dir, { recursive: true });
    const crossModule = argv.includes('--cross-module') || mode === 'legacy' || hasCrossModuleHint(taskArg);
    const now = new Date().toISOString();
    const state = {
      runId: randomUUID(), mode, ...(crossModule ? { crossModule: true } : {}),
      ...(taskArg ? { task: taskArg } : {}), phase: 'intake', started: now, history: [{ phase: 'intake', at: now }],
    };
    writeStateSafe(root, stateFile, state);
    const phases = phasesFor(mode);
    const meta = phaseMeta('intake', mode);
    emit({
      ok: true, root, mode, phase: 'intake', ...stageContext('intake', host),
      next: phases[1], required: required(phases[1], mode), activeSkills: meta.activeSkills,
      checks: meta.checks, humanSummary: meta.humanSummary, ...(archived ? { archived } : {}),
    });
  }

  if (command === 'status') {
    const state = loadState(root, stateFile, { migrate: false });
    const result = inspect(root, dir, state);
    const phases = phasesFor(state.mode);
    const index = phases.indexOf(state.phase);
    const meta = phaseMeta(state.phase, state.mode);
    emit({
      ok: result.ready, mode: state.mode, phase: state.phase, ...stageContext(state.phase, host),
      next: index >= 0 && index < phases.length - 1 ? phases[index + 1] : null,
      required: result.files, missing: result.missing, activeSkills: meta.activeSkills,
      checks: meta.checks, humanSummary: meta.humanSummary,
    });
  }

  if (command === 'advance') {
    const state = loadState(root, stateFile, { migrate: true });
    const phases = phasesFor(state.mode);
    const index = phases.indexOf(state.phase);
    if (index < 0) fail(`Unknown phase: ${state.phase}`, 2);
    if (state.phase === 'done') fail('Already at done');
    const toFlags = argv.filter((a) => a === '--to' || a.startsWith('--to='));
    if (toFlags.length > 1) fail('advance accepts at most one --to option', 2);
    const toEq = argv.find((a) => a.startsWith('--to='));
    const toIndex = argv.indexOf('--to');
    const hasTo = toFlags.length === 1;
    if (!hasTo) {
      const result = inspect(root, dir, state);
      if (!result.ready) {
        const curMeta = phaseMeta(state.phase, state.mode);
        emit({ ok: false, phase: state.phase, ...stageContext(state.phase, host), missing: result.missing, activeSkills: curMeta.activeSkills, humanSummary: curMeta.humanSummary }, 1);
      }
      state.phase = phases[index + 1];
      if (!Array.isArray(state.history)) state.history = [];
      state.history.push({ phase: state.phase, at: new Date().toISOString() });
      writeStateSafe(root, stateFile, state);
      const nextMeta = phaseMeta(state.phase, state.mode);
      emit({
        ok: true, phase: state.phase, ...stageContext(state.phase, host),
        next: required(state.phase, state.mode), activeSkills: nextMeta.activeSkills,
        checks: nextMeta.checks, humanSummary: nextMeta.humanSummary,
      });
    }
    const targetPhase = toEq ? toEq.slice(5) : (argv[toIndex + 1] || '');
    if (!targetPhase || targetPhase.startsWith('-')) fail('advance --to requires a target phase', 2);
    const planned = planAdvancePath(state.mode, state.phase, targetPhase);
    if (!planned.ok) {
      if (planned.code === 2) fail(planned.error, 2);
      const curMeta = phaseMeta(state.phase, state.mode);
      emit({
        ok: false, phase: state.phase, target: targetPhase, ...stageContext(state.phase, host),
        ...(planned.blockedAt ? { blockedAt: planned.blockedAt } : {}),
        error: planned.error, activeSkills: curMeta.activeSkills, humanSummary: curMeta.humanSummary,
      }, 1);
    }
    if (!Array.isArray(state.history)) state.history = [];
    const advanced = [];
    for (const nextPhase of planned.steps) {
      const result = inspect(root, dir, state);
      if (!result.ready) {
        const curMeta = phaseMeta(state.phase, state.mode);
        emit({
          ok: false, phase: state.phase, target: targetPhase, ...stageContext(state.phase, host),
          ...(advanced.length ? { advanced } : {}),
          missing: result.missing, activeSkills: curMeta.activeSkills, humanSummary: curMeta.humanSummary,
        }, 1);
      }
      state.phase = nextPhase;
      state.history.push({ phase: state.phase, at: new Date().toISOString() });
      writeStateSafe(root, stateFile, state);
      advanced.push(nextPhase);
    }
    const nextMeta = phaseMeta(state.phase, state.mode);
    emit({
      ok: true, phase: state.phase, ...stageContext(state.phase, host),
      advanced, next: required(state.phase, state.mode), activeSkills: nextMeta.activeSkills,
      checks: nextMeta.checks, humanSummary: nextMeta.humanSummary,
    });
  }

  if (command === 'rewind') {
    const state = loadState(root, stateFile, { migrate: true });
    const phases = phasesFor(state.mode);
    const index = phases.indexOf(state.phase);
    const reason = option('--reason', '');
    if (!reason) fail('rewind requires --reason "<why>"', 2);
    if (index <= 0) fail(`Cannot rewind from ${state.phase}`);
    state.phase = phases[index - 1];
    state.history.push({ phase: state.phase, at: new Date().toISOString(), rewind: reason });
    writeStateSafe(root, stateFile, state);
    emit({ ok: true, phase: state.phase, ...stageContext(state.phase, host), reason });
  }

  fail('Usage: node mode.mjs setup [--root DIR] [--host antigravity|codex|zcode|workbuddy|hermes] [--apply] [--with-verify-app] [--with-precommit] [--with-review-policy] | route --task "<text>" [--root DIR] | init [--mode feature|fix|legacy|audit|light|investigate|prototype|resume|babysit] [--task "<text>"] [--cross-module] [--root DIR] | status [--root DIR] | advance [--to PHASE] [--root DIR] | rewind --reason "<why>" [--root DIR]', 2);
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(path.resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  main();
}
