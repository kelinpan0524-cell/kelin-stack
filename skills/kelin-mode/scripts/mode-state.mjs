import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const SKILLS_DIR = path.resolve(import.meta.dirname, '..', '..');
export const WORKFLOW_MARKER = '<!-- kelin:workflow:start -->';
export const VALID_HOSTS = new Set(['antigravity', 'codex', 'zcode', 'workbuddy', 'hermes']);
export const RUN_ARTIFACTS = [
  'scope.md', 'feature-map.json', 'audit.md', 'goal.md', 'plan.md', 'plan-gate.json',
  'build.md', 'verify.json', 'acceptance.json', 'review-gate.json', 'review.md', 'review.json', 'refine.md',
  'ship.md', 'reflect.md', 'investigation.md', 'prototype.md', 'handoff.md', 'babysit.md',
  'changed-features.json',
];

export const loadOptional = async (rel, exportName) => {
  const file = path.resolve(SKILLS_DIR, rel);
  if (!existsSync(file)) return null;
  try {
    const mod = await import(pathToFileURL(file).href);
    return mod[exportName] || null;
  } catch {
    return null;
  }
};

export const stageContext = await loadOptional('kelin-delegate/scripts/stages.mjs', 'stageContext')
  ?? (() => ({ stageError: 'kelin-delegate unavailable' }));
const validateAuditReport = await loadOptional('kelin-audit/scripts/audit-check.mjs', 'validateAuditReport');
const validatePlanMarkdown = await loadOptional('kelin-plan/scripts/check-plan.mjs', 'validatePlanMarkdown');
const validatePlanGate = await loadOptional('kelin-plan/scripts/plan-gate.mjs', 'validatePlanGate');
const computeWorktreeFingerprint = await loadOptional('kelin-review/scripts/fingerprint.mjs', 'computeWorktreeFingerprint');
const checkReviewGateSpec = await loadOptional('kelin-review/scripts/review-gate.mjs', 'validateReviewGate');
const hasUnresolvedHighSeverity = await loadOptional('kelin-review/scripts/review-check.mjs', 'hasUnresolvedHighSeverity');
const evaluateReviewReport = await loadOptional('kelin-review/scripts/review-check.mjs', 'evaluateReviewReport');
const checkWorkflow = await loadOptional('kelin-plan/scripts/workflow.mjs', 'checkWorkflow');
const workflowHasCrossModuleHint = await loadOptional('kelin-plan/scripts/workflow.mjs', 'hasCrossModuleHint');
const workflowHasSubstantiveRisk = await loadOptional('kelin-plan/scripts/workflow.mjs', 'hasSubstantiveRisk');
export const hasCrossModuleHint = workflowHasCrossModuleHint ?? ((text) => /(跨模块|多模块|cross[- ]?module|架构重构)/i.test(String(text || '')));
export const hasSubstantiveRisk = workflowHasSubstantiveRisk ?? hasCrossModuleHint;
const checkAcceptance = await loadOptional('kelin-review/scripts/acceptance.mjs', 'checkAcceptance')
  ?? ((_receipt, _spec, missing) => missing.push('acceptance.json (validator unavailable)'));
const activeWriter = await loadOptional('kelin-delegate/scripts/agy-jobs.mjs', 'activeWriter');

export const isGitRepo = (projectRoot) => spawnSync('git', ['-C', projectRoot, 'rev-parse', '--git-dir'], { encoding: 'utf8' }).status === 0;

