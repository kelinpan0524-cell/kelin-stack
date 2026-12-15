#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bodyNeedle, classify, completeEvidence, inventory, parseFrontmatter, readSkill, validateRegistry } from './core.mjs';
import { staticCheck } from './catalog.mjs';
import { runDoctor } from './doctor.mjs';
import { collectArtifacts, evaluateAssertions, parseTranscript, runSession } from './harness.mjs';
import { compareTrees, ensureFreshDir, hashTree, marker as makeMarker, nowIso, readJson, sanitizeText, sha256, writeJson } from './io.mjs';
import { renderGate, renderReport } from './report.mjs';
import { installedPluginRoot, pluginVisible, resolveZcode, run, zcode } from './zcode.mjs';

const SKILL_ROOT = path.join(import.meta.dirname, '..');
const REGISTRY = path.join(SKILL_ROOT, 'features', 'registry.json');
const RECIPES = path.join(SKILL_ROOT, 'features', 'recipes.json');
const SESSION_LIMIT = 12;

const isIgnoredRuntimePath = (filePath) => /^\.kelin\/(?!ci\/)/.test(filePath);

export function hasNonRuntimeChanges(porcelainZStdout) {
  const tokens = String(porcelainZStdout || '').split('\0');
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry) continue;
    const xy = entry.slice(0, 2);
    const filePath = entry.slice(3);
    if (!isIgnoredRuntimePath(filePath)) return true;
    if (xy.includes('R') || xy.includes('C')) {
      const origPath = tokens[i + 1] ?? '';
      i += 1;
      if (!isIgnoredRuntimePath(origPath)) return true;
    }
  }
  return false;
}

class Refused extends Error {}

const USAGE_PUBLISH_LINE = '  verify.mjs publish --run DIR --repo OWNER/REPO --pr N --confirm [--sha SHA] [--require-live]';

function usage() {
  return [
    'Usage:',
    '  verify.mjs doctor --output DIR [--plugin DIR] [--probe]',
    '  verify.mjs features [--plugin DIR]',
    '  verify.mjs classify [--plugin DIR] (--changed a,b | --changed-file FILE | --all) [--output DIR]',
    '  verify.mjs run --output DIR [--plugin DIR] (--all | --feature F... | --changed a,b) [--wide REASON] [--auto] [--live] [--no-live] [--timeout MS]',
    '  verify.mjs smoke --host antigravity|codex|workbuddy|hermes [--plugin DIR] [--output DIR]',
    '  verify.mjs self-test --output DIR [--plugin DIR] [--no-live]',
    USAGE_PUBLISH_LINE,
  ].join('\n');
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = { command, features: [], changed: [], plugin: '', output: '', wide: '', timeout: 0, probe: false, auto: false, live: false, noLive: false, confirm: false, requireLive: false, repo: '', pr: 0, sha: '', run: '', changedFile: '', all: false, host: '' };
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    const value = () => {
      const next = rest[index + 1];
      if (!next || next.startsWith('--')) throw new Error(`Missing value for ${arg}`);
      index += 1;
      return next;
    };
    switch (arg) {
      case '--plugin': options.plugin = value(); break;
      case '--output': options.output = value(); break;
      case '--host': options.host = value(); break;
      case '--changed': options.changed.push(...value().split(',').map((item) => item.trim()).filter(Boolean)); break;
      case '--changed-file': options.changedFile = value(); break;
      case '--feature': options.features.push(value()); break;
      case '--wide': options.wide = value(); break;
      case '--timeout': options.timeout = Number(value()); break;
      case '--probe': options.probe = true; break;
      case '--auto': options.auto = true; break;
      case '--no-live': options.noLive = true; break;
      case '--live': options.live = true; break;
      case '--confirm': options.confirm = true; break;
      case '--require-live': options.requireLive = true; break;
      case '--repo': options.repo = value(); break;
      case '--pr': options.pr = Number(value()); break;
      case '--sha': options.sha = value(); break;
      case '--run': options.run = value(); break;
      case '--all': options.all = true; break;
      case '--help': case '-h': options.help = true; break;
      default: if (arg !== 'doctor' && arg !== 'run' && arg !== 'features' && arg !== 'classify' && arg !== 'self-test' && arg !== 'publish' && arg !== 'smoke') throw new Error(`Unknown option: ${arg}`);
    }
  }
  return options;
}

async function loadRegistry() {
  return validateRegistry(await readJson(REGISTRY));
}

async function loadRecipes() {
  return JSON.parse(await readFile(RECIPES, 'utf8'));
}

async function discoverPlugin(zcodeRef) {
  if (process.env.VERIFY_STACK_PLUGIN) return path.resolve(process.env.VERIFY_STACK_PLUGIN);
  if (process.env.VERIFY_PSTACK_PLUGIN) return path.resolve(process.env.VERIFY_PSTACK_PLUGIN);
  const self = path.resolve(import.meta.dirname, '..', '..', '..');
  if (
    existsSync(path.join(self, '.antigravity-plugin/plugin.json')) ||
    existsSync(path.join(self, '.codebuddy-plugin/plugin.json')) ||
    existsSync(path.join(self, '.zcode-plugin/plugin.json')) ||
    existsSync(path.join(self, '.claude-plugin/plugin.json')) ||
    existsSync(path.join(self, '.cursor-plugin/plugin.json'))
  ) {
    return self;
  }
  const listed = await zcode(zcodeRef, ['plugins', 'list', '--json'], { timeoutMs: 120_000 });
  if (listed.code === 0) {
    try {
      const text = listed.stdout.slice(listed.stdout.indexOf('['));
      const plugins = JSON.parse(text);
      const pstack = plugins.filter((entry) => entry.name === 'pstack' && entry.rootPath);
      if (pstack.length) {
        const version = (entry) => String(entry.version || '').split('.').map(Number);
        pstack.sort((a, b) => {
          const left = version(a);
          const right = version(b);
          for (let index = 0; index < 3; index += 1) if ((left[index] || 0) !== (right[index] || 0)) return (right[index] || 0) - (left[index] || 0);
          return 0;
        });
        return pstack[0].rootPath;
      }
    } catch {
    }
  }
  const cache = path.join(process.env.HOME || '', '.zcode', 'cli', 'plugins', 'cache');
  if (existsSync(cache)) {
    const found = [];
    for (const marketplace of await readdir(cache)) {
      const base = path.join(cache, marketplace, 'pstack');
      if (!existsSync(base)) continue;
      for (const version of await readdir(base)) found.push(path.join(base, version));
    }
    if (found.length) return found.sort().at(-1);
  }
  throw new Error('Could not find an installed pstack plugin; pass --plugin <dir>');
}

