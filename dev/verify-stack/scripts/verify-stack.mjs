#!/usr/bin/env node
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bodyNeedle, classify, completeEvidence, inventory, readSkill, validateRegistry } from './core.mjs';
import { staticCheck } from './catalog.mjs';
import { runDoctor } from './doctor.mjs';
import { collectArtifacts, evaluateAssertions, runSession } from './harness.mjs';
import { compareTrees, ensureFreshDir, hashTree, marker as makeMarker, nowIso, readJson, sanitizeText, sha256, writeJson } from './io.mjs';
import { renderGate, renderReport } from './report.mjs';
import { hasNonRuntimeChanges, publish, Refused } from './verify-publish.mjs';
import { runSmoke } from './verify-smoke.mjs';
import { discoverPlugin, installedPluginRoot, pluginVisible, resolveZcode, run, zcodeVersion } from './zcode.mjs';

export { hasNonRuntimeChanges, publish, runSmoke };

const TOOL_ROOT = path.join(import.meta.dirname, '..');
const REGISTRY = path.join(TOOL_ROOT, 'features', 'registry.json');
const RECIPES = path.join(TOOL_ROOT, 'features', 'recipes.json');
const SESSION_LIMIT = 12;

function usage() {
  return [
    'Usage:',
    '  verify-stack.mjs doctor --output DIR [--plugin DIR] [--probe]',
    '  verify-stack.mjs features [--plugin DIR]',
    '  verify-stack.mjs classify [--plugin DIR] (--changed a,b | --changed-file FILE | --all) [--output DIR]',
    '  verify-stack.mjs run --output DIR [--plugin DIR] (--all | --feature F... | --changed a,b) [--wide REASON] [--auto] [--live] [--no-live] [--timeout MS]',
    '  verify-stack.mjs smoke --host antigravity|codex|workbuddy|hermes [--plugin DIR] [--output DIR]',
    '  verify-stack.mjs self-test --output DIR [--plugin DIR] [--no-live]',
    '  verify-stack.mjs publish --run DIR --repo OWNER/REPO --pr N --confirm [--sha SHA] [--require-live]',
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

const loadRegistry = async () => validateRegistry(await readJson(REGISTRY));
const loadRecipes = async () => JSON.parse(await readFile(RECIPES, 'utf8'));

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

const safeId = (value) => value.replace(/[^A-Za-z0-9._-]+/g, '-');

function resolveCases({ selected, recipes, pluginMeta, auto, noLive, timeout }) {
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

const substitute = (assertions, ctx) =>
  assertions.map((rule) => ({ ...rule, value: String(rule.value ?? '').replaceAll('{qualified}', ctx.qualified).replaceAll('{{marker}}', ctx.marker) }));

async function runVerification(options) {
  const started = nowIso();
  const registry = await loadRegistry();
  const recipes = await loadRecipes();
  const pluginRoot = path.resolve(options.plugin || (await discoverPlugin(null)));
  const output = await ensureFreshDir(options.output);
  const pluginMeta = await readPluginMeta(pluginRoot);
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

  const cases = resolveCases({ selected, recipes, pluginMeta, auto: options.auto, noLive: options.noLive, timeout: options.timeout || 300_000 });
  if (!cases.length) throw new Refused('No runnable features after filters; drop --no-live or name a static feature');
  const planned = cases.filter((entry) => entry.kind === 'live').length;
  console.log(`Planned headless sessions: ${planned} (limit ${SESSION_LIMIT})`);
  if (planned > SESSION_LIMIT && !options.wide) {
    throw new Refused(`${planned} planned sessions exceed the limit of ${SESSION_LIMIT}; name fewer features or pass --wide "<reason>"`);
  }
  if (options.wide && !sanitizeText(options.wide)) throw new Error('Wide reason must be printable ASCII, at most 160 characters, without backticks or angle brackets');
  if (options.live && !planned) throw new Refused('--live requires at least one runnable live feature');
  const offline = !planned && !options.probe;
  const zcodeRef = offline ? null : await resolveZcode();
  const version = offline ? null : await zcodeVersion(zcodeRef);
  const checkDiskManifest = offline && !cases.some(item => item.feature === 'zcode:manifest');
  const doctor = await runDoctor({
    pluginRoot, output: path.join(output, 'doctor'), probe: options.probe, offline, zcodeRef,
    manifestRegistry: checkDiskManifest ? registry : null,
  });
  if (doctor.result !== 'pass') {
    const fail = { tool: 'kelin-verify-stack', schema: 1, ok: false, failure: doctor.reason, doctor, plugin: { root: pluginRoot, ...pluginMeta }, started, finished: nowIso() };
    await writeJson(path.join(output, 'receipt.json'), fail);
    throw new Error(`doctor failed: ${doctor.reason}`);
  }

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
  const dirty = gitHead ? statusProbe.code !== 0 || hasNonRuntimeChanges(statusProbe.stdout) : false;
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
        const fileBytes = await readFile(file);
        receipt.observations.push({
          feature: item.feature,
          kind: 'static',
          case: item.id,
          staticOnly: Boolean(result.staticOnly),
          applicable: result.applicable !== false,
          ok: result.ok,
          assertions: result.assertions,
          artifacts: [{ path: path.relative(output, file), sha256: sha256(fileBytes), bytes: fileBytes.length }],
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

async function selfTest(options) {
  const testDir = path.resolve(import.meta.dirname, '..', '..', '..', 'tests');
  const testFiles = (await readdir(testDir)).filter((entry) => entry.endsWith('.test.mjs')).map((entry) => path.join(testDir, entry));
  const tests = await run(process.execPath, ['--test', ...testFiles], { timeoutMs: 120_000 });
  if (tests.code !== 0) throw new Error(`Unit tests failed:\n${tests.stdout}\n${tests.stderr}`);
  const registry = await loadRegistry();
  const pluginRoot = path.resolve(options.plugin || (await discoverPlugin(null)));
  const available = await inventory(pluginRoot, registry);
  const staticFeatures = available.filter((entry) => entry.kind === 'static').map((entry) => entry.feature);
  const live = options.noLive ? [] : ['zcode:skill-invocation:kelin-principles'];
  const result = await runVerification({ ...options, plugin: pluginRoot, features: [...staticFeatures, ...live], changed: [], all: false });
  result.receipt.unitTests = { ok: true, detail: `${(tests.stdout.match(/# pass \d+/) || ['pass'])[0]}` };
  return result;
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
    const registry = await loadRegistry();
    const pluginRoot = path.resolve(options.plugin || (await discoverPlugin(null)));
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