export const PHASE_TABLE = {
  intake: {
    required: () => [],
    activeSkills: (m) => {
      if (m === 'legacy') return ['kelin-recall', 'kelin-agents', 'kelin-legacy'];
      if (m === 'investigate') return ['kelin-recall', 'kelin-map'];
      if (m === 'babysit') return ['kelin-watch', 'kelin-branches'];
      if (m === 'resume') return ['kelin-recall', 'kelin-branches', 'kelin-brief'];
      return ['kelin-recall', 'kelin-agents'];
    },
    checks: () => ['AGENTS.md', 'kelin-policy.json'],
    humanSummary: '对齐仓库规则、现状和风险边界，确认任务该走哪种剧本',
  },
  investigate: {
    required: () => ['investigation.md'],
    activeSkills: () => ['kelin-recall', 'kelin-map', 'kelin-unslop'],
    checks: () => ['read-only', 'evidence-cited'],
    humanSummary: '只读查代码与历史，输出带文件位置证据的解释或方案对比，不改代码也不建分支',
  },
  prototype: {
    required: () => ['prototype.md'],
    activeSkills: () => ['kelin-plan', 'kelin-brief'],
    checks: () => ['throwaway-isolated', 'observed-evidence'],
    humanSummary: '在隔离草稿区做最小可跑探针或样板，凭观察结果定方向，抛弃式不走交付门禁',
  },
  handoff: {
    required: () => ['handoff.md'],
    activeSkills: () => ['kelin-recall', 'kelin-branches', 'kelin-brief'],
    checks: () => ['git-state', 'resume-point'],
    humanSummary: '重建现场并核对已完成与待办边界，给出明确续跑入口或安全暂停交接单',
  },
  babysit: {
    required: () => ['babysit.md'],
    activeSkills: () => ['kelin-watch', 'kelin-branches', 'kelin-ship'],
    checks: () => ['watch.mjs', 'merge-lane.mjs'],
    humanSummary: '值守已开 PR 的 CI、评审评论与分支清理，合并与部署仍守门禁',
  },
  map: {
    required: (m) => (m === 'legacy' || m === 'audit' ? ['feature-map.json'] : []),
    activeSkills: (m) => (m === 'legacy' || m === 'audit' ? ['kelin-map'] : ['kelin-map', 'kelin-plan']),
    checks: (m) => (m === 'legacy' || m === 'audit' ? ['map-check.mjs'] : []),
    humanSummary: '摸清改动范围、影响面和对应要测的功能',
  },
  audit: {
    required: () => ['audit.md'],
    activeSkills: () => ['kelin-audit'],
    checks: () => ['audit-check.mjs'],
    humanSummary: '只读体检全仓，输出按严重度分级和覆盖声明的审查报告',
  },
  design: {
    required: () => ['plan.md', 'plan-gate.json'],
    activeSkills: (m) => ['kelin-plan', 'kelin-delegate', ...(m === 'light' ? [] : ['kelin-product'])],
    checks: () => ['check-plan.mjs', 'plan-gate.mjs'],
    humanSummary: '每份计划开工前都要独立只读复审，优先用 Codex，非阻塞问题记录后放行',
  },
  build: {
    required: () => [],
    activeSkills: (m) => (m === 'fix' ? ['kelin-correctness', 'kelin-guard'] : ['kelin-correctness', 'kelin-safety']),
    checks: () => ['unit-tests'],
    humanSummary: '测试先行做小步实现，修 bug 时顺带补上防再犯检查',
  },
  verify: {
    required: () => ['verify.json', 'acceptance.json'],
    activeSkills: () => ['kelin-verify', 'kelin-verify-app'],
    checks: (m) => (m === 'light' ? ['run-acceptance.mjs', 'preflight.mjs'] : ['run-acceptance.mjs']),
    humanSummary: '跑真机验收与本地验证脚本，拿到可核对的通过证据',
  },
  review: {
    required: () => ['review-gate.json'],
    activeSkills: () => ['kelin-review', 'kelin-ui'],
    checks: () => ['gate-scan.mjs', 'review-check.mjs'],
    humanSummary: '交付前自审和门禁扫描，确认无 P0/P1 问题并留指纹',
  },
  refine: {
    required: () => [],
    activeSkills: () => ['kelin-refine', 'kelin-neat'],
    checks: () => ['run-acceptance.mjs', 'neat-check.mjs'],
    humanSummary: '精简多余代码和注释、对齐文档，代码有改动才重跑验收',
  },
  ship: {
    required: () => [],
    activeSkills: () => ['kelin-neat', 'kelin-brief', 'kelin-ship', 'kelin-watch'],
    checks: () => ['preflight.mjs', 'neat-check.mjs'],
    humanSummary: '生成交付说明并跑合并前预检（默认不部署、不自行合入）',
  },
  reflect: {
    required: () => [],
    activeSkills: () => ['kelin-reflect'],
    checks: () => ['decision-check.mjs'],
    humanSummary: '沉淀稳定结论与关键决策，便于下次直接续跑',
  },
  done: {
    required: () => [],
    activeSkills: () => [],
    checks: () => [],
    humanSummary: '本轮流程已完成；开启下一需求时可再次 init 自动归档旧记录',
  },
};

