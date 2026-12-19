#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { PHASES_BY_MODE, PHASE_TABLE, phaseMeta, resolvePhase } from '../skills/kelin-mode/scripts/mode.mjs';

const hostIndex = process.argv.indexOf('--host');
const hostArg = hostIndex >= 0 ? process.argv[hostIndex + 1] || '' : '';
const explicitAgy = hostArg === 'antigravity';
const explicitWb = hostArg === 'workbuddy';
const hasNonAgyPluginEnv = Boolean(
  process.env.ZCODE_PLUGIN_ROOT ||
    process.env.CODEBUDDY_PLUGIN_ROOT ||
    process.env.WORKBUDDY_PLUGIN_ROOT ||
    process.env.CLAUDE_PLUGIN_ROOT,
);

const VALID_MODES = new Set(Object.keys(PHASES_BY_MODE));
const VALID_PHASES = new Set(Object.keys(PHASE_TABLE));
const VALID_SKILL = /^verify-[a-z0-9][a-z0-9-]{0,62}$/;
const VALID_SAFETY = new Set(['off', 'relaxed', 'strict']);
const VALID_WORKFLOW_GATE = new Set(['on', 'off']);

let raw = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) raw += chunk;

const invalidExit = () => {
  if (explicitAgy || (!hostArg && Boolean(process.env.PLUGIN_ROOT) && !hasNonAgyPluginEnv)) {
    process.stdout.write('{}');
  }
  process.exit(0);
};

let input = {};
try {
  input = raw.trim() ? JSON.parse(raw) : {};
} catch {
  invalidExit();
}
if (!input || typeof input !== 'object' || Array.isArray(input)) invalidExit();

const isAgy =
  explicitAgy ||
  (!hostArg &&
    (Array.isArray(input.workspacePaths) || (Boolean(process.env.PLUGIN_ROOT) && !hasNonAgyPluginEnv)));

const pluginRoot = explicitWb
  ? process.env.CODEBUDDY_PLUGIN_ROOT ||
    process.env.WORKBUDDY_PLUGIN_ROOT ||
    path.resolve(import.meta.dirname, '..')
  : process.env.PLUGIN_ROOT ||
    process.env.ZCODE_PLUGIN_ROOT ||
    process.env.CODEBUDDY_PLUGIN_ROOT ||
    process.env.WORKBUDDY_PLUGIN_ROOT ||
    process.env.CLAUDE_PLUGIN_ROOT ||
    path.resolve(import.meta.dirname, '..');

const firstWorkspace = Array.isArray(input.workspacePaths) && typeof input.workspacePaths[0] === 'string' ? input.workspacePaths[0] : '';
const eventCwd = typeof input.cwd === 'string' ? input.cwd : '';
const projectDir = isAgy
  ? eventCwd || firstWorkspace || ''
  : explicitWb
    ? process.env.CODEBUDDY_PROJECT_DIR ||
      process.env.CODEBUDDY_WORKSPACE_ROOT ||
      process.env.WORKBUDDY_PROJECT_DIR ||
      eventCwd ||
      process.cwd()
    : process.env.ZCODE_PROJECT_DIR ||
      process.env.CODEBUDDY_PROJECT_DIR ||
      process.env.CODEBUDDY_WORKSPACE_ROOT ||
      process.env.WORKBUDDY_PROJECT_DIR ||
      process.env.CLAUDE_PROJECT_DIR ||
      eventCwd ||
      process.cwd();

const readVersion = () => {
  for (const rel of [
    '.antigravity-plugin/plugin.json',
    '.codebuddy-plugin/plugin.json',
    '.zcode-plugin/plugin.json',
    '.claude-plugin/plugin.json',
    'plugin.json',
  ]) {
    const file = path.join(pluginRoot, rel);
    if (!existsSync(file)) continue;
    try {
      return JSON.parse(readFileSync(file, 'utf8')).version || 'unknown';
    } catch {
      return 'unknown';
    }
  }
  return 'unknown';
};

const readSafetyMode = () => {
  const env = (process.env.KELIN_SAFETY || '').trim().toLowerCase();
  if (env) return VALID_SAFETY.has(env) ? env : 'strict';
  try {
    const val = readFileSync(path.join(homedir(), '.kelin', 'safety.mode'), 'utf8').trim().toLowerCase();
    if (!val) return 'off';
    return VALID_SAFETY.has(val) ? val : 'strict';
  } catch {
    return 'off';
  }
};

