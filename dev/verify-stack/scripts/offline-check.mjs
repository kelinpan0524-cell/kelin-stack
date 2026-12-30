#!/usr/bin/env node
import { existsSync, statSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { parseFrontmatter, validateRegistry } from './core.mjs';
import { syncOpenAiYaml } from '../../docs/sync-openai-yaml.mjs';

const args = process.argv.slice(2);
const rootIndex = args.indexOf('--root');
const root = rootIndex >= 0 && args[rootIndex + 1]
  ? path.resolve(args[rootIndex + 1])
  : path.resolve(import.meta.dirname, '..', '..', '..');
const problems = [];
const fail = (message) => problems.push(message);

const ROLE_FILES = ['worker.md', 'reviewer.md', 'verifier.md'];
const HARDCODED_MODEL_RE = /\b(?:claude-(?:opus|sonnet|haiku|3|4)[a-z0-9._-]*|gpt-(?:4|5|6)[a-z0-9._-]*|o[134]-(?:mini|preview|pro)\b|gemini-(?:1|2|3|4)[a-z0-9._-]*|deepseek-(?:r1|v3|chat|coder)[a-z0-9._-]*)\b/i;

const manifests = ['.antigravity-plugin/plugin.json', '.codebuddy-plugin/plugin.json', '.zcode-plugin/plugin.json', '.claude-plugin/plugin.json', '.cursor-plugin/plugin.json']
  .filter((rel) => existsSync(path.join(root, rel)));

if (!manifests.length) fail('no plugin manifest');
const identities = [];
let primaryName = '';
let primaryVersion = '';
for (const rel of manifests) {
  try {
    const data = JSON.parse(await readFile(path.join(root, rel), 'utf8'));
    identities.push(`${data.name}@${data.version}`);
    if (!primaryName && data.name) primaryName = data.name;
    if (!primaryVersion && data.version) primaryVersion = data.version;
    if (!data.name || !data.version) fail(`${rel}: missing name or version`);
    if (typeof data.logo === 'string' && !existsSync(path.join(root, data.logo.replace(/^\.\//, '')))) {
      fail(`${rel}: missing logo ${data.logo}`);
    }
  } catch (error) {
    fail(`${rel}: ${error.message}`);
  }
}
if (new Set(identities).size > 1) fail(`manifest versions disagree: ${identities.join(', ')}`);

const hermesManifest = '.hermes-plugin/plugin.yaml';
if (existsSync(path.join(root, hermesManifest))) {
  manifests.push(hermesManifest);
  try {
    const raw = await readFile(path.join(root, hermesManifest), 'utf8');
    const nameMatch = /^name:\s*["']?([A-Za-z0-9._-]+)["']?\s*$/m.exec(raw);
    const verMatch = /^version:\s*["']?([0-9]+\.[0-9]+\.[0-9]+)["']?\s*$/m.exec(raw);
    if (!nameMatch || !verMatch) {
      fail(`${hermesManifest}: missing name or version`);
    } else {
      identities.push(`${nameMatch[1]}@${verMatch[1]}`);
      if (new Set(identities).size > 1) fail(`manifest versions disagree: ${identities.join(', ')}`);
    }
    for (const pyFile of ['__init__.py', 'kelin_runtime.py', 'kelin_tools.py', 'kelin_hooks.py', 'kelin_slash.py']) {
      if (!existsSync(path.join(root, '.hermes-plugin', pyFile))) {
        fail(`.hermes-plugin/${pyFile}: required for Hermes native plugin`);
      }
    }
    for (const toolName of ['kelin_mode', 'kelin_verify', 'kelin_gate', 'kelin_skill']) {
      if (!new RegExp(`^\\s*-\\s*${toolName}\\s*$`, 'm').test(raw)) {
        fail(`${hermesManifest}: missing provides_tools entry ${toolName}`);
      }
    }
    for (const hookName of ['pre_tool_call', 'pre_verify']) {
      if (!new RegExp(`^\\s*-\\s*${hookName}\\s*$`, 'm').test(raw)) {
        fail(`${hermesManifest}: missing provides_hooks entry ${hookName}`);
      }
    }
  } catch (error) {
    fail(`${hermesManifest}: ${error.message}`);
  }
}

for (const hookRel of ['hooks/hooks.json', 'hooks.json', 'hooks/workbuddy-hooks.json']) {
  const hookFile = path.join(root, hookRel);
  if (!existsSync(hookFile)) continue;
  try {
    const parsed = JSON.parse(await readFile(hookFile, 'utf8'));
    const text = JSON.stringify(parsed);
    for (const match of text.matchAll(/(?:hooks|scripts)\/[A-Za-z0-9._\-/]+\.(?:sh|cmd|ps1|js|mjs)/g)) {
      if (!existsSync(path.join(root, match[0]))) fail(`${hookRel}: missing target ${match[0]}`);
    }
  } catch (error) {
    fail(`${hookRel}: ${error.message}`);
  }
}

if (manifests.includes('.antigravity-plugin/plugin.json')) {
  const agyHooksFile = path.join(root, 'hooks.json');
  if (!existsSync(agyHooksFile)) {
    fail('hooks.json: required for Antigravity native plugin');
  } else {
    try {
      const parsed = JSON.parse(await readFile(agyHooksFile, 'utf8'));
      let sessionHandlers = 0;
      let preToolHandlers = 0;
      for (const spec of Object.values(parsed || {})) {
        if (!spec || typeof spec !== 'object' || spec.enabled === false) continue;
        if (Array.isArray(spec.SessionStart)) {
          for (const h of spec.SessionStart) {
            if (typeof h?.command === 'string' && h.command.trim()) sessionHandlers += 1;
          }
        }
        if (Array.isArray(spec.PreToolUse)) {
          for (const g of spec.PreToolUse) {
            if (typeof g?.matcher !== 'string' || !Array.isArray(g?.hooks)) continue;
            for (const h of g.hooks) {
              if (typeof h?.command === 'string' && h.command.trim()) preToolHandlers += 1;
            }
          }
        }
      }
      if (!sessionHandlers) fail('hooks.json: missing active SessionStart handler');
      if (!preToolHandlers) fail('hooks.json: missing active PreToolUse handler');
    } catch {
    }
  }
  const rulesFile = path.join(root, 'rules', 'AGENTS.md');
  if (!existsSync(rulesFile)) {
    fail('rules/AGENTS.md: required for Antigravity native plugin');
  } else {
    const body = (await readFile(rulesFile, 'utf8')).trim();
    if (!body) fail('rules/AGENTS.md: empty');
    if (body.startsWith('---')) fail('rules/AGENTS.md: must not contain frontmatter');
  }
}

if (manifests.includes('.codebuddy-plugin/plugin.json')) {
  const wbMarketFile = path.join(root, '.codebuddy-plugin', 'marketplace.json');
  if (!existsSync(wbMarketFile)) {
    fail('.codebuddy-plugin/marketplace.json: required for WorkBuddy marketplace');
  } else {
    try {
      const m = JSON.parse(await readFile(wbMarketFile, 'utf8'));
      const target = primaryName || 'kelin-stack';
      const entry = Array.isArray(m?.plugins) ? m.plugins.find((p) => p?.name === target) : null;
      if (!m?.name || !entry) {
        fail(`.codebuddy-plugin/marketplace.json: missing ${target} plugin entry`);
      } else {
        if (!m?.metadata?.version) {
          fail('.codebuddy-plugin/marketplace.json: missing metadata.version');
        } else if (primaryVersion && m.metadata.version !== primaryVersion) {
          fail(`.codebuddy-plugin/marketplace.json: metadata.version ${m.metadata.version} disagrees with ${primaryVersion}`);
        }
        if (!entry.version) {
          fail(`.codebuddy-plugin/marketplace.json: missing plugins[${target}].version`);
        } else if (primaryVersion && entry.version !== primaryVersion) {
          fail(`.codebuddy-plugin/marketplace.json: plugin version ${entry.version} disagrees with ${primaryVersion}`);
        }
      }
    } catch (error) {
      fail(`.codebuddy-plugin/marketplace.json: ${error.message}`);
    }
  }
  const wbHooksFile = path.join(root, 'hooks', 'workbuddy-hooks.json');
  if (!existsSync(wbHooksFile)) {
    fail('hooks/workbuddy-hooks.json: required for WorkBuddy native plugin');
  } else {
    try {
      const parsed = JSON.parse(await readFile(wbHooksFile, 'utf8'));
      const hs = parsed?.hooks || {};
      const ssOk = Array.isArray(hs.SessionStart) && hs.SessionStart.some((g) => Array.isArray(g?.hooks) && g.hooks.some((h) => h?.type === 'command' && typeof h?.command === 'string' && h.command.includes('${CODEBUDDY_PLUGIN_ROOT}')));
      const ptuOk = Array.isArray(hs.PreToolUse) && hs.PreToolUse.some((g) => typeof g?.matcher === 'string' && Array.isArray(g?.hooks) && g.hooks.some((h) => h?.type === 'command' && typeof h?.command === 'string' && h.command.includes('${CODEBUDDY_PLUGIN_ROOT}')));
      if (!ssOk) fail('hooks/workbuddy-hooks.json: missing active command SessionStart handler');
      if (!ptuOk) fail('hooks/workbuddy-hooks.json: missing active command PreToolUse handler');
    } catch (error) {
      fail(`hooks/workbuddy-hooks.json: ${error.message}`);
    }
  }
  const runNodeFile = path.join(root, 'hooks', 'run-node.sh');
  if (!existsSync(runNodeFile)) {
    fail('hooks/run-node.sh: required for WorkBuddy hook node resolution');
  } else if ((statSync(runNodeFile).mode & 0o111) === 0) {
    fail('hooks/run-node.sh: must be executable');
  }
}

const skillsDir = path.join(root, 'skills');
const rawEntries = (await readdir(skillsDir)).sort();
const skills = [];
for (const name of rawEntries) {
  const file = path.join(skillsDir, name, 'SKILL.md');
  if (!existsSync(file)) continue;
  skills.push(name);
  if (!/^kelin-[a-z0-9-]+$/.test(name)) fail(`skill directory must start with kelin- slug: ${name}`);
  const parsed = parseFrontmatter(await readFile(file, 'utf8'));
  if (parsed.data.name !== name) fail(`${name}: frontmatter name is ${parsed.data.name || 'missing'}`);
  if (!parsed.data.description) fail(`${name}: missing description`);
  if (!parsed.body.trim()) fail(`${name}: empty body`);
  const schemasDir = path.join(skillsDir, name, 'schemas');
  if (existsSync(schemasDir)) {
    for (const schemaFile of (await readdir(schemasDir)).filter((f) => f.endsWith('.json')).sort()) {
      try {
        const schemaObj = JSON.parse(await readFile(path.join(schemasDir, schemaFile), 'utf8'));
        if (!schemaObj || typeof schemaObj !== 'object' || Array.isArray(schemaObj)) {
          fail(`${name}/schemas/${schemaFile}: must be a JSON object`);
        }
      } catch (error) {
        fail(`${name}/schemas/${schemaFile}: ${error.message}`);
      }
    }
  }
}

const agentsDir = path.join(root, 'agents');
if (existsSync(agentsDir)) {
  fail('agents/: root agents directory must not exist (roles live in skills/kelin-mode/roles/)');
}

const rolesDir = path.join(skillsDir, 'kelin-mode', 'roles');
for (const roleFile of ROLE_FILES) {
  const full = path.join(rolesDir, roleFile);
  if (!existsSync(full)) {
    fail(`skills/kelin-mode/roles/${roleFile}: missing role card`);
    continue;
  }
  const rawRole = await readFile(full, 'utf8');
  const parsed = parseFrontmatter(rawRole);
  if (!parsed.data.name) fail(`skills/kelin-mode/roles/${roleFile}: missing name`);
  if (!parsed.data.description) fail(`skills/kelin-mode/roles/${roleFile}: missing description`);
  if (!parsed.body.trim()) fail(`skills/kelin-mode/roles/${roleFile}: empty body`);
  if (parsed.data.model && parsed.data.model !== 'inherit') {
    fail(`skills/kelin-mode/roles/${roleFile}: hardcoded frontmatter model ${parsed.data.model}`);
  }
  const modelMatch = HARDCODED_MODEL_RE.exec(rawRole);
  if (modelMatch) {
    fail(`skills/kelin-mode/roles/${roleFile}: hardcoded model slug ${modelMatch[0]}`);
  }
  for (const found of parsed.body.matchAll(/\]\(([^)]+)\)/g)) {
    const target = found[1].split('#')[0].trim();
    if (!target || /^(https?:|mailto:)/.test(target)) continue;
    if (!existsSync(path.resolve(rolesDir, target))) {
      fail(`skills/kelin-mode/roles/${roleFile}: broken link ${target}`);
    }
  }
}

const visibility = syncOpenAiYaml(root, { check: true });
for (const entry of visibility.problems) fail(`visibility: ${entry}`);

const featuresDir = path.join(root, 'dev', 'verify-stack', 'features');
try {
  validateRegistry(JSON.parse(await readFile(path.join(featuresDir, 'registry.json'), 'utf8')));
} catch (error) {
  fail(`registry: ${error.message}`);
}

try {
  const recipes = JSON.parse(await readFile(path.join(featuresDir, 'recipes.json'), 'utf8'));
  for (const [feature, cases] of Object.entries(recipes)) {
    if (!cases.length) fail(`recipe has no cases: ${feature}`);
    const target = feature.replace(/^zcode:skill-invocation:/, '');
    if (!skills.includes(target)) fail(`recipe targets a missing skill: ${feature}`);
    for (const item of cases) {
      if (!item.prompt || !item.assertions?.length) fail(`recipe case incomplete: ${feature}/${item.id}`);
      if (!item.assertions.some((entry) => entry.type === 'skill_called')) fail(`recipe does not assert skill_called: ${feature}/${item.id}`);
    }
  }
} catch (error) {
  fail(`recipes: ${error.message}`);
}

const result = {
  ok: problems.length === 0,
  root,
  manifests,
  skills: skills.length,
  problems,
};
console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