async function readPluginMeta(pluginRoot) {
  for (const rel of ['.antigravity-plugin/plugin.json', '.codebuddy-plugin/plugin.json', '.claude-plugin/plugin.json', '.cursor-plugin/plugin.json', '.zcode-plugin/plugin.json']) {
    const file = path.join(pluginRoot, rel);
    if (!existsSync(file)) continue;
    try {
      const data = JSON.parse(await readFile(file, 'utf8'));
      return { name: data.name || 'unknown', version: data.version || '' };
    } catch {
    }
  }
  return { name: 'unknown', version: '' };
}

async function zcodeVersion(zcodeRef) {
  const result = await zcode(zcodeRef, ['doctor', '--json'], { timeoutMs: 60_000 });
  try {
    const payload = JSON.parse(result.stdout.slice(result.stdout.indexOf('{')));
    return payload?.cli?.version || '';
  } catch {
    return '';
  }
}

function safeId(value) {
  return value.replace(/[^A-Za-z0-9._-]+/g, '-');
}

function resolveCases({ selected, recipes, pluginMeta, pluginRoot, registry, auto, noLive, timeout }) {
  const cases = [];
  const missing = [];
  for (const entry of selected) {
    if (entry.kind === 'static') {
      cases.push({ feature: entry.feature, kind: 'static', id: safeId(entry.feature) });
      continue;
    }
    if (noLive) continue;
    const skill = entry.skill;
    const qualified = `${pluginMeta.name}:${skill}`;
    const configured = recipes[entry.feature];
    if (configured?.length) {
      for (const item of configured) {
        cases.push({
          feature: entry.feature,
          kind: 'live',
          id: safeId(`${entry.feature}-${item.id || 'case'}`),
          skill,
          qualified,
          prompt: item.prompt.replaceAll('{qualified}', qualified).replaceAll('{plugin}', pluginMeta.name),
          assertions: JSON.parse(JSON.stringify(item.assertions)),
          synthesized: false,
          timeout,
        });
      }
      continue;
    }
    if (auto) {
      cases.push({ feature: entry.feature, kind: 'live', id: safeId(`${entry.feature}-auto`), skill, qualified, auto: true, timeout });
      continue;
    }
    missing.push(entry.feature);
  }
  if (missing.length) throw new Error(`missing-recipe: ${missing.join(', ')} (pass --auto to synthesize a body-readback recipe)`);
  return cases;
}

function substitute(assertions, ctx) {
  return assertions.map((rule) => ({ ...rule, value: String(rule.value ?? '').replaceAll('{qualified}', ctx.qualified).replaceAll('{{marker}}', ctx.marker) }));
}

