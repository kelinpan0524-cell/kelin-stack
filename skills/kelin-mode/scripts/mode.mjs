#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SKILLS_DIR = path.resolve(import.meta.dirname, '..', '..');
const WORKFLOW_MARKER = '<!-- kelin:workflow:start -->';
const VALID_HOSTS = new Set(['antigravity', 'codex', 'zcode', 'workbuddy', 'hermes']);
const RUN_ARTIFACTS = [
  'scope.md', 'feature-map.json', 'audit.md', 'goal.md', 'plan.md', 'plan-gate.json',
  'build.md', 'verify.json', 'acceptance.json', 'review.md', 'review.json', 'refine.md',
  'ship.md', 'reflect.md', 'investigation.md', 'prototype.md', 'handoff.md', 'babysit.md',
  'changed-features.json',
];

const loadOptional = async (rel, exportName) => {
  const file = path.resolve(SKILLS_DIR, rel);
  if (!existsSync(file)) return null;
  try {
    const mod = await import(pathToFileURL(file).href);
    return mod[exportName] || null;
  } catch {
    return null;
  }
};

const validateAuditReport = await loadOptional('kelin-audit/scripts/audit-check.mjs', 'validateAuditReport');
const validateGoalMarkdown = await loadOptional('kelin-goal/scripts/goal-check.mjs', 'validateGoalMarkdown');
const validatePlanMarkdown = await loadOptional('kelin-plan/scripts/check-plan.mjs', 'validatePlanMarkdown');
const validatePlanGate = await loadOptional('kelin-plan/scripts/plan-gate.mjs', 'validatePlanGate');
const computeWorktreeFingerprint = await loadOptional('kelin-review/scripts/fingerprint.mjs', 'computeWorktreeFingerprint');
const hasUnresolvedHighSeverity = await loadOptional('kelin-review/scripts/review-check.mjs', 'hasUnresolvedHighSeverity');
const evaluateReviewReport = await loadOptional('kelin-review/scripts/review-check.mjs', 'evaluateReviewReport');

const isGitRepo = (projectRoot) => spawnSync('git', ['-C', projectRoot, 'rev-parse', '--git-dir'], { encoding: 'utf8' }).status === 0;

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
    required: (m) => (m === 'legacy' || m === 'audit' ? ['feature-map.json'] : ['scope.md']),
    activeSkills: (m) => (m === 'legacy' || m === 'audit' ? ['kelin-map'] : ['kelin-map', 'kelin-blast-radius']),
    checks: (m) => (m === 'legacy' || m === 'audit' ? ['map-check.mjs'] : ['scope.md']),
    humanSummary: '摸清改动范围、影响面和对应要测的功能',
  },
  audit: {
    required: () => ['audit.md'],
    activeSkills: () => ['kelin-audit'],
    checks: () => ['audit-check.mjs'],
    humanSummary: '只读体检全仓，输出按严重度分级和覆盖声明的审查报告',
  },
  design: {
    required: () => ['goal.md', 'plan.md'],
    activeSkills: (m) => (m === 'light' ? ['kelin-goal', 'kelin-plan'] : ['kelin-goal', 'kelin-plan', 'kelin-product', 'kelin-blast-radius']),
    checks: () => ['goal-check.mjs', 'check-plan.mjs', 'plan-gate.mjs'],
    humanSummary: '定清验收目标与可执行计划，跨模块先做设计与影响面检查',
  },
  build: {
    required: () => ['build.md'],
    activeSkills: (m) => (m === 'fix' ? ['kelin-tdd', 'kelin-guard', 'kelin-correctness'] : ['kelin-tdd', 'kelin-correctness', 'kelin-safety']),
    checks: () => ['unit-tests'],
    humanSummary: '测试先行做小步实现，修 bug 时顺带补上防再犯检查',
  },
  verify: {
    required: () => ['verify.json', 'acceptance.json'],
    activeSkills: () => ['kelin-verify', 'kelin-verify-app', 'kelin-health'],
    checks: () => ['run-acceptance.mjs', 'health-check.mjs'],
    humanSummary: '跑真机验收与本地验证脚本，拿到可核对的通过证据',
  },
  review: {
    required: () => ['review.md'],
    activeSkills: () => ['kelin-review', 'kelin-ui'],
    checks: () => ['gate-scan.mjs', 'review-check.mjs'],
    humanSummary: '交付前自审和门禁扫描，确认无 P0/P1 问题并留指纹',
  },
  refine: {
    required: () => ['refine.md'],
    activeSkills: () => ['kelin-refine', 'kelin-neat'],
    checks: () => ['run-acceptance.mjs', 'neat-check.mjs'],
    humanSummary: '精简多余代码和注释、对齐文档，改完再重跑一次验收',
  },
  ship: {
    required: () => ['ship.md'],
    activeSkills: () => ['kelin-neat', 'kelin-brief', 'kelin-ship', 'kelin-watch'],
    checks: () => ['preflight.mjs', 'neat-check.mjs'],
    humanSummary: '生成交付说明并跑合并前预检（默认不部署、不自行合入）',
  },
  reflect: {
    required: () => ['reflect.md'],
    activeSkills: () => ['kelin-reflect', 'kelin-decision-log'],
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
  light: ['intake', 'design', 'build', 'verify', 'ship', 'reflect', 'done'],
  investigate: ['intake', 'investigate', 'done'],
  prototype: ['intake', 'prototype', 'done'],
  resume: ['intake', 'handoff', 'done'],
  babysit: ['intake', 'babysit', 'done'],
};

const MODES = Object.keys(PHASES_BY_MODE);
const phasesFor = (currentMode) => PHASES_BY_MODE[currentMode] || PHASES_BY_MODE.feature;
const resolveField = (value, currentMode) => (typeof value === 'function' ? value(currentMode) : value || []);
const required = (phase, currentMode) => (PHASE_TABLE[phase] ? resolveField(PHASE_TABLE[phase].required, currentMode) : []);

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
  return currentPhase;
}

const parseJsonSafe = (raw) => {
  try {
    return { ok: true, value: JSON.parse(raw), error: '' };
  } catch (error) {
    return { ok: false, value: null, error: error instanceof Error ? error.message : String(error) };
  }
};