export const PHASES_BY_MODE = {
  feature: ['intake', 'map', 'design', 'build', 'verify', 'review', 'refine', 'ship', 'reflect', 'done'],
  fix: ['intake', 'map', 'design', 'build', 'verify', 'review', 'refine', 'ship', 'reflect', 'done'],
  legacy: ['intake', 'map', 'design', 'build', 'verify', 'review', 'refine', 'ship', 'reflect', 'done'],
  audit: ['intake', 'map', 'audit', 'reflect', 'done'],
  light: ['intake', 'build', 'verify', 'done'],
  investigate: ['intake', 'investigate', 'done'],
  prototype: ['intake', 'prototype', 'done'],
  resume: ['intake', 'handoff', 'done'],
  babysit: ['intake', 'babysit', 'done'],
};

export const MODES = Object.keys(PHASES_BY_MODE);
export const phasesFor = (currentMode) => PHASES_BY_MODE[currentMode] || PHASES_BY_MODE.feature;
export const GATE_FREE_TRANSITIONS = {
  feature: new Set(['intake->map', 'map->design', 'reflect->done']),
  fix: new Set(['intake->map', 'map->design', 'reflect->done']),
  legacy: new Set(['reflect->done']),
  audit: new Set(['reflect->done']),
};

export function planAdvancePath(currentMode, currentPhase, targetPhase) {
  const phases = phasesFor(currentMode);
  const fromIndex = phases.indexOf(currentPhase);
  if (fromIndex < 0) return { ok: false, code: 2, error: `Unknown phase: ${currentPhase}` };
  const toIndex = phases.indexOf(targetPhase);
  if (toIndex < 0) return { ok: false, code: 2, error: `Unknown target phase for ${currentMode}: ${targetPhase}` };
  if (toIndex <= fromIndex) {
    return { ok: false, code: 1, error: `Target phase ${targetPhase} is not ahead of ${currentPhase}` };
  }
  const allowed = Object.hasOwn(GATE_FREE_TRANSITIONS, currentMode) ? GATE_FREE_TRANSITIONS[currentMode] : null;
  for (let i = fromIndex; i < toIndex; i += 1) {
    const from = phases[i];
    const next = phases[i + 1];
    if (!allowed?.has(`${from}->${next}`)) {
      return {
        ok: false,
        code: 1,
        blockedAt: from,
        error: `Refusing advance --to ${targetPhase}: ${from} to ${next} in ${currentMode} requires single-step gated advance`,
      };
    }
  }
  return { ok: true, steps: phases.slice(fromIndex + 1, toIndex + 1) };
}
const resolveField = (value, currentMode) => (typeof value === 'function' ? value(currentMode) : value || []);
export const required = (phase, currentMode) => (PHASE_TABLE[phase] ? resolveField(PHASE_TABLE[phase].required, currentMode) : []);

export function phaseMeta(phase, currentMode = 'feature') {
  const entry = PHASE_TABLE[phase];
  if (!entry) return { required: [], activeSkills: [], checks: [], humanSummary: '' };
  return {
    required: resolveField(entry.required, currentMode),
    activeSkills: resolveField(entry.activeSkills, currentMode),
    checks: resolveField(entry.checks, currentMode),
    humanSummary: entry.humanSummary || '',
  };
}

export function resolvePhase(currentMode, currentPhase) {
  if (currentMode === 'audit' && !PHASES_BY_MODE.audit.includes(currentPhase)) {
    return currentPhase === 'ship' ? 'reflect' : 'audit';
  }
  if (currentMode === 'light' && !PHASES_BY_MODE.light.includes(currentPhase)) {
    if (currentPhase === 'design') return 'build';
    if (currentPhase === 'ship') return 'verify';
    if (currentPhase === 'reflect') return 'done';
  }
  return currentPhase;
}

export const parseJsonSafe = (raw) => {
  try { return { ok: true, value: JSON.parse(raw), error: '' }; }
  catch (error) { return { ok: false, value: null, error: error instanceof Error ? error.message : String(error) }; }
};