async function runVerification(options) {
  const started = nowIso();
  const zcodeRef = await resolveZcode();
  const registry = await loadRegistry();
  const recipes = await loadRecipes();
  const pluginRoot = path.resolve(options.plugin || (await discoverPlugin(zcodeRef)));
  const output = await ensureFreshDir(options.output);
  const pluginMeta = await readPluginMeta(pluginRoot);
  const version = await zcodeVersion(zcodeRef);
  const doctor = await runDoctor({ pluginRoot, output: path.join(output, 'doctor'), probe: options.probe, zcodeRef });
  if (doctor.result !== 'pass') {
    const fail = { tool: 'kelin-verify-stack', schema: 1, ok: false, failure: doctor.reason, doctor, plugin: { root: pluginRoot, ...pluginMeta }, started, finished: nowIso() };
    await writeJson(path.join(output, 'receipt.json'), fail);
    const message = `doctor failed: ${doctor.reason}`;
    throw new Error(message);
  }

  const available = await inventory(pluginRoot, registry);
  const availableSet = new Set(available.map((entry) => entry.feature));
  let selected;
  let selection;
  const skippedLive = [];
  if (options.features.length) {
    const unknown = options.features.filter((feature) => !availableSet.has(feature));
    if (unknown.length) throw new Error(`Unknown feature: ${unknown.join(', ')}`);
    if (options.changed.length) {
      const classification = classify({ paths: options.changed, registry });
      const outside = options.features.filter((feature) => !classification.features.includes(feature));
      if (outside.length) throw new Refused(`Outside this change's classified reach: ${outside.join(', ')}. Reachable: ${classification.features.join(', ') || 'none'}`);
      selection = classification;
    }
    selected = options.features.map((feature) => available.find((entry) => entry.feature === feature));
  } else if (options.changed.length) {
    selection = classify({ paths: options.changed, registry });
    const reachable = new Set(selection.features);
    selected = available.filter((entry) => reachable.has(entry.feature) && (entry.kind === 'static' || options.auto || (options.live && Boolean(recipes[entry.feature]))));
    const skipped = available.filter((entry) => reachable.has(entry.feature) && entry.kind === 'live' && !options.auto && !(options.live && recipes[entry.feature]));
    skippedLive.push(...skipped.map((entry) => entry.feature));
    if (skipped.length) console.log(`--changed skips ${skipped.length} live features (${skipped.filter((entry) => recipes[entry.feature]).length} with recipes; pass --live)`);
  } else if (options.all) {
    selection = { paths: [], skills: [], features: available.map((entry) => entry.feature).sort(), noRuntime: false };
    selected = available.filter((entry) => entry.kind === 'static' || options.auto || (options.live && Boolean(recipes[entry.feature])));
    const skipped = available.filter((entry) => entry.kind === 'live' && !options.auto && !(options.live && recipes[entry.feature]));
    skippedLive.push(...skipped.map((entry) => entry.feature));
    if (skipped.length) console.log(`--all skips ${skipped.length} live features (${skipped.filter((entry) => recipes[entry.feature]).length} with recipes; pass --live)`);
  } else {
    throw new Refused('Name features with --feature, or pass --all / --changed');
  }
  if (!selected.length) {
    throw new Refused(skippedLive.length ? `Only live features without a recipe were selected: ${skippedLive.join(', ')}; pass --auto` : 'No feature selected');
  }

  const cases = resolveCases({ selected, recipes, pluginMeta, pluginRoot, registry, auto: options.auto, noLive: options.noLive, timeout: options.timeout || 300_000 });
  if (!cases.length) throw new Refused('No runnable features after filters; drop --no-live or name a static feature');
  const planned = cases.filter((entry) => entry.kind === 'live').length;
  console.log(`Planned headless sessions: ${planned} (limit ${SESSION_LIMIT})`);
  if (planned > SESSION_LIMIT && !options.wide) {
    throw new Refused(`${planned} planned sessions exceed the limit of ${SESSION_LIMIT}; name fewer features or pass --wide "<reason>"`);
  }
  if (options.wide && !sanitizeText(options.wide)) throw new Error('Wide reason must be printable ASCII, at most 160 characters, without backticks or angle brackets');
  if (planned > 0) {
    const visibility = await pluginVisible(zcodeRef, pluginMeta.name, output);
    if (!visibility.visible) {
      throw new Refused(
        `Live checks need plugin ${pluginMeta.name} installed and visible to ZCode (${visibility.reason}). ` +
          `Run: zcode plugins marketplace add ${pluginRoot} && zcode plugins install ${pluginMeta.name}@<marketplace-name>; ` +
          'or rerun with --no-live for static checks only.',
      );
    }
  }

  const before = await hashTree(pluginRoot);
  const headProbe = await run('git', ['-C', pluginRoot, 'rev-parse', 'HEAD'], { timeoutMs: 20_000 });
  const gitHead = headProbe.code === 0 && /^[a-f0-9]{40}$/.test(headProbe.stdout.trim()) ? headProbe.stdout.trim() : null;
  const statusProbe = gitHead ? await run('git', ['-C', pluginRoot, 'status', '--porcelain=v1', '-z'], { timeoutMs: 20_000 }) : { code: 0, stdout: '' };
  const dirty = gitHead
    ? statusProbe.code !== 0 || hasNonRuntimeChanges(statusProbe.stdout)
    : false;
  let installedRoot = '';
  if (planned > 0) {
    installedRoot = (await installedPluginRoot(zcodeRef, pluginMeta.name)) || '';
    if (installedRoot) {
      const comparison = await compareTrees(pluginRoot, installedRoot);
      if (!comparison.match) {
        throw new Refused(
          `Installed copy differs from the verified tree (${installedRoot}): ${comparison.differences.slice(0, 5).join(', ')}. ` +
            `Run: zcode plugins update ${pluginMeta.name}; then rerun.`,
        );
      }
    }
  }
  const receipt = {
    tool: 'kelin-verify-stack',
    schema: 1,
    ok: false,
    started,
    zcodeVersion: version,
    verificationLevel: planned > 0 ? 'live' : 'static',
    skippedLive,
    plugin: { root: pluginRoot, installedRoot: installedRoot || null, gitHead, dirty, name: pluginMeta.name, version: pluginMeta.version, treeHash: before.hash, treeHashAfter: before.hash, files: before.files },
    selection: selection || null,
    features: [...new Set(cases.map((entry) => entry.feature))].sort(),
    expectedCases: cases.map((entry) => ({ feature: entry.feature, caseId: entry.id })),
    sessionsPlanned: planned,
    sessionsRun: 0,
    wide: options.wide || '',
    observations: [],
  };
  await mkdir(path.join(output, 'static'), { recursive: true });

  try {
    for (const item of cases) {
      if (item.kind === 'static') {
        const result = await staticCheck(item.feature, { pluginRoot, registry, zcodeRef, tempDir: path.join(output, 'static', safeId(item.feature)) });
        const file = path.join(output, 'static', `${safeId(item.feature)}.json`);
        await writeJson(file, { feature: item.feature, ok: result.ok, applicable: result.applicable !== false, assertions: result.assertions, details: result.details });
        receipt.observations.push({
          feature: item.feature,
          kind: 'static',
          case: item.id,
          staticOnly: Boolean(result.staticOnly),
          applicable: result.applicable !== false,
          ok: result.ok,
          assertions: result.assertions,
          artifacts: [{ path: path.relative(output, file), sha256: sha256(await readFile(file)), bytes: (await readFile(file)).length }],
        });
        continue;
      }
      const sessionDir = path.join(output, 'sessions', item.id);
      const fixtureDir = path.join(sessionDir, 'fixture');
      await mkdir(fixtureDir, { recursive: true });
      const marker = makeMarker();
      await writeFile(path.join(fixtureDir, '.verify-marker'), `${marker}\n`);
      let prompt = item.prompt;
      let assertions = item.assertions;
      if (item.auto) {
        const { text } = await readSkill(pluginRoot, registry, item.skill);
        const needle = bodyNeedle(text);
        if (!needle) throw new Error(`Cannot synthesize a recipe for ${item.feature}: no substantial body line`);
        prompt = `/skill ${item.qualified} Write the first sentence of the skill's body verbatim into ./answer.md, then reply DONE.`;
        assertions = [
          { id: 'skill-load', type: 'skill_called', value: item.qualified },
          { id: 'body-readback', type: 'file_contains', path: 'answer.md', value: needle },
          { id: 'clean-exit', type: 'response_equals', value: 'DONE' },
        ];
      }
      const outcome = await runSession({ zcodeRef, prompt, fixtureDir, sessionDir, timeoutMs: item.timeout });
      receipt.sessionsRun += 1;
      const evaluated = await evaluateAssertions(substitute(assertions, { qualified: item.qualified, marker }), {
        toolCalls: outcome.toolCalls,
        response: outcome.response,
        fixtureDir,
        marker,
        pluginRoot,
      });
      const exitAssertion = { id: 'session-exit', type: 'process', ok: outcome.exitCode === 0, detail: `exit ${outcome.exitCode}${outcome.timedOut ? ' (timeout)' : ''}` };
      const artifacts = await collectArtifacts(fixtureDir, sessionDir, output);
      const transcriptRel = outcome.rolloutFile ? path.relative(output, outcome.rolloutFile) : '';
      const transcriptHash = transcriptRel ? sha256(await readFile(path.join(output, transcriptRel))) : '';
      const ok = exitAssertion.ok && evaluated.every((entry) => entry.ok) && artifacts.length > 0 && Boolean(transcriptRel);
      receipt.observations.push({
        feature: item.feature,
        kind: 'live',
        case: item.id,
        skill: item.skill,
        ok,
        sessionId: outcome.sessionId,
        durationMs: outcome.durationMs,
        usage: outcome.usage,
        assertions: [exitAssertion, ...evaluated],
        artifacts,
        transcript: transcriptRel,
        transcriptHash,
      });
    }

    const after = await hashTree(pluginRoot);
    receipt.plugin.treeHashAfter = after.hash;
    if (after.hash !== before.hash) throw new Error(`Plugin tree changed during verification: ${before.hash} -> ${after.hash}`);
    completeEvidence({ features: receipt.features, expectedCases: receipt.expectedCases, observations: receipt.observations, failure: '' });
    receipt.ok = true;
  } catch (caught) {
    receipt.failure = caught.message;
    receipt.ok = false;
  }

  const usage = { sessions: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, totalTokens: 0 };
  for (const observation of receipt.observations) {
    if (!observation.usage) continue;
    usage.sessions += 1;
    usage.inputTokens += observation.usage.inputTokens || 0;
    usage.outputTokens += observation.usage.outputTokens || 0;
    usage.cacheReadTokens += observation.usage.cacheReadTokens || 0;
    usage.totalTokens += observation.usage.totalTokens || 0;
  }
  receipt.usage = usage;
  receipt.finished = nowIso();
  await writeJson(path.join(output, 'receipt.json'), receipt);
  await writeFile(path.join(output, 'report.md'), renderReport(receipt));
  await writeFile(path.join(output, 'gate.md'), renderGate(receipt));
  return { receipt, output };
}