const quoteArg = (val) => (/^[A-Za-z0-9_./:-]+$/.test(String(val)) ? String(val) : `'${String(val).replace(/'/g, `'\\''`)}'`);

const isWithinDir = (parentReal, childReal) => {
  const rel = path.relative(parentReal, childReal);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

const assertSafeWriteTarget = (baseDir, targetPath) => {
  const baseReal = existsSync(baseDir) ? realpathSync(baseDir) : path.resolve(baseDir);
  const rel = path.relative(path.resolve(baseDir), path.resolve(targetPath));
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Refusing target outside project root: ${targetPath}`);
  }
  const parts = rel ? rel.split(path.sep).filter(Boolean) : [];
  let cursor = path.resolve(baseDir);
  for (let i = 0; i < parts.length; i += 1) {
    cursor = path.join(cursor, parts[i]);
    const st = lstatSync(cursor, { throwIfNoEntry: false });
    if (!st) break;
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing symlink target inside project write path: ${path.relative(baseDir, cursor)}`);
    }
    if (!isWithinDir(baseReal, realpathSync(cursor))) {
      throw new Error(`Refusing path escaping project root: ${path.relative(baseDir, cursor)}`);
    }
  }
};

const modeCmd = (subArgs) => `node ${quoteArg(path.join(SKILLS_DIR, 'kelin-mode', 'scripts', 'mode.mjs'))} ${subArgs.map(quoteArg).join(' ')}`;

const writeStateSafe = (root, stateFile, state) => {
  try {
    const dir = path.dirname(stateFile);
    assertSafeWriteTarget(root, dir);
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

const hasCrossModuleHint = (text) => /(跨模块|多模块|cross[- ]?module|架构重构)/i.test(String(text || ''));

const detectCrossModule = (dir, currentMode) => {
  if (currentMode === 'legacy') return true;
  const mapFile = path.join(dir, 'feature-map.json');
  if (existsSync(mapFile)) {
    const parsed = parseJsonSafe(readFileSync(mapFile, 'utf8'));
    if (parsed.ok && parsed.value && typeof parsed.value === 'object') {
      const owners = Array.isArray(parsed.value.owners) ? parsed.value.owners : [];
      const features = new Set(owners.map((o) => o?.feature).filter(Boolean));
      const roots = Array.isArray(parsed.value.roots) ? parsed.value.roots.filter(Boolean) : [];
      if (parsed.value.crossModule === true || features.size >= 2 || roots.length >= 2) return true;
    }
  }
  const scopeFile = path.join(dir, 'scope.md');
  if (existsSync(scopeFile)) {
    const body = readFileSync(scopeFile, 'utf8');
    const explicitCross = /(?:跨模块|cross[- ]?module)\s*[:：=]?\s*(?:是|yes|true|\brequired\b)/i.test(body)
      && !/(?:跨模块|cross[- ]?module)\s*[:：=]?\s*(?:否|no|false|不需要|非)/i.test(body);
    if (explicitCross) return true;
    const modsMatch = /(?:涉及模块|影响模块|modules?)\s*[:：]\s*([^\n]+)/i.exec(body);
    if (modsMatch) {
      const items = modsMatch[1].split(/[,，、;；]+/).map((s) => s.trim()).filter(Boolean);
      if (items.length >= 2) return true;
    }
    const dirHits = new Set();
    for (const match of body.matchAll(/\b(?:src|skills|packages|apps|services|modules|lib)\/([A-Za-z0-9._-]+)\//g)) {
      dirHits.add(match[1]);
    }
    if (dirHits.size >= 2) return true;
  }
  return false;
};

const findVerifySkillsInRoot = (projectRoot) => {
  const found = [];
  for (const rel of ['.zcode/skills', '.agents/skills', '.workbuddy/skills', '.codebuddy/skills', '.hermes/skills']) {
    const base = path.join(projectRoot, rel);
    if (!existsSync(base) || !statSync(base).isDirectory()) continue;
    for (const name of readdirSync(base)) {
      if (/^verify-[a-z0-9][a-z0-9-]{0,62}$/.test(name) && existsSync(path.join(base, name, 'SKILL.md'))) {
        found.push(`${rel}/${name}`);
      }
    }
  }
  return [...new Set(found)].sort();
};

const detectHost = (explicit) => {
  if (explicit) return explicit;
  if (process.env.ZCODE_PLUGIN_ROOT) return 'zcode';
  if (process.env.CODEBUDDY_PLUGIN_ROOT || process.env.WORKBUDDY_PLUGIN_ROOT) return 'workbuddy';
  if (process.env.HERMES_PLUGIN_ROOT) return 'hermes';
  if (process.env.PLUGIN_ROOT) return 'antigravity';
  if (existsSync(path.join(homedir(), '.gemini', 'config', 'plugins', 'kelin-stack'))) return 'antigravity';
  if (existsSync(path.join(homedir(), '.workbuddy', 'plugins', 'marketplaces', 'kelin-stack-market'))) return 'workbuddy';
  const hermesBase = (process.env.HERMES_HOME || '').trim() || path.join(homedir(), '.hermes');
  if (existsSync(path.join(hermesBase, 'plugins', 'kelin-stack'))) return 'hermes';
  if (existsSync(path.join(homedir(), '.codex'))) return 'codex';
  return 'zcode';
};

export function routeTask(task, projectRoot = process.cwd()) {
  const root = path.resolve(projectRoot);
  const text = String(task || '').trim();
  const statePath = path.join(root, '.kelin', 'state.json');
  let resume = null;
  if (existsSync(statePath)) {
    const parsedState = parseJsonSafe(readFileSync(statePath, 'utf8'));
    const existing = parsedState.ok ? parsedState.value : null;
    if (existing && typeof existing === 'object' && MODES.includes(existing.mode) && existing.phase) {
      const resolvedPhase = resolvePhase(existing.mode, existing.phase);
      if (resolvedPhase !== 'done' && PHASE_TABLE[resolvedPhase]) {
        const meta = phaseMeta(resolvedPhase, existing.mode);
        resume = { mode: existing.mode, phase: resolvedPhase, activeSkills: meta.activeSkills, humanSummary: meta.humanSummary };
      }
    }
  }

  const agentsFile = path.join(root, 'AGENTS.md');
  const hasWorkflow = existsSync(agentsFile) && readFileSync(agentsFile, 'utf8').includes(WORKFLOW_MARKER);
  const needsSetup = !hasWorkflow;
  const verifySkills = findVerifySkillsInRoot(root);

  const explicitReadOnly = /(只读|只看|只分析不改|只查不改|仅分析|仅查看|只调研|(?:先)?(?:别|不要|不|勿)(?:改|修改|动|写)(?:任何)?(?:代码|文件)|(?:先)?(?:别|不要|不)(?:改|修改)(?=$|[，,。.！!？?；;]))/i.test(text)
    || /(\bread[- ]?only\b|\b(?:do\s+not|don'?t|without)\s+(?:edit|editing|modify|modifying|change|changing|write|writing)(?:\s+(?:any\s+)?(?:code|files?)\b|(?=$|[.,;!?]))|\bno\s+(?:code\s+)?(?:edits?|changes?|modifications?)\b)/i.test(text);
  const cleanedForWrite = text
    .replace(/(?:先)?(?:别|不要|不|勿)(?:改|修改|动|写|修|修复|提交|建分支)(?:任何)?(?:代码|文件)?/g, '')
    .replace(/(?:怎么|如何|为啥|为什么)(?:实现|修复|修改|改造|重构|迁移)(?:的)?/g, '')
    .replace(/\b(?:do\s+not|don'?t|without|no)\s+(?:edit|editing|modify|modifying|change|changing|write|writing|fix|fixing)(?:\s+(?:any\s+)?(?:code|files?))?/gi, '');
  const hasWriteIntent = /(?:修复|修好|修掉|修改|改一下|改好|帮我改|新增|实现|改造|重构|迁移|加上|写一个|做个|补上|删除|升级|\b(?:implement|build|add|fix|edit|write|refactor|migrate|update|create|change|modify|patch|delete)\b)/i.test(cleanedForWrite);
  const isExplicitSetup = /(kelin[- ]?mode\s+setup|接入\s*kelin|配置\s*kelin|一键接入|环境检查|新手引导)/i.test(text);
  const isGenericSetup = /(\bsetup\b|初始化)/i.test(text);
  const isAudit = /(只审不改|全仓审查|体检报告|\baudit\b|接手体检|哪里最容易出事)/i.test(text)
    || /(?:read[- ]?only\s+(?:code\s+)?review|(?:code\s+)?review\s+only|(?:only|just)\s+(?:do\s+a\s+)?(?:code\s+)?review|\b(?:review|inspect|check)\b.*\b(?:without|no)\s+(?:editing|changing|modifying|writing)\s+(?:code|files))/i.test(text)
    || (/^\s*(?:please\s+)?(?:review|inspect)\b/i.test(text) && !hasWriteIntent);
  const isExplicitDeepSearch = /(深度调研|多角度调研|全网调研|全面调研|竞品调研|行业调研|\bdeep[- ]?search\b|\bdeep[- ]?research\b)/i.test(text);
  const isInvestigateCue = isExplicitDeepSearch || /(调研|查一下|查清楚|排查一下|讲讲原理|怎么工作的|怎么跑的|怎么实现的|怎么判定的|为什么这样设计|为啥这么写|为什么这么写|梳理一下|解释一下|对比一下方案|\binvestigat(?:e|ion)\b|\bhow\s+does\b|\bwhy\s+(?:is|was|does|did)\b|\bexplain\b|\btrace\s+(?:how|why|the)\b)/i.test(text);
  const isBabysit = /(盯\s*pr|盯着.*pr|看下\s*pr|守\s*pr|pr\s*评论|修\s*ci|ci\s*挂了|ci\s*红了|分支清理|清理分支|工作树清理|哪些分支能删|\bbabysit\b|\bwatch\s+pr\b|\bworktree\s+cleanup\b)/i.test(text);
  const isPrototype = !/(?:产品原型|原型图|按原型|照着?原型|demo\s*环境)/i.test(text)
    && /(?:(?:做个?|写个?|搭个?|出个?|先做|快速|最小|抛弃式)\s*原型|原型验证|(?:做个?|写个?|搭个?)\s*demo\b|\bdemo\s*(?:验证|样板|页面)|\bprototype\b|\bpoc\b|最小探针|真探针|先试一下|验证方案可行性|草稿样板|抛弃式)/i.test(text);
  const isPause = /(安全暂停|暂停一下|留个交接|保存现场|先停一下|\bpause[- ]?safely\b)/i.test(text);
  const isPureContinue = /^(继续|接着|continue|resume)$/i.test(text);
  const isPickup = /(接着上次|我们做到哪了|做到哪了|重建现场|恢复上次|\bsession[- ]?pickup\b|\bpick\s+up\s+where\b)/i.test(text)
    || (/接手/.test(text) && !/(祖传|老仓库|重构|迁移)/.test(text) && !hasWriteIntent);

  let mode = 'feature';
  let playbook = 'feature';
  let reason = '多步新需求，走标准规划、实现、验收与自审流程';
  if (isExplicitSetup) {
    mode = 'setup';
    playbook = 'setup';
    reason = '需要初始化或检查项目的 kelin-stack 接入环境';
  } else if (isAudit) {
    mode = 'audit';
    playbook = 'audit';
    reason = '只做全仓只读审查并出覆盖声明，不直接改代码';
  } else if (explicitReadOnly) {
    mode = 'investigate';
    playbook = 'investigate';
    reason = '明确要求只读，走只读调研剧本，输出带文件证据的结论且不改代码不建分支';
  } else if (isBabysit) {
    mode = 'babysit';
    playbook = 'babysit';
    reason = '值守已开 PR 的 CI、评审评论或清理已合分支，走轻量 PR 值守剧本';
  } else if (isPrototype) {
    mode = 'prototype';
    playbook = 'prototype';
    reason = '做抛弃式最小原型或真探针验证方向，不走重型交付门禁';
  } else if (isInvestigateCue && !hasWriteIntent) {
    mode = 'investigate';
    playbook = 'investigate';
    reason = '只读调研与原理查证，输出带文件证据的解释或对比，不改代码也不建分支';
  } else if (isGenericSetup) {
    mode = 'setup';
    playbook = 'setup';
    reason = '需要初始化或检查项目的 kelin-stack 接入环境';
  } else if (isPause) {
    mode = resume ? resume.mode : 'resume';
    playbook = 'pause';
    reason = resume
      ? `暂停当前 ${resume.mode} 流程（${resume.phase} 阶段），整理干净交接点`
      : '整理当前工作区状态并留下安全暂停交接单';
  } else if (isPureContinue || isPickup) {
    mode = resume ? resume.mode : 'resume';
    playbook = 'resume';
    reason = resume
      ? `续接未完成的 ${resume.mode} 流程（当前在 ${resume.phase} 阶段）`
      : '从提交历史与现状重建现场，定位下一步续跑入口';
  } else if (/(老仓库|祖传|重构|迁移|\blegacy\b|\brefactor\b|\bmigrat(?:e|ion)\b|跨仓|多仓库)/i.test(text)) {
    mode = 'legacy';
    playbook = 'legacy';
    reason = '老项目/迁移/跨仓改造，需先建功能地图与基线再切片实施';
  } else if (/(修\s*bug|\bfix\b|报错|失败|崩溃|异常|500|回归|闪退|卡死|修一下)/i.test(text)) {
    mode = 'fix';
    playbook = 'fix';
    reason = '修 bug 或异常回归，走复现测试 + 防再犯加固链路';
  } else if (/(改个文案|改一行|单个文件|typo|错别字|小修|样式微调|\blight\b)/i.test(text)) {
    mode = 'light';
    playbook = 'light';
    reason = '局部小改动，走轻量化规划与快速验证链路';
  }

  if (mode === 'setup') {
    const setupArgs = ['setup', '--root', root];
    return {
      ok: true,
      mode: 'setup',
      playbook: 'setup',
      readOnly: false,
      firstPhase: 'setup',
      phases: ['setup'],
      activeSkills: ['kelin-agents', 'kelin-ci', 'kelin-verify-app'],
      companionSkills: ['kelin-agents', 'kelin-ci', 'kelin-verify-app'],
      needsGrill: false,
      needsSetup,
      verifySkills,
      resume,
      reason,
      nextArgs: setupArgs,
      nextCommand: modeCmd(setupArgs),
    };
  }

  const readOnly = mode === 'audit' || mode === 'investigate';
  const isHandoffPlaybook = mode === 'resume' || playbook === 'resume' || playbook === 'pause';
  const phases = phasesFor(mode);
  const firstPhase = phases[0];
  const companions = new Set(phaseMeta(firstPhase, mode).activeSkills);
  const devFlow = !readOnly && mode !== 'babysit' && !isHandoffPlaybook;
  if (devFlow && /(产品|需求|prd|权限|审批|上传|导出|报价|订单|表单|后台|列表)/i.test(text)) companions.add('kelin-product');
  if (devFlow && /(页面|前端|界面|ui|样式|弹窗|响应|手机端|按钮|layout|css)/i.test(text)) companions.add('kelin-ui');
  if (/(多仓|跨仓|两个仓|共库)/i.test(text)) companions.add('kelin-multirepo');
  if (/(性能|慢|卡顿|耗时|benchmark|压测|延迟)/i.test(text)) companions.add('kelin-benchmark');
  if (mode === 'audit') companions.add('kelin-audit');
  const isDeepSearchCompanion = isExplicitDeepSearch || /(横评|技术选型|竞品对比)/i.test(text);
  if (mode === 'investigate') {
    companions.add('kelin-unslop');
    if (isDeepSearchCompanion) companions.add('kelin-deepsearch');
  }
  if (mode === 'prototype') companions.add('kelin-brief');
  if (mode === 'babysit') companions.add('kelin-ship');
  if (isHandoffPlaybook) {
    companions.add('kelin-recall');
    companions.add('kelin-brief');
  }

  const concreteTarget = /[a-z0-9_-]+\.[a-z0-9]+|\/[a-z0-9_-]+/i.test(text);
  const nonGrillModes = new Set(['light', 'investigate', 'babysit', 'resume']);
  const explicitGrill = /(拷问|\bgrill\b)/i.test(text);
  const needsGrill = explicitGrill || (!nonGrillModes.has(mode) && !isHandoffPlaybook && (
    /(不确定|没想清|帮我想|怎么设计|模糊|大概想做)/i.test(text)
    || (mode === 'feature' && text.length > 0 && text.length <= 14 && !concreteTarget)
  ));
  const companionSkills = needsGrill ? ['kelin-grill', ...[...companions].filter((s) => s !== 'kelin-grill')] : [...companions];

  const nextArgs = resume
    ? ['status', '--root', root]
    : [
        'init',
        '--mode',
        mode,
        ...(text ? ['--task', text] : []),
        ...(hasCrossModuleHint(text) ? ['--cross-module'] : []),
        '--root',
        root,
      ];
  const setupArgs = needsSetup && !resume && !readOnly ? ['setup', '--root', root] : null;
  const nextCommand = setupArgs ? `${modeCmd(setupArgs)} && ${modeCmd(nextArgs)}` : modeCmd(nextArgs);

  return {
    ok: true,
    mode,
    playbook,
    readOnly,
    firstPhase,
    phases,
    activeSkills: phaseMeta(firstPhase, mode).activeSkills,
    companionSkills,
    needsGrill,
    needsSetup,
    verifySkills,
    resume,
    reason,
    nextArgs,
    ...(setupArgs ? { setupArgs } : {}),
    nextCommand,
  };
}

export function runSetup({ root = process.cwd(), host = '', apply = false, withVerifyApp = false, withPrecommit = false, withReviewPolicy = false } = {}) {
  const dirRoot = path.resolve(root);
  const targetHost = detectHost(host);
  if (!VALID_HOSTS.has(targetHost)) {
    return { ok: false, error: `--host must be one of ${[...VALID_HOSTS].join(', ')}` };
  }

  const actions = [];
  const checks = [];
  const nextSteps = [];
  const pushCheck = (id, status, detail, extra = {}) => checks.push({ id, status, detail, ...extra });

  const agentsFile = path.join(dirRoot, 'AGENTS.md');
  const gitignoreFile = path.join(dirRoot, '.gitignore');
  const policyFile = path.join(dirRoot, 'kelin-policy.json');
  const reviewPolicyFile = path.join(dirRoot, 'REVIEW.md');
  try {
    assertSafeWriteTarget(dirRoot, agentsFile);
    assertSafeWriteTarget(dirRoot, gitignoreFile);
    assertSafeWriteTarget(dirRoot, policyFile);
    if (withReviewPolicy && !existsSync(reviewPolicyFile)) {
      assertSafeWriteTarget(dirRoot, reviewPolicyFile);
    }
  } catch (error) {
    return { ok: false, error: error.message, applied: false, root: dirRoot, host: targetHost, checks, actions, nextSteps };
  }
  const agentsExists = existsSync(agentsFile);
  const agentsText = agentsExists ? readFileSync(agentsFile, 'utf8') : '';
  const hasWorkflow = agentsExists && agentsText.includes(WORKFLOW_MARKER);
  const ensureWfScript = path.join(SKILLS_DIR, 'kelin-agents', 'scripts', 'ensure-workflow.mjs');
  if (hasWorkflow) {
    pushCheck('agents-workflow', 'ready', 'AGENTS.md 已包含 kelin 工作流块');
  } else if (!existsSync(ensureWfScript)) {
    pushCheck('agents-workflow', 'unavailable', '未安装 kelin-agents（缺少 ensure-workflow.mjs）');
  } else if (apply) {
    const res = spawnSync(process.execPath, [ensureWfScript, agentsFile], { encoding: 'utf8' });
    const parsed = parseJsonSafe(res.stdout);
    const action = (parsed.ok && parsed.value?.action) || (res.status === 0 ? 'applied' : 'failed');
    pushCheck('agents-workflow', res.status === 0 ? 'applied' : 'error', res.status === 0 ? `已更新 AGENTS.md (${action})` : (res.stderr || res.stdout).trim().slice(0, 160));
    if (res.status === 0) actions.push({ step: 'ensure-workflow', file: 'AGENTS.md', action });
  } else {
    pushCheck('agents-workflow', 'missing', agentsExists ? 'AGENTS.md 缺少 kelin 工作流块' : '缺少 AGENTS.md，将在 --apply 时创建骨架');
    actions.push({ step: 'ensure-workflow', file: 'AGENTS.md', action: agentsExists ? 'would-append' : 'would-create' });
  }

  const isGit = isGitRepo(dirRoot);
  const giText = existsSync(gitignoreFile) ? readFileSync(gitignoreFile, 'utf8') : '';
  const runtimeIgnored = isGit
    ? spawnSync('git', ['-C', dirRoot, 'check-ignore', '-q', '.kelin/state.json'], { encoding: 'utf8' }).status === 0
    : /^\s*\/?\.kelin(?:\/\*?)?\s*$/m.test(giText);
  const ciUnignored = isGit
    ? spawnSync('git', ['-C', dirRoot, 'check-ignore', '-q', '.kelin/ci/agents-check.mjs'], { encoding: 'utf8' }).status !== 0
    : (!/^\s*\/?\.kelin\/?\s*$/m.test(giText) || /^\s*!\/?\.kelin\/ci\/\s*$/m.test(giText));
  const giReady = runtimeIgnored && ciUnignored;
  if (giReady) {
    pushCheck('gitignore', 'ready', '.gitignore 已忽略 .kelin/*（保留 !.kelin/ci/ 可追踪）');
  } else if (apply) {
    let nextGi = giText.replace(/^\s*\/?\.kelin\/?\s*$/gm, '.kelin/*');
    if (nextGi && !nextGi.endsWith('\n')) nextGi += '\n';
    if (!/^\s*\/?\.kelin\/\*\s*$/m.test(nextGi)) nextGi += '.kelin/*\n';
    if (!/^\s*!\/?\.kelin\/ci\/\s*$/m.test(nextGi)) nextGi += '!.kelin/ci/\n';
    writeFileSync(gitignoreFile, nextGi);
    const verifiedRuntime = !isGit || spawnSync('git', ['-C', dirRoot, 'check-ignore', '-q', '.kelin/state.json'], { encoding: 'utf8' }).status === 0;
    const verifiedCi = !isGit || spawnSync('git', ['-C', dirRoot, 'check-ignore', '-q', '.kelin/ci/agents-check.mjs'], { encoding: 'utf8' }).status !== 0;
    if (!verifiedRuntime || !verifiedCi) {
      pushCheck('gitignore', 'error', '写入 .gitignore 后 git check-ignore 校验仍未放行 .kelin/ci/ 或未忽略 .kelin/state.json');
    } else {
      pushCheck('gitignore', 'applied', '已配置 .gitignore 规则（.kelin/* 且保留 !.kelin/ci/）');
      actions.push({ step: 'gitignore', file: '.gitignore', action: 'added-kelin' });
    }
  } else {
    pushCheck('gitignore', 'missing', runtimeIgnored ? '.gitignore 阻断了 .kelin/ci/ 追踪，建议改为 .kelin/* + !.kelin/ci/' : '.gitignore 尚未忽略 .kelin/*');
    actions.push({ step: 'gitignore', file: '.gitignore', action: 'would-add-kelin' });
  }

  const policyCheckScript = path.join(SKILLS_DIR, 'kelin-mode', 'scripts', 'policy-check.mjs');
  if (existsSync(policyFile)) {
    const pCheck = spawnSync(process.execPath, [policyCheckScript, policyFile], { encoding: 'utf8' });
    const parsedP = parseJsonSafe(pCheck.stdout);
    const validPolicy = pCheck.status === 0 && parsedP.ok && parsedP.value?.ok === true;
    pushCheck('policy', validPolicy ? 'ready' : 'error', validPolicy ? '已配置且校验通过 kelin-policy.json' : `kelin-policy.json 无效: ${(pCheck.stderr || parsedP.value?.problems?.join('; ') || 'parse error').slice(0, 140)}`);
  } else if (apply) {
    copyFileSync(path.join(SKILLS_DIR, 'kelin-mode', 'templates', 'kelin-policy.json'), policyFile);
    pushCheck('policy', 'applied', '已生成默认边界策略 kelin-policy.json');
    actions.push({ step: 'policy', file: 'kelin-policy.json', action: 'created' });
  } else {
    pushCheck('policy', 'missing', '尚未创建 kelin-policy.json（将复制安全默认模板）');
    actions.push({ step: 'policy', file: 'kelin-policy.json', action: 'would-create' });
  }

  const reviewPolicyTpl = path.join(SKILLS_DIR, 'kelin-mode', 'templates', 'REVIEW.md');
  if (existsSync(reviewPolicyFile)) {
    pushCheck('review-policy', 'ready', '已配置仓库审查契约 REVIEW.md');
  } else if (withReviewPolicy && apply) {
    if (!existsSync(reviewPolicyTpl)) {
      pushCheck('review-policy', 'error', '缺少模板 skills/kelin-mode/templates/REVIEW.md');
    } else {
      copyFileSync(reviewPolicyTpl, reviewPolicyFile);
      pushCheck('review-policy', 'applied', '已生成仓库审查契约 REVIEW.md（防审查钻牛角尖）');
      actions.push({ step: 'review-policy', file: 'REVIEW.md', action: 'created' });
    }
  } else if (withReviewPolicy) {
    pushCheck('review-policy', 'missing', '尚未创建 REVIEW.md（将复制防钻牛角尖审查契约模板）');
    actions.push({ step: 'review-policy', file: 'REVIEW.md', action: 'would-create' });
  } else {
    pushCheck('review-policy', 'optional', '尚未创建 REVIEW.md（可加 --with-review-policy 生成审查契约）');
  }

  const existingVerify = findVerifySkillsInRoot(dirRoot);
  const genScript = path.join(SKILLS_DIR, 'kelin-verify-app', 'scripts', 'generate.mjs');
  if (withVerifyApp) {
    if (!existsSync(genScript)) {
      pushCheck('verify-app', 'unavailable', '未安装 kelin-verify-app（缺少 generate.mjs）');
    } else {
      const outDir =
        targetHost === 'zcode'
          ? path.join(dirRoot, '.zcode', 'skills')
          : targetHost === 'workbuddy'
            ? path.join(dirRoot, '.workbuddy', 'skills')
            : targetHost === 'hermes'
              ? path.join(dirRoot, '.hermes', 'skills')
              : path.join(dirRoot, '.agents', 'skills');
      const genArgs = apply ? ['--root', dirRoot, '--out', outDir, '--write', '--sync'] : ['--root', dirRoot, '--out', outDir];
      const res = spawnSync(process.execPath, [genScript, ...genArgs], { encoding: 'utf8' });
      const detail = res.status === 0 ? (apply ? '已同步本地 verify-* 验证手册' : '可生成本地 verify-* 验证手册') : (res.stderr || res.stdout).trim().slice(0, 160);
      pushCheck('verify-app', res.status === 0 ? (apply ? 'applied' : 'preview') : 'error', detail);
      if (res.status === 0) actions.push({ step: 'verify-app', outDir: path.relative(dirRoot, outDir), action: apply ? 'synced' : 'would-sync' });
    }
  } else {
    pushCheck('verify-app', existingVerify.length ? 'ready' : 'optional', existingVerify.length ? `已发现本地验证: ${existingVerify.join(', ')}` : '尚未生成本地 verify-*（可加 --with-verify-app）');
  }

  const precommitScript = path.join(SKILLS_DIR, 'kelin-ci', 'scripts', 'install-precommit.mjs');
  if (!isGit) {
    pushCheck('precommit', 'skipped', '当前目录不是 Git 仓库，跳过提交前检查');
  } else if (!existsSync(precommitScript)) {
    pushCheck('precommit', 'unavailable', '未安装 kelin-ci（缺少 install-precommit.mjs）');
  } else {
    const preCheck = spawnSync(process.execPath, [precommitScript, dirRoot, '--check'], { encoding: 'utf8' });
    const parsedPre = parseJsonSafe(preCheck.stdout);
    const preAction = (parsedPre.ok && parsedPre.value?.action) || 'missing';
    if (preAction === 'installed') {
      pushCheck('precommit', 'ready', '已安装 kelin pre-commit 检查');
    } else if (preAction === 'foreign') {
      pushCheck('precommit', 'preserved', '检测到已有自定义 pre-commit，保持不覆盖');
    } else if (withPrecommit && apply) {
      const ins = spawnSync(process.execPath, [precommitScript, dirRoot], { encoding: 'utf8' });
      pushCheck('precommit', ins.status === 0 ? 'applied' : 'error', ins.status === 0 ? '已安装 kelin pre-commit 检查' : (ins.stderr || ins.stdout).trim().slice(0, 160));
      if (ins.status === 0) actions.push({ step: 'precommit', file: '.git/hooks/pre-commit', action: 'installed' });
    } else if (withPrecommit) {
      pushCheck('precommit', 'missing', '尚未安装提交前防误提交检查');
      actions.push({ step: 'precommit', file: '.git/hooks/pre-commit', action: 'would-install' });
    } else {
      pushCheck('precommit', 'optional', '尚未安装提交前防误提交检查（可加 --with-precommit）');
    }
  }

  let budgetInfo = null;
  const budgetRes = spawnSync(process.execPath, [path.join(SKILLS_DIR, 'kelin-mode', 'scripts', 'budget.mjs')], { encoding: 'utf8' });
  if (budgetRes.status === 0) {
    const parsedBudget = parseJsonSafe(budgetRes.stdout);
    budgetInfo = parsedBudget.ok ? parsedBudget.value : null;
  }
  pushCheck('budget', budgetInfo ? 'ready' : 'unknown', budgetInfo ? `建议最多并发 ${budgetInfo.maxAgents} 个工程子代理（只读搜索最多 ${budgetInfo.maxSearchAgents ?? budgetInfo.maxAgents} 个）` : '未能读取内存预算');

  const safetyEnv = (process.env.KELIN_SAFETY || '').trim().toLowerCase();
  const safetyFile = path.join(homedir(), '.kelin', 'safety.mode');
  const safetyVal = safetyEnv || (existsSync(safetyFile) ? readFileSync(safetyFile, 'utf8').trim().toLowerCase() : '');
  pushCheck('safety', safetyVal || 'off', `PreToolUse 安全模式=${safetyVal || 'off'}（默认仅提示；strict 为强拦）`);

  const delegateFile = path.join(homedir(), '.kelin', 'delegate.json');
  pushCheck('delegate', existsSync(delegateFile) ? 'ready' : 'optional', existsSync(delegateFile) ? '已配置 ~/.kelin/delegate.json 审查委托' : '未配置 ~/.kelin/delegate.json（可选）');

  const applyFlags = ['setup', '--root', dirRoot, '--host', targetHost, '--apply'];
  if (withVerifyApp) applyFlags.push('--with-verify-app');
  if (withPrecommit) applyFlags.push('--with-precommit');
  if (withReviewPolicy) applyFlags.push('--with-review-policy');
  const applyArgs = !apply && actions.length ? applyFlags : null;
  const applyCommand = applyArgs ? modeCmd(applyArgs) : null;
  if (applyCommand) nextSteps.push(`确认无误后执行：${applyCommand}`);
  if (!existingVerify.length && !withVerifyApp) nextSteps.push('需要一键生成项目验收手册时可附带 --with-verify-app');
  const routeSample = modeCmd(['route', '--task', '你的需求', '--root', dirRoot]);
  nextSteps.push(`开始做任务前，直接描述你的目标或运行：${routeSample}`);

  const readyCount = checks.filter((c) => c.status === 'ready' || c.status === 'applied').length;
  return {
    ok: checks.every((c) => c.status !== 'error'),
    applied: Boolean(apply),
    root: dirRoot,
    host: targetHost,
    checks,
    actions,
    applyCommand,
    applyArgs,
    nextSteps,
    summary: apply ? `接入配置已执行（${readyCount}/${checks.length} 项就绪）` : `预览完成（未改动文件，${actions.length} 项待应用）`,
  };
}

const normalizeState = (root, state, stateFile, migrate = false) => {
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

const loadState = (root, stateFile, { migrate = false } = {}) => {
  if (!existsSync(stateFile)) {
    console.error(`No .kelin/state.json under ${root}; run init first`);
    process.exit(2);
  }
  return normalizeState(root, JSON.parse(readFileSync(stateFile, 'utf8')), stateFile, migrate);
};

const checkAcceptance = (acceptanceFile, verifyFile, missing, root) => {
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
  if (isGitRepo(root)) {
    if (!computeWorktreeFingerprint) {
      missing.push('acceptance.json (fingerprint helper unavailable in Git repo)');
    } else {
      const wt = computeWorktreeFingerprint(root);
      if (wt.isGit && receipt.worktreeFingerprint !== wt.fingerprint) {
        missing.push('acceptance.json (stale: worktree changed or fingerprint missing)');
      }
    }
  }
};

const inspect = (root, dir, state) => {
  const files = required(state.phase, state.mode).map((file) => ({ file, exists: existsSync(path.join(dir, file)) }));
  const missing = files.filter((entry) => !entry.exists).map((entry) => entry.file);
  const verifyFile = path.join(dir, 'verify.json');
  const acceptanceFile = path.join(dir, 'acceptance.json');

  if (state.phase === 'investigate' && !missing.length) {
    if (!readFileSync(path.join(dir, 'investigation.md'), 'utf8').trim()) {
      missing.push('investigation.md (empty)');
    }
  }
  if (state.phase === 'prototype' && !missing.length) {
    if (!readFileSync(path.join(dir, 'prototype.md'), 'utf8').trim()) {
      missing.push('prototype.md (empty)');
    }
  }
  if (state.phase === 'handoff' && !missing.length) {
    if (!readFileSync(path.join(dir, 'handoff.md'), 'utf8').trim()) {
      missing.push('handoff.md (empty)');
    }
  }
  if (state.phase === 'babysit' && !missing.length) {
    if (!readFileSync(path.join(dir, 'babysit.md'), 'utf8').trim()) {
      missing.push('babysit.md (empty)');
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
    } else if (!readFileSync(path.join(dir, 'scope.md'), 'utf8').trim()) {
      missing.push('scope.md (empty)');
    }
  }
  if (state.phase === 'audit' && !missing.length) {
    if (!validateAuditReport) {
      missing.push('audit.md (kelin-audit validator unavailable)');
    } else {
      const result = validateAuditReport(readFileSync(path.join(dir, 'audit.md'), 'utf8'));
      if (!result.ok) missing.push(`audit.md (${result.problems.join('; ')})`);
    }
  }
  if (state.phase === 'design' && !missing.length) {
    const goalRaw = readFileSync(path.join(dir, 'goal.md'), 'utf8');
    if (!goalRaw.trim()) {
      missing.push('goal.md (empty)');
    } else if (!validateGoalMarkdown) {
      missing.push('goal.md (kelin-goal validator unavailable)');
    } else {
      const checkedGoal = validateGoalMarkdown(goalRaw);
      if (!checkedGoal.ok) missing.push(`goal.md (${checkedGoal.problems.join('; ')})`);
    }
    const planFile = path.join(dir, 'plan.md');
    const planBody = readFileSync(planFile, 'utf8');
    if (!validatePlanMarkdown) {
      missing.push('plan.md (kelin-plan validator unavailable)');
    } else {
      const level = state.mode === 'light' ? 'light' : 'standard';
      const checkedPlan = validatePlanMarkdown(planBody, level);
      if (!checkedPlan.ok) missing.push(`plan.md (${checkedPlan.problems.join('; ')})`);
    }
    const gateFile = path.join(dir, 'plan-gate.json');
    const needsPlanGate = Boolean(state.requiresPlanGate) || detectCrossModule(dir, state.mode);
    if (needsPlanGate && !existsSync(gateFile)) {
      missing.push('plan-gate.json (required for cross-module or legacy plan)');
    } else if (existsSync(gateFile)) {
      if (!validatePlanGate) {
        missing.push('plan-gate.json (kelin-plan gate validator unavailable)');
      } else {
        const parsedGate = parseJsonSafe(readFileSync(gateFile, 'utf8'));
        if (!parsedGate.ok) {
          missing.push(`plan-gate.json (${parsedGate.error})`);
        } else {
          const checkedGate = validatePlanGate(parsedGate.value, { baseDir: dir, planFile, requireResolved: true });
          if (!checkedGate.ok) {
            missing.push(`plan-gate.json (${checkedGate.problems.map((p) => `${p.code}: ${p.detail}`).join('; ')})`);
          }
        }
      }
    }
  }
  if (state.phase === 'build' && !missing.length) {
    if (!readFileSync(path.join(dir, 'build.md'), 'utf8').trim()) {
      missing.push('build.md (empty)');
    }
  }
  if (state.phase === 'verify' && !missing.length) {
    checkAcceptance(acceptanceFile, verifyFile, missing, root);
    // 覆盖闸门独立于验收回执：map-check --write 落下的改动 feature 必须被 verify.json
    // 的非 skipped 检查逐项覆盖，缺一项就拒绝推进；没有 changed-features.json 时行为不变。
    const changedFeaturesFile = path.join(dir, 'changed-features.json');
    if (existsSync(changedFeaturesFile)) {
      const asciiClamp = (value) => String(value ?? '')
        .replace(/[^\x20-\x7E]/g, ' ')
        .replace(/[<>`]/g, "'")
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 160);
      let changedRecord = null;
      let changedParsed = false;
      try {
        changedRecord = JSON.parse(readFileSync(changedFeaturesFile, 'utf8'));
        changedParsed = true;
      } catch {
        missing.push('changed-features.json (unreadable)');
      }
      if (changedParsed && (!changedRecord || typeof changedRecord !== 'object' || Array.isArray(changedRecord))) {
        missing.push('changed-features.json (corrupt coverage record: rerun map-check --write)');
      } else if (changedParsed) {
        if (!Array.isArray(changedRecord?.features) || changedRecord.features.some((feature) => typeof feature !== 'string' || !feature)) {
          missing.push('changed-features.json (features must be an array of non-empty strings)');
        } else {
          let parsedVerify = null;
          try {
            parsedVerify = JSON.parse(readFileSync(verifyFile, 'utf8'));
          } catch {
            // verify.json 缺失或损坏已由 checkAcceptance 上报，这里不重复报
          }
          if (parsedVerify && Array.isArray(parsedVerify.checks)) {
            // 与 map-check --write 的原样落盘口径一致：feature id 逐字节比对，不做 trim 归一化
            const covered = new Set(parsedVerify.checks
              .filter((check) => check?.skipped !== true && typeof check?.feature === 'string' && check.feature)
              .map((check) => check.feature));
            const uncovered = [...new Set(changedRecord.features)].filter((feature) => !covered.has(feature));
            if (uncovered.length) {
              missing.push(`changed-features.json (features without non-skipped verify.json coverage: ${asciiClamp(uncovered.join(', '))})`);
            }
          }
        }
      }
    }
  }
  const validateReviewGate = (beforeShip) => {
    const reviewPath = path.join(dir, 'review.md');
    if (!existsSync(reviewPath)) {
      if (beforeShip) missing.push('review.md (missing before ship)');
      return;
    }
    const reviewRaw = readFileSync(reviewPath, 'utf8');
    if (!hasUnresolvedHighSeverity || !evaluateReviewReport) {
      missing.push('review.md (kelin-review validator unavailable)');
      return;
    }
    if (hasUnresolvedHighSeverity(reviewRaw)) {
      missing.push(beforeShip
        ? 'review.md (unresolved P0/P1 findings before ship)'
        : 'review.md (unresolved P0/P1 findings must be resolved before leaving review)');
      return;
    }
    const reportEval = evaluateReviewReport(reviewRaw);
    if (!reportEval.ok) {
      missing.push(`review.md (${reportEval.reason}: add frontmatter verdict: clean|findings with notes or trailing CLEAN/FINDINGS)`);
      return;
    }
    if (!isGitRepo(root)) return;
    if (!computeWorktreeFingerprint) {
      missing.push('review.json (fingerprint helper unavailable in Git repo)');
      return;
    }
    const wt = computeWorktreeFingerprint(root);
    if (!wt.isGit) return;
    const stampFile = path.join(dir, 'review.json');
    if (!existsSync(stampFile)) {
      missing.push(beforeShip ? 'review.json (stale before ship)' : 'review.json (missing: run review-check.mjs --write)');
      return;
    }
    const parsedStamp = parseJsonSafe(readFileSync(stampFile, 'utf8'));
    const expectedHash = createHash('sha256').update(reviewRaw).digest('hex');
    if (!parsedStamp.ok || parsedStamp.value?.fingerprint !== wt.fingerprint) {
      missing.push(beforeShip ? 'review.json (stale before ship)' : 'review.json (stale: rerun review-check.mjs --write)');
    } else if (parsedStamp.value?.verdict === 'blocked') {
      missing.push(beforeShip
        ? 'review.json (verdict is blocked before ship)'
        : 'review.json (verdict is blocked: resolve P0/P1 and rerun review-check.mjs --write)');
    } else if (parsedStamp.value?.reportHash !== expectedHash) {
      missing.push(beforeShip
        ? 'review.json (stale: review.md changed before ship)'
        : 'review.json (stale: review.md changed since review-check.mjs --write)');
    }
  };

  if (state.phase === 'review' && !missing.length) {
    validateReviewGate(false);
  }
  if (state.phase === 'refine') {
    const refineFile = path.join(dir, 'refine.md');
    if (!existsSync(refineFile) || !readFileSync(refineFile, 'utf8').trim()) missing.push('refine.md (missing or empty)');
    if (!existsSync(acceptanceFile)) missing.push('acceptance.json (missing)');
    else if (existsSync(refineFile) && statSync(acceptanceFile).mtimeMs < statSync(refineFile).mtimeMs) {
      missing.push('acceptance.json (rerun after refine)');
    } else {
      checkAcceptance(acceptanceFile, verifyFile, missing, root);
    }
  }
  if (state.phase === 'ship') {
    if (!existsSync(path.join(dir, 'ship.md')) || !readFileSync(path.join(dir, 'ship.md'), 'utf8').trim()) {
      missing.push('ship.md (missing or empty)');
    }
    if (!existsSync(acceptanceFile)) {
      if (!missing.includes('acceptance.json (missing)')) missing.push('acceptance.json (missing)');
    } else {
      checkAcceptance(acceptanceFile, verifyFile, missing, root);
    }
    if (state.mode !== 'light') {
      validateReviewGate(true);
    }
    if (isGitRepo(root)) {
      const preflightScript = path.resolve(SKILLS_DIR, 'kelin-ship', 'scripts', 'preflight.mjs');
      if (!existsSync(preflightScript)) {
        missing.push('preflight.mjs (unavailable)');
      } else {
        const preflightArgs = [
          preflightScript,
          '--root',
          root,
          '--strict-gates',
          state.mode === 'light' ? '--no-review' : '--require-review',
        ];
        const pre = spawnSync(process.execPath, preflightArgs, { cwd: root, encoding: 'utf8' });
        let prePayload = null;
        try {
          prePayload = pre.stdout ? JSON.parse(pre.stdout) : null;
        } catch {
          prePayload = null;
        }
        if (pre.error || !prePayload || pre.status !== 0) {
          const detail = Array.isArray(prePayload?.findings) && prePayload.findings.length
            ? prePayload.findings.map((f) => `${f.code}: ${f.detail}`).join('; ')
            : (pre.stderr || `exit ${pre.status}`).trim().slice(0, 160);
          missing.push(`preflight (${detail})`);
        }
      }
    }
  }
  if (state.phase === 'reflect' && !missing.length) {
    if (!readFileSync(path.join(dir, 'reflect.md'), 'utf8').trim()) {
      missing.push('reflect.md (empty)');
    }
  }
  return { files, missing, ready: missing.length === 0 };
};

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

  if (command === 'route') {
    const fallbackTask = taskArg || argv.slice(1).find((a) => !a.startsWith('-')) || '';
    console.log(JSON.stringify(routeTask(fallbackTask, root), null, 2));
    process.exit(0);
  }

  if (command === 'setup') {
    const report = runSetup({
      root,
      host: option('--host', ''),
      apply: argv.includes('--apply'),
      withVerifyApp: argv.includes('--with-verify-app'),
      withPrecommit: argv.includes('--with-precommit'),
      withReviewPolicy: argv.includes('--with-review-policy'),
    });
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.ok ? 0 : 2);
  }

  if (command === 'init') {
    let mode = explicitMode;
    if (!mode) {
      if (taskArg) {
        const routed = routeTask(taskArg, root);
        mode = MODES.includes(routed.mode) ? routed.mode : 'feature';
      } else {
        mode = 'feature';
      }
    }
    if (!MODES.includes(mode)) {
      console.error(`--mode must be one of ${MODES.join(', ')}`);
      process.exit(2);
    }
    try {
      assertSafeWriteTarget(root, dir);
      assertSafeWriteTarget(root, stateFile);
    } catch (error) {
      console.error(error.message);
      process.exit(1);
    }

    let archived = '';
    let archivePlan = null;
    if (existsSync(stateFile)) {
      const parsedExisting = parseJsonSafe(readFileSync(stateFile, 'utf8'));
      const existing = parsedExisting.ok ? parsedExisting.value : null;
      if (existing && existing.phase === 'done') {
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
        } catch (error) {
          console.error(error.message);
          process.exit(1);
        }
        archivePlan = { existing, archiveDir, archiveState };
      } else {
        console.error(`Already initialized: ${stateFile}`);
        process.exit(1);
      }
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
      runId: randomUUID(),
      mode,
      ...(crossModule ? { requiresPlanGate: true } : {}),
      ...(taskArg ? { task: taskArg } : {}),
      phase: 'intake',
      started: now,
      history: [{ phase: 'intake', at: now }],
    };
    writeStateSafe(root, stateFile, state);
    const phases = phasesFor(mode);
    const meta = phaseMeta('intake', mode);
    const payload = {
      ok: true,
      root,
      mode,
      phase: 'intake',
      next: phases[1],
      required: required(phases[1], mode),
      activeSkills: meta.activeSkills,
      checks: meta.checks,
      humanSummary: meta.humanSummary,
      ...(archived ? { archived } : {}),
    };
    console.log(JSON.stringify(payload, null, 2));
    process.exit(0);
  }

  if (command === 'status') {
    const state = loadState(root, stateFile, { migrate: false });
    const result = inspect(root, dir, state);
    const phases = phasesFor(state.mode);
    const index = phases.indexOf(state.phase);
    const meta = phaseMeta(state.phase, state.mode);
    console.log(JSON.stringify({
      ok: result.ready,
      mode: state.mode,
      phase: state.phase,
      next: index >= 0 && index < phases.length - 1 ? phases[index + 1] : null,
      required: result.files,
      missing: result.missing,
      activeSkills: meta.activeSkills,
      checks: meta.checks,
      humanSummary: meta.humanSummary,
    }, null, 2));
    process.exit(0);
  }

  if (command === 'advance') {
    const state = loadState(root, stateFile, { migrate: true });
    const phases = phasesFor(state.mode);
    const index = phases.indexOf(state.phase);
    if (index < 0) {
      console.error(`Unknown phase: ${state.phase}`);
      process.exit(2);
    }
    if (state.phase === 'done') {
      console.error('Already at done');
      process.exit(1);
    }
    const result = inspect(root, dir, state);
    if (!result.ready) {
      const curMeta = phaseMeta(state.phase, state.mode);
      console.log(JSON.stringify({ ok: false, phase: state.phase, missing: result.missing, activeSkills: curMeta.activeSkills, humanSummary: curMeta.humanSummary }, null, 2));
      process.exit(1);
    }
    if (state.phase === 'map' && detectCrossModule(dir, state.mode)) {
      state.requiresPlanGate = true;
    }
    state.phase = phases[index + 1];
    state.history.push({ phase: state.phase, at: new Date().toISOString() });
    writeStateSafe(root, stateFile, state);
    const nextMeta = phaseMeta(state.phase, state.mode);
    console.log(JSON.stringify({
      ok: true,
      phase: state.phase,
      next: required(state.phase, state.mode),
      activeSkills: nextMeta.activeSkills,
      checks: nextMeta.checks,
      humanSummary: nextMeta.humanSummary,
    }, null, 2));
    process.exit(0);
  }

  if (command === 'rewind') {
    const state = loadState(root, stateFile, { migrate: true });
    const phases = phasesFor(state.mode);
    const index = phases.indexOf(state.phase);
    const reason = option('--reason', '');
    if (!reason) {
      console.error('rewind requires --reason "<why>"');
      process.exit(2);
    }
    if (index <= 0) {
      console.error(`Cannot rewind from ${state.phase}`);
      process.exit(1);
    }
    state.phase = phases[index - 1];
    state.history.push({ phase: state.phase, at: new Date().toISOString(), rewind: reason });
    writeStateSafe(root, stateFile, state);
    console.log(JSON.stringify({ ok: true, phase: state.phase, reason }, null, 2));
    process.exit(0);
  }

  console.error('Usage: node mode.mjs setup [--root DIR] [--host antigravity|codex|zcode|workbuddy|hermes] [--apply] [--with-verify-app] [--with-precommit] [--with-review-policy] | route --task "<text>" [--root DIR] | init [--mode feature|fix|legacy|audit|light|investigate|prototype|resume|babysit] [--task "<text>"] [--cross-module] [--root DIR] | status [--root DIR] | advance [--root DIR] | rewind --reason "<why>" [--root DIR]');
  process.exit(2);
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(path.resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  main();
}