const readWorkflowGate = () => {
  const env = (process.env.KELIN_WORKFLOW_GATE || '').trim().toLowerCase();
  if (!env) return 'on';
  return VALID_WORKFLOW_GATE.has(env) ? env : 'on';
};

const readState = () => {
  if (!projectDir) return null;
  const file = path.join(projectDir, '.kelin', 'state.json');
  if (!existsSync(file)) return null;
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    if (typeof data.mode !== 'string' || typeof data.phase !== 'string') return null;
    if (!VALID_MODES.has(data.mode)) return null;
    const phase = resolvePhase(data.mode, data.phase);
    return VALID_PHASES.has(phase) ? { mode: data.mode, phase } : null;
  } catch {
    return null;
  }
};

const findVerifySkills = () => {
  if (!projectDir) return [];
  const found = [];
  for (const rel of ['.zcode/skills', '.agents/skills', '.workbuddy/skills', '.codebuddy/skills']) {
    const dir = path.join(projectDir, rel);
    if (!existsSync(dir)) continue;
    let entries = [];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!VALID_SKILL.test(name)) continue;
      if (existsSync(path.join(dir, name, 'SKILL.md'))) found.push(name);
    }
  }
  return [...new Set(found)].sort().slice(0, 10);
};

const isAgentsOnboarded = () => {
  if (!projectDir) return false;
  const agentsPath = path.join(projectDir, 'AGENTS.md');
  try {
    if (!existsSync(agentsPath) || !statSync(agentsPath).isFile()) return false;
    return readFileSync(agentsPath, 'utf8').includes('<!-- kelin:workflow:start -->');
  } catch {
    return false;
  }
};

const version = readVersion();
const mode = readSafetyMode();
const workflowGate = readWorkflowGate();
const state = readState();
const verifySkills = findVerifySkills();
const frozen = Boolean(projectDir) && existsSync(path.join(projectDir, '.kelin', 'freeze.json'));
const agentsOnboarded = isAgentsOnboarded();

const stateLine = (() => {
  if (!state) {
    return projectDir
      ? '当前流程：未初始化（用 kelin-mode 路由或 kelin mode setup 接入）。'
      : '当前流程：未打开工作区（打开项目后用 kelin-mode init）。';
  }
  const active = phaseMeta(state.phase, state.mode).activeSkills;
  return active.length
    ? `当前流程：mode=${state.mode} phase=${state.phase}（配套：${active.join('、')}）。`
    : `当前流程：mode=${state.mode} phase=${state.phase}。`;
})();

const verifyLine = verifySkills.length
  ? `本地验证：${verifySkills.join('、')}。`
  : '本地验证：未发现 verify-*（需要时用 kelin-verify-app 生成）。';

const onboardTag = projectDir
  ? (agentsOnboarded ? ' | AGENTS=已就绪' : ' | AGENTS=未接入(kelin mode setup)')
  : '';

const dynamicLines = [
  `[kelin-stack ${version}] 安全=${mode}(KELIN_SAFETY) | 门禁=${workflowGate}(KELIN_WORKFLOW_GATE) | 冻结=${frozen ? '开启' : '未开启'}${onboardTag}`,
  stateLine,
  verifyLine,
];

const staticEntryLines = [
  '入口：跨文件/多步/产品/权限/数据任务先用 kelin-mode；单文件低风险小修直接做 + kelin-verify 快速档（无需等用户点名）。',
  '流程：续做先查 mode status / delegate status；复杂计划须独立只读复审，仅 P2/P3 记录放行；交付前跑 kelin-verify + kelin-review。',
  '纪律：先证明再说完成；部署/发布须人确认；真实数据不入库；秘密不落盘；一任务一分支。',
];

const lines = isAgy ? dynamicLines : [...staticEntryLines, ...dynamicLines];

if (isAgy) {
  process.stdout.write(JSON.stringify({
    injectSteps: [
      {
        systemMessage: {
          systemMessage: lines.join('\n'),
        },
      },
    ],
  }));
} else {
  const eventName =
    typeof input.hook_event_name === 'string'
      ? input.hook_event_name
      : typeof input.hookEventName === 'string'
        ? input.hookEventName
        : 'SessionStart';
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: eventName,
      additionalContext: lines.join('\n'),
    },
  }));
}
