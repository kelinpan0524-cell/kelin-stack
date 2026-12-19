#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { checkWorkflow } from '../skills/kelin-plan/scripts/workflow.mjs';
import { homedir } from 'node:os';
import path from 'node:path';
import { decide, discoverRedirectFreezeHints, resolveRedirectTargets } from '../skills/kelin-safety/scripts/check-command.mjs';
import { decidePath, freezeFile, resolvePath } from '../skills/kelin-safety/scripts/freeze-lib.mjs';

const hostIndex = process.argv.indexOf('--host');
const hostArg = hostIndex >= 0 ? process.argv[hostIndex + 1] || '' : '';
const explicitAgy = hostArg === 'antigravity';
const explicitWb = hostArg === 'workbuddy';
const explicitHermes = hostArg === 'hermes';
const VALID_SAFETY = new Set(['off', 'relaxed', 'strict']);
const VALID_WORKFLOW_GATE = new Set(['on', 'off']);

const safetyMode = () => {
  const env = (process.env.KELIN_SAFETY || '').trim().toLowerCase();
  if (env) {
    if (VALID_SAFETY.has(env)) return env;
    process.stderr.write(`kelin-safety: invalid KELIN_SAFETY=${JSON.stringify(env)}, defaulting to strict\n`);
    return 'strict';
  }
  try {
    const val = readFileSync(path.join(homedir(), '.kelin', 'safety.mode'), 'utf8').trim().toLowerCase();
    if (!val) return 'off';
    if (VALID_SAFETY.has(val)) return val;
    process.stderr.write(`kelin-safety: invalid ~/.kelin/safety.mode=${JSON.stringify(val)}, defaulting to strict\n`);
    return 'strict';
  } catch {
    return 'off';
  }
};

const workflowGateMode = () => {
  const env = (process.env.KELIN_WORKFLOW_GATE || '').trim().toLowerCase();
  if (!env) return 'on';
  if (VALID_WORKFLOW_GATE.has(env)) return env;
  process.stderr.write(`kelin-workflow-gate: invalid KELIN_WORKFLOW_GATE=${JSON.stringify(env)}, defaulting to on\n`);
  return 'on';
};

// In Antigravity PreToolUse, "ask" defers to normal host permission/whitelist rules without auto-approving.
const agyDefer = () => process.stdout.write(JSON.stringify({ decision: 'ask' }));
const agyEnvHint =
  !hostArg &&
  Boolean(process.env.PLUGIN_ROOT) &&
  !process.env.ZCODE_PLUGIN_ROOT &&
  !process.env.CODEBUDDY_PLUGIN_ROOT &&
  !process.env.WORKBUDDY_PLUGIN_ROOT &&
  !process.env.CLAUDE_PLUGIN_ROOT;

const MODE = safetyMode();
const WORKFLOW_GATE = workflowGateMode();

let raw = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) raw += chunk;

const invalidExit = () => {
  if (explicitHermes) {
    const failClosed = MODE !== 'off' || WORKFLOW_GATE !== 'off';
    process.stdout.write(JSON.stringify({ decision: failClosed ? 'deny' : 'allow', reason: failClosed ? 'invalid hook payload' : '' }));
    process.exit(0);
  }
  if (explicitAgy || (!hostArg && agyEnvHint)) agyDefer();
  process.exit(0);
};

let input;
try {
  input = raw.trim() ? JSON.parse(raw) : {};
} catch {
  invalidExit();
}
if (!input || typeof input !== 'object' || Array.isArray(input)) invalidExit();

const isAgy =
  explicitAgy ||
  (!hostArg && (Boolean(input.toolCall) || Array.isArray(input.workspacePaths) || agyEnvHint));

const toolCall = input.toolCall && typeof input.toolCall === 'object' && !Array.isArray(input.toolCall) ? input.toolCall : null;
const rawArgs = toolCall?.args ?? input.tool_input ?? input.toolInput;
const toolArgs = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
const tool = typeof toolCall?.name === 'string'
  ? toolCall.name
  : typeof input.tool_name === 'string'
    ? input.tool_name
    : typeof input.toolName === 'string'
      ? input.toolName
      : '';

const workspaceList = Array.isArray(input.workspacePaths)
  ? input.workspacePaths.filter((entry) => typeof entry === 'string' && entry.trim())
  : [];