export const quoteArg = (val) => (/^[A-Za-z0-9_./:-]+$/.test(String(val)) ? String(val) : `'${String(val).replace(/'/g, `'\\''`)}'`);

const isWithinDir = (parentReal, childReal) => {
  const rel = path.relative(parentReal, childReal);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

export const assertSafeWriteTarget = (baseDir, targetPath) => {
  const baseReal = existsSync(baseDir) ? realpathSync(baseDir) : path.resolve(baseDir);
  const rel = path.relative(path.resolve(baseDir), path.resolve(targetPath));
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`Refusing target outside project root: ${targetPath}`);
  let cursor = path.resolve(baseDir);
  for (const part of (rel ? rel.split(path.sep).filter(Boolean) : [])) {
    cursor = path.join(cursor, part);
    const st = lstatSync(cursor, { throwIfNoEntry: false });
    if (!st) break;
    if (st.isSymbolicLink()) throw new Error(`Refusing symlink target inside project write path: ${path.relative(baseDir, cursor)}`);
    if (!isWithinDir(baseReal, realpathSync(cursor))) throw new Error(`Refusing path escaping project root: ${path.relative(baseDir, cursor)}`);
  }
};

export const modeCmd = (subArgs) => `node ${quoteArg(path.join(SKILLS_DIR, 'kelin-mode', 'scripts', 'mode.mjs'))} ${subArgs.map(quoteArg).join(' ')}`;

export const writeStateSafe = (root, stateFile, state) => {
  try {
    assertSafeWriteTarget(root, path.dirname(stateFile));
    assertSafeWriteTarget(root, stateFile);
    const tmpFile = `${stateFile}.tmp-${process.pid}-${randomUUID()}`;
    assertSafeWriteTarget(root, tmpFile);
    writeFileSync(tmpFile, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(tmpFile, stateFile);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
};

export const loadState = (root, stateFile, { migrate = false } = {}) => {
  if (!existsSync(stateFile)) {
    console.error(`No .kelin/state.json under ${root}; run init first`);
    process.exit(2);
  }
  const state = JSON.parse(readFileSync(stateFile, 'utf8'));
  const resolved = resolvePhase(state?.mode, state?.phase);
  if (resolved !== state?.phase) {
    const from = state.phase;
    state.phase = resolved;
    if (migrate) {
      if (!Array.isArray(state.history)) state.history = [];
      state.history.push({ phase: resolved, migratedFrom: from, at: new Date().toISOString() });
      writeStateSafe(root, stateFile, state);
    }
  }
  return state;
};

const runPreflightGate = (root, mode, missing) => {
  if (!isGitRepo(root)) return;
  const preflightScript = path.resolve(SKILLS_DIR, 'kelin-ship', 'scripts', 'preflight.mjs');
  if (!existsSync(preflightScript)) {
    missing.push('preflight.mjs (unavailable)');
    return;
  }
  const pre = spawnSync(
    process.execPath,
    [preflightScript, '--root', root, '--strict-gates', mode === 'light' ? '--no-review' : '--require-review'],
    { cwd: root, encoding: 'utf8' },
  );
  const parsed = parseJsonSafe(pre.stdout || '');
  const prePayload = parsed.ok ? parsed.value : null;
  if (pre.error || !prePayload || pre.status !== 0) {
    const detail = Array.isArray(prePayload?.findings) && prePayload.findings.length
      ? prePayload.findings.map((f) => `${f.code}: ${f.detail}`).join('; ')
      : (pre.stderr || `exit ${pre.status}`).trim().slice(0, 160);
    missing.push(`preflight (${detail})`);
  }
};

const asciiClamp = (value) => String(value ?? '').replace(/[^\x20-\x7E]/g, ' ').replace(/[<>`]/g, "'").replace(/\s+/g, ' ').trim().slice(0, 160);