export async function publish(options) {
  if (!options.confirm) throw new Refused('publish requires --confirm (it writes a public PR comment and commit status)');
  if (!/^[^/]+\/[^/]+$/.test(options.repo)) throw new Error('--repo must be OWNER/REPO');
  if (!Number.isInteger(options.pr) || options.pr < 1) throw new Error('--pr must be a positive integer');
  const runDir = path.resolve(options.run);
  const receipt = await readJson(path.join(runDir, 'receipt.json'));
  if (!receipt.ok) throw new Refused('Refusing to publish a failed run');
  if (receipt.plugin?.dirty) {
    throw new Refused('Refusing to publish a receipt verified on a dirty checkout; commit changes cleanly and rerun verify-stack');
  }
  if (!receipt.plugin?.treeHash || receipt.plugin.treeHash !== receipt.plugin.treeHashAfter) {
    throw new Refused('Refusing to publish: plugin tree hash is missing or inconsistent inside receipt');
  }
  try {
    completeEvidence({
      features: Array.isArray(receipt.features) ? receipt.features : [],
      expectedCases: receipt.expectedCases,
      observations: Array.isArray(receipt.observations) ? receipt.observations : [],
      failure: receipt.failure || '',
    });
  } catch (error) {
    throw new Refused(`Refusing to publish incomplete receipt: ${error.message}`);
  }
  if (options.requireLive) {
    if (receipt.verificationLevel !== 'live' || !(Number(receipt.sessionsRun) >= 1)) {
      throw new Refused(`Refusing to publish static-only receipt (--require-live requires verificationLevel=live, got ${receipt.verificationLevel || 'unknown'})`);
    }
    const liveObs = (receipt.observations || []).filter((obs) => obs.kind === 'live');
    if (!liveObs.length) {
      throw new Refused('Refusing to publish under --require-live: no live observations found');
    }
    for (const obs of liveObs) {
      if (obs.ok !== true || !obs.transcript) {
        throw new Refused(`Refusing to publish under --require-live: live case ${obs.feature || obs.case || 'unknown'} did not pass with a transcript`);
      }
      const skillName = obs.skill || (obs.feature?.startsWith('zcode:skill-invocation:') ? obs.feature.slice('zcode:skill-invocation:'.length) : '');
      const expectedSkill = skillName && receipt.plugin?.name ? `${receipt.plugin.name}:${skillName}` : '';
      const assertions = Array.isArray(obs.assertions) ? obs.assertions : [];
      const hasSkillAssertion = assertions.some(
        (a) => a.type === 'skill_called' && a.ok === true && (!expectedSkill || !a.value || a.value === expectedSkill),
      );
      if (!hasSkillAssertion) {
        throw new Refused(`Refusing to publish under --require-live: missing passing skill_called assertion for ${obs.feature || obs.case || 'live case'}`);
      }
    }
  }
  if (receipt.plugin.root && existsSync(receipt.plugin.root)) {
    const dirtyCheck = await run('git', ['-C', receipt.plugin.root, 'status', '--porcelain=v1', '-z'], { timeoutMs: 20_000 });
    if (dirtyCheck.code !== 0 || hasNonRuntimeChanges(dirtyCheck.stdout)) {
      throw new Refused('Refusing to publish: target checkout has uncommitted modifications');
    }
    const currentTree = await hashTree(receipt.plugin.root);
    if (currentTree.hash !== receipt.plugin.treeHash) {
      throw new Refused(`Plugin tree changed after verification: ${receipt.plugin.treeHash} -> ${currentTree.hash}`);
    }
  }
  for (const observation of receipt.observations) {
    for (const artifact of observation.artifacts || []) {
      const body = await readFile(path.join(runDir, artifact.path));
      if (sha256(body) !== artifact.sha256) throw new Refused(`Artifact changed after acceptance: ${artifact.path}`);
    }
    if (observation.transcript) {
      const txText = await readFile(path.join(runDir, observation.transcript), 'utf8');
      if (sha256(Buffer.from(txText, 'utf8')) !== observation.transcriptHash) throw new Refused(`Transcript changed after acceptance: ${observation.transcript}`);
      let parsedTx;
      try {
        parsedTx = parseTranscript(txText, observation.transcript);
      } catch {
        throw new Refused(`Malformed transcript line: ${observation.transcript}`);
      }
      if (options.requireLive && observation.kind === 'live') {
        const skillName = observation.skill || (observation.feature?.startsWith('zcode:skill-invocation:') ? observation.feature.slice('zcode:skill-invocation:'.length) : '');
        const expectedSkill = skillName && receipt.plugin?.name ? `${receipt.plugin.name}:${skillName}` : '';
        const matchedCall = parsedTx.rawToolCalls.some(
          (call) => String(call?.name || '').toLowerCase() === 'skill'
            && (!expectedSkill || call?.input?.skill === expectedSkill || call?.input?.name === expectedSkill),
        );
        if (!matchedCall) {
          throw new Refused(`Refusing to publish under --require-live: transcript lacks Skill tool call for ${expectedSkill || observation.feature}`);
        }
      }
    }
  }
  if (!/^[a-f0-9]{40}$/.test(receipt.plugin.gitHead || '')) {
    throw new Refused('Refusing to publish: receipt lacks a bound 40-character plugin.gitHead commit SHA');
  }
  let sha = options.sha;
  if (receipt.plugin.root && existsSync(receipt.plugin.root)) {
    const head = await run('git', ['-C', receipt.plugin.root, 'rev-parse', 'HEAD'], { timeoutMs: 20_000 });
    const actualHead = head.code === 0 ? head.stdout.trim() : '';
    if (actualHead && actualHead !== receipt.plugin.gitHead) {
      throw new Refused(`Receipt was verified at ${receipt.plugin.gitHead}, current HEAD is ${actualHead}`);
    }
    if (!sha) sha = actualHead;
  }
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('A 40-character --sha is required');
  if (sha !== receipt.plugin.gitHead) {
    throw new Refused(`Receipt was verified at ${receipt.plugin.gitHead}, refusing to publish on ${sha}`);
  }
  const body = renderGate(receipt);
  const comment = await run('gh', ['api', '-X', 'POST', `repos/${options.repo}/issues/${options.pr}/comments`, '-f', `body=${body}`], { timeoutMs: 60_000 });
  if (comment.code !== 0) throw new Error(`gh api comment failed: ${comment.stderr.trim()}`);
  const payload = JSON.parse(comment.stdout);
  const status = await run('gh', ['api', '-X', 'POST', `repos/${options.repo}/statuses/${sha}`, '-f', 'state=success', '-f', 'context=kelin-verify-stack', '-f', 'description=kelin-verify-stack passed', '-f', `target_url=${payload.html_url}`], { timeoutMs: 60_000 });
  if (status.code !== 0) throw new Error(`gh api status failed: ${status.stderr.trim()}`);
  await writeJson(path.join(runDir, 'publish.json'), { repo: options.repo, pr: options.pr, sha, comment: payload.html_url, published: nowIso() });
  return { comment: payload.html_url, sha };
}