const eventCwd = typeof input.cwd === 'string' ? input.cwd : '';

const containsPath = (parent, child) => {
  if (!parent || !child) return false;
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

const nonAgyBaseDir = () =>
  explicitHermes
    ? eventCwd || process.cwd()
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

const pickFreezeRoot = (execDir) => {
  if (!isAgy) return nonAgyBaseDir();
  const enclosing = workspaceList.filter((ws) => containsPath(ws, execDir || eventCwd));
  const candidates = [...enclosing, ...workspaceList, eventCwd, execDir].filter(Boolean);
  const unique = [...new Set(candidates)];
  const withFreeze = unique.find((dir) => existsSync(freezeFile(dir)));
  return withFreeze || enclosing[0] || workspaceList[0] || eventCwd || execDir || '';
};

const resolveExecDir = () => {
  const base = isAgy ? eventCwd || workspaceList[0] || '' : nonAgyBaseDir();
  const explicitCwd = typeof toolArgs.Cwd === 'string'
    ? toolArgs.Cwd
    : typeof toolArgs.cwd === 'string'
      ? toolArgs.cwd
      : typeof toolArgs.workdir === 'string'
        ? toolArgs.workdir
        : '';
  if (!explicitCwd) return base;
  if (explicitCwd === '~' || explicitCwd.startsWith('~/')) return path.join(homedir(), explicitCwd.slice(1));
  return path.isAbsolute(explicitCwd) ? explicitCwd : path.resolve(base || process.cwd(), explicitCwd);
};

const resolveTarget = (baseDir, target) => {
  if (!target) return '';
  if (target === '~' || target.startsWith('~/')) return path.join(homedir(), target.slice(1));
  return path.isAbsolute(target) ? target : path.resolve(baseDir, target);
};

const extractPatchTargets = (patchText) => {
  const targets = [];
  if (typeof patchText !== 'string' || !patchText) return targets;
  for (const line of patchText.split(/\r?\n/)) {
    const moveMatch = /^\*\*\*\s*Move\s+File:\s*(.+?)\s*->\s*(.+)$/.exec(line);
    if (moveMatch) {
      if (moveMatch[1].trim()) targets.push({ target: moveMatch[1].trim(), checkEntry: true });
      if (moveMatch[2].trim()) targets.push({ target: moveMatch[2].trim(), checkEntry: true });
      continue;
    }
    const delMatch = /^\*\*\*\s*Delete\s+File:\s*(.+)$/.exec(line);
    if (delMatch && delMatch[1].trim()) {
      targets.push({ target: delMatch[1].trim(), checkEntry: true });
      continue;
    }
    const match = /^\*\*\*\s*(?:Update\s+File|Add\s+File|Move\s+to):\s*(.+)$/.exec(line);
    if (match && match[1].trim()) targets.push({ target: match[1].trim(), checkEntry: false });
  }
  return targets;
};

const findFreezeRootsForTarget = (targetPath, baseDir) => {
  if (!targetPath) return [];
  const roots = new Set();
  const walk = (start) => {
    if (!start) return;
    let cur = path.resolve(start);
    while (true) {
      if (existsSync(freezeFile(cur))) roots.add(cur);
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  };
  walk(targetPath);
  const leafReal = resolvePath(baseDir || process.cwd(), targetPath, { preserveLeaf: true });
  if (leafReal) walk(leafReal);
  const fullReal = resolvePath(baseDir || process.cwd(), targetPath);
  if (fullReal) walk(fullReal);
  return [...roots];
};

const SHELL_TOOLS = new Set(['Bash', 'run_command', 'terminal']);
const WRITE_TOOLS = new Set([
  'Write',
  'Edit',
  'ApplyPatch',
  'MultiEdit',
  'NotebookEdit',
  'create_file',
  'replace_string_in_file',
  'multi_replace_string_in_file',
  'write_file',
  'edit_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  'patch',
]);

let result = { decision: 'allow', reason: '' };
if (MODE !== 'off' && SHELL_TOOLS.has(tool)) {
  const command = typeof toolArgs.CommandLine === 'string'
    ? toolArgs.CommandLine
    : typeof toolArgs.command === 'string'
      ? toolArgs.command
      : '';
  result = decide(command);
  const execDir = resolveExecDir();
  const freezeRoot = pickFreezeRoot(execDir);
  if (result.decision !== 'deny') {
    const base = execDir || freezeRoot || process.cwd();
    const hints = discoverRedirectFreezeHints(command, base, homedir());
    const hintRoots = new Set();
    for (const d of hints.enteredDirs) {
      for (const r of findFreezeRootsForTarget(d, base)) hintRoots.add(r);
    }
    for (const c of hints.candidateTargets) {
      for (const r of findFreezeRootsForTarget(c, base)) hintRoots.add(r);
    }
    const checkTarget = (target, extraRoots = []) => {
      const checkRoots = new Set(extraRoots);
      if (freezeRoot) checkRoots.add(freezeRoot);
      for (const r of findFreezeRootsForTarget(target, base)) checkRoots.add(r);
      for (const rootCandidate of checkRoots) {
        const guard = decidePath(rootCandidate, target);
        if (guard.decision === 'deny') {
          result = guard;
          return;
        }
        if (guard.decision === 'ask' && result.decision === 'allow') result = guard;
      }
    };
    for (const target of resolveRedirectTargets(command, base, homedir())) {
      checkTarget(target, hintRoots);
      if (result.decision === 'deny') break;
    }
    if (result.decision !== 'deny') {
      for (const cand of hints.candidateTargets) {
        checkTarget(cand);
        if (result.decision === 'deny') break;
      }
    }
  }
} else if (WRITE_TOOLS.has(tool)) {
  const base = isAgy ? eventCwd || workspaceList[0] || '' : nonAgyBaseDir();
  const freezeRoot = pickFreezeRoot(base);
  const filePath = [toolArgs.Path, toolArgs.path, toolArgs.TargetFile, toolArgs.file_path, toolArgs.filePath, toolArgs.notebook_path].find((v) => typeof v === 'string' && v.trim()) || '';
  const targets = [
    ...(filePath ? [{ target: filePath, checkEntry: false }] : []),
    ...extractPatchTargets(toolArgs.patch),
  ];
  if (!targets.length) {
    const check = checkWorkflow(base || freezeRoot || process.cwd(), { workflowGate: WORKFLOW_GATE });
    if (check.error) result = { decision: 'deny', reason: check.error };
    else if (MODE !== 'off' && freezeRoot) result = decidePath(freezeRoot, '');
  } else {
    for (const entry of targets) {
      const resolvedTarget = resolveTarget(base || freezeRoot, entry.target);
      const check = checkWorkflow(path.dirname(resolvedTarget), { target: resolvedTarget, workflowGate: WORKFLOW_GATE });
      if (check.error) {
        result = { decision: 'deny', reason: check.error };
        break;
      }
      if (MODE === 'off') continue;
      const checkRoots = new Set();
      if (freezeRoot) checkRoots.add(freezeRoot);
      for (const r of findFreezeRootsForTarget(resolvedTarget, base || freezeRoot)) checkRoots.add(r);
      for (const rootCandidate of checkRoots) {
        const checks = entry.checkEntry
          ? [decidePath(rootCandidate, resolvedTarget, { preserveLeaf: true }), decidePath(rootCandidate, resolvedTarget)]
          : [decidePath(rootCandidate, resolvedTarget)];
        for (const guard of checks) {
          if (guard.decision === 'deny') {
            result = guard;
            break;
          }
          if (guard.decision === 'ask' && result.decision === 'allow') result = guard;
        }
        if (result.decision === 'deny') break;
      }
      if (result.decision === 'deny') break;
    }
  }
}

if (result.decision === 'ask' && MODE === 'relaxed') result = { decision: 'allow', reason: '' };

if (explicitHermes) {
  process.stdout.write(JSON.stringify({ decision: result.decision, reason: result.reason || '' }));
  process.exit(0);
}

if (isAgy) {
  if (result.decision === 'deny') {
    process.stdout.write(JSON.stringify({ decision: 'deny', reason: result.reason }));
  } else if (result.decision === 'ask') {
    process.stdout.write(JSON.stringify({ decision: 'force_ask', reason: result.reason }));
  } else {
    agyDefer();
  }
  process.exit(0);
}

if (result.decision === 'allow') process.exit(0);

process.stdout.write(JSON.stringify({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: result.decision,
    permissionDecisionReason: result.reason,
  },
}));