const checkChangedFeatures = (dir, verifyFile, missing) => {
  const changedFeaturesFile = path.join(dir, 'changed-features.json');
  if (!existsSync(changedFeaturesFile)) return;
  const parsedChanged = parseJsonSafe(readFileSync(changedFeaturesFile, 'utf8'));
  if (!parsedChanged.ok) return missing.push('changed-features.json (unreadable)');
  const rec = parsedChanged.value;
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return missing.push('changed-features.json (corrupt coverage record: rerun map-check --write)');
  if (!Array.isArray(rec.features) || rec.features.some((f) => typeof f !== 'string' || !f)) return missing.push('changed-features.json (features must be an array of non-empty strings)');
  const parsedVerify = parseJsonSafe(existsSync(verifyFile) ? readFileSync(verifyFile, 'utf8') : '');
  if (!parsedVerify.ok || !Array.isArray(parsedVerify.value?.checks)) return;
  const covered = new Set(parsedVerify.value.checks
    .filter((c) => c?.skipped !== true && typeof c?.feature === 'string' && c.feature)
    .map((c) => c.feature));
  const uncovered = [...new Set(rec.features)].filter((f) => !covered.has(f));
  if (uncovered.length) missing.push(`changed-features.json (features without non-skipped verify.json coverage: ${asciiClamp(uncovered.join(', '))})`);
};

const isSafeExistingFile = (baseReal, targetPath) => {
  try {
    const abs = path.resolve(targetPath);
    if (abs === baseReal) return false;
    assertSafeWriteTarget(baseReal, abs);
    const st = lstatSync(abs, { throwIfNoEntry: false });
    return Boolean(st && !st.isSymbolicLink() && st.isFile());
  } catch { return false; }
};

const verifyStamp = (root, dir, missing, beforeShip, checkFn, cachedWt = null) => {
  if (!isGitRepo(root)) return;
  if (!computeWorktreeFingerprint) return missing.push('review.json (fingerprint helper unavailable in Git repo)');
  const wt = cachedWt || computeWorktreeFingerprint(root);
  if (!wt.isGit) return;
  const stampFile = path.join(dir, 'review.json');
  if (!existsSync(stampFile)) return missing.push(beforeShip ? 'review.json (stale before ship)' : 'review.json (missing: run review-check.mjs --write)');
  const parsed = parseJsonSafe(readFileSync(stampFile, 'utf8'));
  const stamp = parsed.ok && parsed.value && typeof parsed.value === 'object' ? parsed.value : null;
  if (!stamp || stamp.fingerprint !== wt.fingerprint) return missing.push(beforeShip ? 'review.json (stale before ship)' : 'review.json (stale: rerun review-check.mjs --write)');
  if (stamp.verdict === 'blocked') return missing.push(beforeShip ? 'review.json (verdict is blocked before ship)' : 'review.json (verdict is blocked: resolve P0/P1 and rerun review-check.mjs --write)');
  checkFn(stamp);
};