async function selfTest(options) {
  const testDir = path.join(SKILL_ROOT, 'tests');
  const testFiles = (await readdir(testDir)).filter((entry) => entry.endsWith('.test.mjs')).map((entry) => path.join(testDir, entry));
  const tests = await run(process.execPath, ['--test', ...testFiles], { timeoutMs: 120_000 });
  if (tests.code !== 0) {
    throw new Error(`Unit tests failed:\n${tests.stdout}\n${tests.stderr}`);
  }
  const zcodeRef = await resolveZcode();
  const registry = await loadRegistry();
  const pluginRoot = path.resolve(options.plugin || (await discoverPlugin(zcodeRef)));
  const available = await inventory(pluginRoot, registry);
  const staticFeatures = available.filter((entry) => entry.kind === 'static').map((entry) => entry.feature);
  const live = options.noLive ? [] : ['zcode:skill-invocation:kelin-principles'];
  const result = await runVerification({ ...options, plugin: pluginRoot, features: [...staticFeatures, ...live], changed: [], all: false });
  result.receipt.unitTests = { ok: true, detail: `${(tests.stdout.match(/# pass \d+/) || ['pass'])[0]}` };
  return result;
}

export async function runSmoke(options) {
  const host = options.host;
  if (host !== 'antigravity' && host !== 'codex' && host !== 'workbuddy' && host !== 'hermes') {
    throw new Error('smoke requires --host antigravity|codex|workbuddy|hermes');
  }
  const pluginRoot = path.resolve(options.plugin || path.resolve(import.meta.dirname, '..', '..', '..'));
  const checks = [];
  const record = (id, ok, detail, extra = {}) => checks.push({ id, ok: Boolean(ok), detail, ...extra });
  const tmpRoot = await mkdtemp(path.join(tmpdir(), `kelin-smoke-${host}-`));
  try {
    const fakeHome = path.join(tmpRoot, 'home');
    const wsDir = path.join(tmpRoot, 'ws');
    await mkdir(fakeHome, { recursive: true });
    await mkdir(wsDir, { recursive: true });
    const baseEnv = { PATH: process.env.PATH || '', HOME: fakeHome };

    const manifestPaths = ['.antigravity-plugin/plugin.json', '.codebuddy-plugin/plugin.json', '.zcode-plugin/plugin.json', '.claude-plugin/plugin.json'];
    const manifests = {};
    for (const rel of manifestPaths) {
      const file = path.join(pluginRoot, rel);
      manifests[rel] = existsSync(file) ? JSON.parse(await readFile(file, 'utf8')) : null;
    }
    const versions = new Set(Object.values(manifests).filter(Boolean).map((m) => `${m.name}@${m.version}`));
    record('manifests-parity', Object.values(manifests).every(Boolean) && versions.size === 1, [...versions].join(', ') || 'missing manifests');

    const offline = spawnSync(process.execPath, [path.join(pluginRoot, 'skills', 'kelin-verify-stack', 'scripts', 'offline-check.mjs')], { encoding: 'utf8', env: baseEnv });
    record('offline-check', offline.status === 0, (offline.stdout || offline.stderr).trim().slice(0, 160));

    const modeScript = path.join(pluginRoot, 'skills', 'kelin-mode', 'scripts', 'mode.mjs');
    const modeInit = spawnSync(process.execPath, [modeScript, 'init', '--mode', 'light', '--root', wsDir], { encoding: 'utf8', env: baseEnv });
    const modeStatus = spawnSync(process.execPath, [modeScript, 'status', '--root', wsDir], { encoding: 'utf8', env: baseEnv });
    let modeOk = modeInit.status === 0 && modeStatus.status === 0;
    try {
      modeOk = modeOk && JSON.parse(modeStatus.stdout).phase === 'intake';
    } catch {
      modeOk = false;
    }
    record('mode-roundtrip', modeOk, modeOk ? 'init+status ok' : `${modeInit.stderr} ${modeStatus.stderr}`.trim().slice(0, 160));

    if (host === 'antigravity') {
      const agy = manifests['.antigravity-plugin/plugin.json'];
      const logoOk = Boolean(agy?.logo) && existsSync(path.join(pluginRoot, agy.logo.replace(/^\.\//, '')));
      const promptsOk = Array.isArray(agy?.suggestedPrompts) && agy.suggestedPrompts.length === 3;
      record('agy-manifest', agy?.name === 'kelin-stack' && logoOk && promptsOk, `prompts=${agy?.suggestedPrompts?.length ?? 0}`);

      const hooksJson = JSON.parse(await readFile(path.join(pluginRoot, 'hooks.json'), 'utf8'));
      const hooksOk = Boolean(hooksJson['kelin-session-start']?.SessionStart?.[0]?.command) && Boolean(hooksJson['kelin-safety']?.PreToolUse?.[0]?.hooks?.[0]?.command);
      const rulesBody = (await readFile(path.join(pluginRoot, 'rules', 'AGENTS.md'), 'utf8')).trim();
      record('agy-hooks-rules', hooksOk && Boolean(rulesBody) && !rulesBody.startsWith('---'), hooksOk ? 'hooks+rules valid' : 'invalid hooks.json');

      const ss = spawnSync(process.execPath, [path.join(pluginRoot, 'hooks', 'session-start.mjs'), '--host', 'antigravity'], {
        encoding: 'utf8',
        input: JSON.stringify({ hookEventName: 'SessionStart', cwd: wsDir, workspacePaths: [wsDir] }),
        env: { ...baseEnv, PLUGIN_ROOT: pluginRoot },
      });
      let ssOk = ss.status === 0;
      try {
        const msg = JSON.parse(ss.stdout)?.injectSteps?.[0]?.systemMessage?.systemMessage || '';
        ssOk = ssOk && msg.includes('mode=light phase=intake');
      } catch {
        ssOk = false;
      }
      record('agy-session-start', ssOk, ssOk ? 'injectSteps ok' : (ss.stderr || ss.stdout).trim().slice(0, 160));

      const ptuEnv = { ...baseEnv, PLUGIN_ROOT: pluginRoot, KELIN_SAFETY: 'strict' };
      const ptuDeny = spawnSync(process.execPath, [path.join(pluginRoot, 'hooks', 'pre-tool-use.mjs'), '--host', 'antigravity'], {
        encoding: 'utf8',
        input: JSON.stringify({ toolCall: { name: 'run_command', args: { CommandLine: 'rm -rf /' } }, workspacePaths: [wsDir], cwd: wsDir }),
        env: ptuEnv,
      });
      const ptuAsk = spawnSync(process.execPath, [path.join(pluginRoot, 'hooks', 'pre-tool-use.mjs'), '--host', 'antigravity'], {
        encoding: 'utf8',
        input: JSON.stringify({ toolCall: { name: 'run_command', args: { CommandLine: 'ls' } }, workspacePaths: [wsDir], cwd: wsDir }),
        env: ptuEnv,
      });
      let ptuOk = ptuDeny.status === 0 && ptuAsk.status === 0;
      try {
        ptuOk = ptuOk && JSON.parse(ptuDeny.stdout).decision === 'deny' && JSON.parse(ptuAsk.stdout).decision === 'ask';
      } catch {
        ptuOk = false;
      }
      record('agy-pre-tool-use', ptuOk, ptuOk ? 'deny+ask verified' : 'pre-tool-use mismatch');

      const dry = spawnSync('bash', [path.join(pluginRoot, 'install.sh'), '--host', 'antigravity', '--scope', 'user', '--dry-run'], { encoding: 'utf8', env: baseEnv });
      record('agy-installer-dry-run', dry.status === 0, dry.status === 0 ? 'dry-run ok' : (dry.stderr || dry.stdout).trim().slice(0, 160));

      const hasAgy = spawnSync('which', ['agy'], { encoding: 'utf8' }).status === 0;
      if (hasAgy) {
        const stagedInstall = spawnSync('bash', [path.join(pluginRoot, 'install.sh'), '--host', 'antigravity', '--scope', 'user'], { encoding: 'utf8', env: baseEnv });
        const installedAgyDir = path.join(fakeHome, '.gemini', 'config', 'plugins', agy?.name || 'kelin-stack');
        const val = stagedInstall.status === 0
          ? spawnSync('agy', ['plugin', 'validate', installedAgyDir, '--strict', '--json'], { encoding: 'utf8', env: baseEnv })
          : stagedInstall;
        let valOk = stagedInstall.status === 0 && val.status === 0;
        try {
          if (valOk) valOk = (JSON.parse(val.stdout).findings?.length ?? 0) === 0;
        } catch {
          valOk = false;
        }
        record('agy-cli-validate', valOk, valOk ? '0 findings' : (val.stderr || val.stdout).trim().slice(0, 160));
      } else {
        record('agy-cli-validate', true, 'skipped (agy not installed)', { skipped: true });
      }
    } else if (host === 'workbuddy') {
      const wb = manifests['.codebuddy-plugin/plugin.json'];
      const marketFile = path.join(pluginRoot, '.codebuddy-plugin', 'marketplace.json');
      const marketOk = existsSync(marketFile) && JSON.parse(await readFile(marketFile, 'utf8'))?.plugins?.some((p) => p?.name === 'kelin-stack');
      const wbHooksFile = path.join(pluginRoot, 'hooks', 'workbuddy-hooks.json');
      const wbHooks = existsSync(wbHooksFile) ? JSON.parse(await readFile(wbHooksFile, 'utf8')) : null;
      const hooksOk =
        Boolean(wbHooks?.hooks?.SessionStart?.[0]?.hooks?.[0]?.command?.includes('${CODEBUDDY_PLUGIN_ROOT}')) &&
        Boolean(wbHooks?.hooks?.PreToolUse?.[0]?.hooks?.[0]?.command?.includes('${CODEBUDDY_PLUGIN_ROOT}'));
      record('wb-manifest-hooks', wb?.name === 'kelin-stack' && marketOk && hooksOk, hooksOk ? 'manifest+marketplace+hooks valid' : 'invalid workbuddy config');

      const dry = spawnSync('bash', [path.join(pluginRoot, 'install.sh'), '--host', 'workbuddy', '--scope', 'user', '--dry-run'], { encoding: 'utf8', env: baseEnv });
      const inst = spawnSync('bash', [path.join(pluginRoot, 'install.sh'), '--host', 'workbuddy', '--scope', 'user'], { encoding: 'utf8', env: baseEnv });
      const installedPlugin = path.join(fakeHome, '.workbuddy', 'plugins', 'marketplaces', 'kelin-stack-market', 'plugins', 'kelin-stack');
      const installedHooksPath = path.join(installedPlugin, 'hooks', 'hooks.json');
      const installedHooks = inst.status === 0 && existsSync(installedHooksPath) ? JSON.parse(await readFile(installedHooksPath, 'utf8')) : null;
      const ssCmd = installedHooks?.hooks?.SessionStart?.[0]?.hooks?.[0]?.command || '';
      const ptuMatcher = installedHooks?.hooks?.PreToolUse?.[0]?.matcher || '';
      const ptuCmd = installedHooks?.hooks?.PreToolUse?.[0]?.hooks?.[0]?.command || '';

      const wbEnv = { ...baseEnv, CODEBUDDY_PLUGIN_ROOT: installedPlugin, CODEBUDDY_PROJECT_DIR: wsDir };
      const ss = ssCmd
        ? spawnSync('/bin/sh', ['-c', ssCmd], {
            encoding: 'utf8',
            input: JSON.stringify({ hook_event_name: 'SessionStart', cwd: wsDir }),
            env: wbEnv,
          })
        : { status: 1, stdout: '', stderr: 'missing installed SessionStart command' };
      let ssOk = ss.status === 0;
      try {
        const ctx = JSON.parse(ss.stdout)?.hookSpecificOutput?.additionalContext || '';
        ssOk = ssOk && ctx.includes('mode=light phase=intake') && ctx.includes('kelin-stack');
      } catch {
        ssOk = false;
      }
      record('wb-session-start', ssOk, ssOk ? 'installed hook additionalContext ok' : (ss.stderr || ss.stdout).trim().slice(0, 160));

      const ptuEnv = { ...wbEnv, KELIN_SAFETY: 'strict' };
      const ssMatcher = installedHooks?.hooks?.SessionStart?.[0]?.matcher || '';
      const ssMatcherOk = Boolean(ssMatcher) && new RegExp(ssMatcher).test('startup');
      const ptuMatcherOk =
        Boolean(ptuMatcher) && new RegExp(ptuMatcher).test('Bash') && new RegExp(ptuMatcher).test('NotebookEdit');
      const ptuDeny = ptuCmd
        ? spawnSync('/bin/sh', ['-c', ptuCmd], {
            encoding: 'utf8',
            input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm -rf /' }, cwd: wsDir }),
            env: ptuEnv,
          })
        : { status: 1, stdout: '', stderr: 'missing installed PreToolUse command' };
      const ptuAllow = ptuCmd
        ? spawnSync('/bin/sh', ['-c', ptuCmd], {
            encoding: 'utf8',
            input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: wsDir }),
            env: ptuEnv,
          })
        : { status: 1, stdout: '', stderr: 'missing installed PreToolUse command' };
      let ptuOk = ssMatcherOk && ptuMatcherOk && ptuDeny.status === 0 && ptuAllow.status === 0 && ptuAllow.stdout === '';
      try {
        ptuOk = ptuOk && JSON.parse(ptuDeny.stdout)?.hookSpecificOutput?.permissionDecision === 'deny';
      } catch {
        ptuOk = false;
      }
      record('wb-pre-tool-use', ptuOk, ptuOk ? 'installed hook matchers+deny+allow verified' : 'pre-tool-use mismatch');

      const uninst = spawnSync('bash', [path.join(pluginRoot, 'install.sh'), '--host', 'workbuddy', '--scope', 'user', '--uninstall'], { encoding: 'utf8', env: baseEnv });
      const instOk =
        dry.status === 0 &&
        inst.status === 0 &&
        uninst.status === 0 &&
        !existsSync(installedPlugin);
      record('wb-installer-roundtrip', instOk, instOk ? 'dry-run+install+uninstall ok' : (inst.stderr || uninst.stderr || dry.stderr).trim().slice(0, 160));
    } else if (host === 'hermes') {
      const hermesManifestPath = path.join(pluginRoot, '.hermes-plugin', 'plugin.yaml');
      const hermesYaml = existsSync(hermesManifestPath) ? await readFile(hermesManifestPath, 'utf8') : '';
      const hermesVer = (/^version:\s*["']?([0-9]+\.[0-9]+\.[0-9]+)["']?\s*$/m.exec(hermesYaml) || [])[1] || '';
      const expectedVer = manifests['.antigravity-plugin/plugin.json']?.version || '';
      record('hermes-manifest', Boolean(hermesYaml) && hermesVer === expectedVer && hermesYaml.includes('name: kelin-stack'), `version=${hermesVer || 'missing'}`);

      const hermesEnv = { ...baseEnv, HERMES_HOME: path.join(fakeHome, '.hermes') };
      const dry = spawnSync('bash', [path.join(pluginRoot, 'install.sh'), '--host', 'hermes', '--scope', 'user', '--dry-run'], { encoding: 'utf8', env: hermesEnv });
      const inst = spawnSync('bash', [path.join(pluginRoot, 'install.sh'), '--host', 'hermes', '--scope', 'user'], { encoding: 'utf8', env: hermesEnv });
      const installedPlugin = path.join(fakeHome, '.hermes', 'plugins', 'kelin-stack');

      const pyProbe = spawnSync(
        'python3',
        [
          '-c',
          `import importlib.util, json, pathlib, sys
p = pathlib.Path(sys.argv[1])
ws = pathlib.Path(sys.argv[2])
spec = importlib.util.spec_from_file_location("ks_smoke", p / "__init__.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
class Ctx:
    def __init__(self):
        self.skills = {}
        self.tools = {}
        self.hooks = {}
        self.commands = {}
    def register_skill(self, name, path, description=""):
        self.skills[name] = (str(path), description)
    def register_tool(self, name, toolset, schema, handler, **kw):
        self.tools[name] = handler
    def register_hook(self, name, cb):
        self.hooks[name] = cb
    def register_command(self, name, cb, **kw):
        self.commands[name] = cb
ctx = Ctx()
mod.register(ctx)
deny = ctx.hooks["pre_tool_call"](tool_name="terminal", args={"command": "rm -rf /", "workdir": str(ws)})
allow = ctx.hooks["pre_tool_call"](tool_name="terminal", args={"command": "ls", "workdir": str(ws)})
sk = json.loads(ctx.tools["kelin_skill"]({"action": "list"}))
st = json.loads(ctx.tools["kelin_mode"]({"action": "status", "root": str(ws)}))
cmd = ctx.commands["kelin"](str(ws))
print(json.dumps({"skills": sorted(ctx.skills), "tools": sorted(ctx.tools), "hooks": sorted(ctx.hooks), "deny": deny, "allow": allow, "skillCount": sk.get("count"), "phase": st.get("phase"), "cmd": cmd}))`,
          installedPlugin,
          wsDir,
        ],
        { encoding: 'utf8', env: { ...hermesEnv, KELIN_SAFETY: 'strict' } },
      );
      let runtimeOk = inst.status === 0 && pyProbe.status === 0;
      try {
        const out = JSON.parse(pyProbe.stdout);
        runtimeOk =
          runtimeOk &&
          out.skills.length === 4 &&
          out.tools.length === 4 &&
          out.hooks.includes('pre_tool_call') &&
          out.hooks.includes('pre_verify') &&
          out.deny?.action === 'block' &&
          out.allow === null &&
          out.skillCount >= 40 &&
          out.phase === 'intake' &&
          out.cmd.includes('light/intake');
      } catch {
        runtimeOk = false;
      }
      record('hermes-runtime-probe', runtimeOk, runtimeOk ? '4 skills + 4 tools + 2 hooks + /kelin ok' : (pyProbe.stderr || pyProbe.stdout || inst.stderr).trim().slice(0, 160));

      const hasHermes = spawnSync('which', ['hermes'], { encoding: 'utf8' }).status === 0;
      if (hasHermes && inst.status === 0) {
        const doc = spawnSync('hermes', ['plugins', 'doctor', installedPlugin, '--ci'], { encoding: 'utf8', env: hermesEnv });
        record('hermes-cli-doctor', doc.status === 0, doc.status === 0 ? 'plugins doctor --ci ok' : (doc.stderr || doc.stdout).trim().slice(0, 160));
      } else {
        record('hermes-cli-doctor', true, 'skipped (hermes not installed)', { skipped: true });
      }

      const ensureWf = spawnSync(process.execPath, [path.join(pluginRoot, 'skills', 'kelin-agents', 'scripts', 'ensure-workflow.mjs'), '--global', 'hermes', '--dry-run'], { encoding: 'utf8', env: hermesEnv });
      record('hermes-ensure-workflow', ensureWf.status === 0, ensureWf.status === 0 ? 'SOUL.md dry-run ok' : (ensureWf.stderr || ensureWf.stdout).trim().slice(0, 160));

      const uninst = spawnSync('bash', [path.join(pluginRoot, 'install.sh'), '--host', 'hermes', '--scope', 'user', '--uninstall'], { encoding: 'utf8', env: hermesEnv });
      const instOk = dry.status === 0 && inst.status === 0 && uninst.status === 0 && !existsSync(installedPlugin);
      record('hermes-installer-roundtrip', instOk, instOk ? 'dry-run+install+uninstall ok' : (inst.stderr || uninst.stderr || dry.stderr).trim().slice(0, 160));
    } else {
      const registry = await loadRegistry();
      const coreSkills = ['kelin-mode', 'kelin-plan', 'kelin-review', 'kelin-verify'];
      let skillsOk = true;
      for (const name of coreSkills) {
        const parsed = parseFrontmatter(await readFile(path.join(pluginRoot, registry.skills, name, 'SKILL.md'), 'utf8'));
        if (parsed.data.name !== name || !parsed.data.description) skillsOk = false;
      }
      record('codex-core-skills', skillsOk, coreSkills.join(','));

      const ensureWf = spawnSync(process.execPath, [path.join(pluginRoot, 'skills', 'kelin-agents', 'scripts', 'ensure-workflow.mjs'), '--global', 'codex', '--dry-run'], { encoding: 'utf8', env: baseEnv });
      record('codex-ensure-workflow', ensureWf.status === 0, ensureWf.status === 0 ? 'dry-run ok' : (ensureWf.stderr || ensureWf.stdout).trim().slice(0, 160));

      const dry = spawnSync('bash', [path.join(pluginRoot, 'install.sh'), '--host', 'codex', '--scope', 'user', '--dry-run'], { encoding: 'utf8', env: baseEnv });
      record('codex-installer-dry-run', dry.status === 0, dry.status === 0 ? 'dry-run ok' : (dry.stderr || dry.stdout).trim().slice(0, 160));

      const matrixFile = path.join(pluginRoot, 'docs', 'support-matrix.md');
      const matrixOk = existsSync(matrixFile) && (await readFile(matrixFile, 'utf8')).includes('Codex');
      record('codex-support-matrix', matrixOk, matrixOk ? 'support-matrix present' : 'missing Codex matrix');
    }
  } finally {
    await rm(tmpRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  }

  const report = { ok: checks.every((c) => c.ok), host, plugin: pluginRoot, checks, timestamp: nowIso() };
  if (options.output) {
    const outDir = path.resolve(options.output);
    await mkdir(outDir, { recursive: true });
    await writeJson(path.join(outDir, `smoke-${host}.json`), report);
  }
  return report;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help || !options.command) {
    console.log(usage());
    return;
  }
  if (options.command === 'doctor') {
    if (!options.output) throw new Error('--output is required');
    const zcodeRef = await resolveZcode();
    const pluginRoot = path.resolve(options.plugin || (await discoverPlugin(zcodeRef)));
    const report = await runDoctor({ pluginRoot, output: path.resolve(options.output), probe: options.probe, zcodeRef });
    console.log(`doctor: ${report.result}`);
    for (const check of report.checks) console.log(`${check.ok ? 'OK  ' : 'FAIL'} ${check.id}: ${check.detail}`);
    if (report.result !== 'pass') process.exitCode = 1;
    return;
  }
  if (options.command === 'features') {
    const zcodeRef = await resolveZcode();
    const registry = await loadRegistry();
    const pluginRoot = path.resolve(options.plugin || (await discoverPlugin(zcodeRef)));
    const available = await inventory(pluginRoot, registry);
    const recipes = await loadRecipes();
    for (const entry of available) {
      const hasRecipe = entry.kind === 'static' || Boolean(recipes[entry.feature]);
      console.log(`${entry.kind === 'live' ? (hasRecipe ? 'live  ' : 'auto  ') : 'static'}  ${entry.feature}`);
    }
    return;
  }
  if (options.command === 'classify') {
    const registry = await loadRegistry();
    const changed = [...options.changed];
    if (options.changedFile) changed.push(...(await readFile(path.resolve(options.changedFile), 'utf8')).split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
    if (!changed.length) throw new Error('--changed or --changed-file is required');
    const selection = classify({ paths: changed, registry });
    if (options.output) await writeJson(path.join(path.resolve(options.output), 'selection.json'), selection);
    console.log(JSON.stringify(selection, null, 2));
    return;
  }
  if (options.command === 'run') {
    if (!options.output) throw new Error('--output is required');
    const { receipt, output } = await runVerification(options);
    console.log(`${receipt.ok ? 'PASS' : 'FAIL'} ${receipt.features.length} features, ${receipt.observations.flatMap((entry) => entry.assertions).length} assertions -> ${output}`);
    if (!receipt.ok) {
      console.error(receipt.failure || 'verification failed');
      process.exitCode = 1;
    }
    return;
  }
  if (options.command === 'self-test') {
    if (!options.output) throw new Error('--output is required');
    const { receipt, output } = await selfTest(options);
    console.log(`${receipt.ok ? 'PASS' : 'FAIL'} self-test -> ${output}`);
    if (!receipt.ok) {
      console.error(receipt.failure || 'self-test failed');
      process.exitCode = 1;
    }
    return;
  }
  if (options.command === 'publish') {
    const result = await publish(options);
    console.log(`Published ${result.comment} on ${result.sha}`);
    return;
  }
  if (options.command === 'smoke') {
    const report = await runSmoke(options);
    console.log(`${report.ok ? 'PASS' : 'FAIL'} smoke:${report.host} (${report.checks.filter((c) => c.ok).length}/${report.checks.length})`);
    for (const check of report.checks) console.log(`${check.ok ? 'OK  ' : 'FAIL'} ${check.id}: ${check.detail}`);
    if (!report.ok) process.exitCode = 1;
    return;
  }
  throw new Error(usage());
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(path.resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exitCode = error instanceof Refused ? 3 : 1;
  });
}