const validateReviewGate = (root, dir, missing, beforeShip) => {
  const rootReal = realpathSync(root);
  const gatePath = path.join(rootReal, '.kelin', 'review-gate.json');
  const suffix = beforeShip ? ' before ship' : '';
  if (lstatSync(gatePath, { throwIfNoEntry: false })) {
    const wt = isGitRepo(root) && computeWorktreeFingerprint ? computeWorktreeFingerprint(root) : null;
    const repoReal = wt?.isGit ? realpathSync(wt.repo) : rootReal;
    if (!isSafeExistingFile(repoReal, gatePath)) return missing.push('review-gate.json (unsafe symlink or non-file)');
    if (!checkReviewGateSpec) return missing.push('review-gate.json (kelin-review validator unavailable)');
    const gateRaw = readFileSync(gatePath, 'utf8');
    const parsedGate = parseJsonSafe(gateRaw);
    if (!parsedGate.ok) return missing.push(`review-gate.json (invalid JSON: ${asciiClamp(parsedGate.error)})`);
    const checked = checkReviewGateSpec(parsedGate.value);
    if (!checked.ok) return missing.push(`review-gate.json (${asciiClamp(checked.problems.map((p) => `${p.code}: ${p.detail}`).join('; '))}${suffix})`);
    const namedReport = typeof parsedGate.value?.report === 'string' && parsedGate.value.report.trim() ? parsedGate.value.report.trim() : '';
    const reportTarget = namedReport ? path.resolve(rootReal, namedReport) : '';
    if (namedReport && (reportTarget === gatePath || reportTarget === path.join(rootReal, '.kelin', 'review.json') || !isSafeExistingFile(repoReal, reportTarget))) {
      return missing.push(`review-gate.json (missing or unsafe report: ${asciiClamp(namedReport)})`);
    }
    const expectedGateHash = createHash('sha256').update(gateRaw).digest('hex');
    return verifyStamp(root, dir, missing, beforeShip, (stamp) => {
      if (stamp.sourceKind !== 'json-gate' || stamp.gateHash !== expectedGateHash) {
        return missing.push(`review.json (stale: review-gate.json changed${beforeShip ? ' before ship' : ' since review-check.mjs --write'})`);
      }
      if (stamp.reportHash) {
        const reportAbs = stamp.reportFile ? path.resolve(repoReal, stamp.reportFile) : path.join(rootReal, '.kelin', 'review.md');
        if (!isSafeExistingFile(repoReal, reportAbs) || createHash('sha256').update(readFileSync(reportAbs, 'utf8')).digest('hex') !== stamp.reportHash) {
          missing.push(`review.json (stale: companion report changed${beforeShip ? ' before ship' : ' since review-check.mjs --write'})`);
        }
      } else if (namedReport) {
        missing.push(beforeShip ? 'review.json (stale: named report unbound before ship)' : 'review.json (stale: rerun review-check.mjs --write to bind report)');
      }
    }, wt);
  }
  const reviewPath = path.join(dir, 'review.md');
  if (!existsSync(reviewPath)) { if (beforeShip) missing.push('review-gate.json (missing before ship)'); return; }
  const reviewRaw = readFileSync(reviewPath, 'utf8');
  if (!hasUnresolvedHighSeverity || !evaluateReviewReport) return missing.push('review.md (kelin-review validator unavailable)');
  if (hasUnresolvedHighSeverity(reviewRaw)) return missing.push(beforeShip ? 'review.md (unresolved P0/P1 findings before ship)' : 'review.md (unresolved P0/P1 findings must be resolved before leaving review)');
  const reportEval = evaluateReviewReport(reviewRaw);
  if (!reportEval.ok) return missing.push(`review.md (${reportEval.reason}: add frontmatter verdict: clean|findings with notes or trailing CLEAN/FINDINGS)`);
  const expectedHash = createHash('sha256').update(reviewRaw).digest('hex');
  verifyStamp(root, dir, missing, beforeShip, (stamp) => {
    if (stamp.sourceKind === 'json-gate') missing.push(`review.json (stale: stamped review-gate.json missing${suffix})`);
    else if (stamp.reportHash !== expectedHash) missing.push(`review.json (stale: review.md changed${beforeShip ? ' before ship' : ' since review-check.mjs --write'})`);
  });
};

export const inspect = (root, dir, state) => {
  const files = required(state.phase, state.mode).map((file) => {
    if (state.phase === 'review' && file === 'review-gate.json') {
      const hasGate = Boolean(lstatSync(path.join(dir, 'review-gate.json'), { throwIfNoEntry: false }));
      const hasLegacy = existsSync(path.join(dir, 'review.md'));
      return { file: !hasGate && hasLegacy ? 'review.md' : 'review-gate.json', exists: hasGate || hasLegacy };
    }
    return { file, exists: existsSync(path.join(dir, file)) };
  });
  const missing = files.filter((entry) => !entry.exists).map((entry) => entry.file);
  if (['build', 'verify', 'review', 'refine', 'ship'].includes(state.phase)) {
    const check = checkWorkflow?.(root);
    if (!check) missing.push('kelin-plan validator unavailable');
    else if (check.error) missing.push(check.error);
  }
  if (['build', 'verify', 'review', 'refine', 'ship', 'reflect'].includes(state.phase)) {
    const job = activeWriter?.(root);
    if (job) missing.push('Background writer ' + job + ' pending. Check delegate status before advancing.');
  }
  const verifyFile = path.join(dir, 'verify.json');
  const acceptanceFile = path.join(dir, 'acceptance.json');

  for (const [phase, file] of [['investigate', 'investigation.md'], ['prototype', 'prototype.md'], ['handoff', 'handoff.md'], ['babysit', 'babysit.md']]) {
    if (state.phase === phase && !missing.length && !readFileSync(path.join(dir, file), 'utf8').trim()) {
      missing.push(`${file} (empty)`);
    }
  }
  if (state.phase === 'map' && !missing.length) {
    if (state.mode === 'legacy' || state.mode === 'audit') {
      const mapPath = path.join(dir, 'feature-map.json');
      const parsedMap = parseJsonSafe(readFileSync(mapPath, 'utf8'));
      if (!parsedMap.ok || !parsedMap.value || typeof parsedMap.value !== 'object' || Array.isArray(parsedMap.value)) {
        missing.push('feature-map.json (invalid JSON object)');
      } else {
        const mapCheckScript = path.join(SKILLS_DIR, 'kelin-map', 'scripts', 'map-check.mjs');
        if (!existsSync(mapCheckScript)) {
          missing.push('feature-map.json (kelin-map validator unavailable)');
        } else {
          const mapRes = spawnSync(process.execPath, [mapCheckScript, mapPath, '--root', root], { encoding: 'utf8' });
          if (mapRes.status !== 0) {
            const parsedRes = parseJsonSafe(mapRes.stdout);
            const detail = parsedRes.ok && Array.isArray(parsedRes.value?.problems)
              ? parsedRes.value.problems.slice(0, 3).join('; ')
              : (mapRes.stderr || mapRes.stdout).trim().slice(0, 160);
            missing.push(`feature-map.json (${detail || 'map-check failed'})`);
          }
        }
      }
    } else {
      const scopePath = path.join(dir, 'scope.md');
      if (existsSync(scopePath) && !readFileSync(scopePath, 'utf8').trim()) {
        missing.push('scope.md (empty)');
      }
    }
  }
  if (state.phase === 'audit' && !missing.length) {
    if (!validateAuditReport) missing.push('audit.md (kelin-audit validator unavailable)');
    else {
      const result = validateAuditReport(readFileSync(path.join(dir, 'audit.md'), 'utf8'));
      if (!result.ok) missing.push(`audit.md (${result.problems.join('; ')})`);
    }
  }
  if (state.phase === 'design' && !missing.includes('plan.md')) {
    const planFile = path.join(dir, 'plan.md');
    const planBody = readFileSync(planFile, 'utf8');
    if (!validatePlanMarkdown) missing.push('plan.md (kelin-plan validator unavailable)');
    else {
      const checkedPlan = validatePlanMarkdown(planBody, state.mode === 'light' ? 'light' : 'standard');
      if (!checkedPlan.ok) missing.push(`plan.md (${checkedPlan.problems.join('; ')})`);
    }
    const gateFile = path.join(dir, 'plan-gate.json');
    if (!missing.includes('plan-gate.json')) {
      if (!validatePlanGate) missing.push('plan-gate.json (kelin-plan gate validator unavailable)');
      else {
        const parsedGate = parseJsonSafe(readFileSync(gateFile, 'utf8'));
        if (!parsedGate.ok) missing.push(`plan-gate.json (${parsedGate.error})`);
        else {
          const checkedGate = validatePlanGate(parsedGate.value, { baseDir: dir, planFile, requireResolved: true });
          if (!checkedGate.ok) missing.push(`plan-gate.json (${checkedGate.problems.map((p) => `${p.code}: ${p.detail}`).join('; ')})`);
        }
      }
    }
  }
  if (state.phase === 'verify' && !missing.length) {
    checkAcceptance(acceptanceFile, verifyFile, missing, root);
    checkChangedFeatures(dir, verifyFile, missing);
    if (state.mode === 'light' && !missing.length) runPreflightGate(root, state.mode, missing);
  }
  if (state.phase === 'review' && !missing.length) validateReviewGate(root, dir, missing, false);
  if (state.phase === 'refine') {
    if (!existsSync(acceptanceFile)) missing.push('acceptance.json (missing)');
    else checkAcceptance(acceptanceFile, verifyFile, missing, root);
  }
  if (state.phase === 'ship') {
    if (!existsSync(acceptanceFile)) {
      if (!missing.includes('acceptance.json (missing)')) missing.push('acceptance.json (missing)');
    } else checkAcceptance(acceptanceFile, verifyFile, missing, root);
    if (state.mode !== 'light') validateReviewGate(root, dir, missing, true);
    runPreflightGate(root, state.mode, missing);
  }
  return { files, missing, ready: missing.length === 0 };
};
