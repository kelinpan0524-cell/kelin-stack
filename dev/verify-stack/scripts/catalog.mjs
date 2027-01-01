import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseFrontmatter, skillNames, validateRegistry } from './core.mjs';
import { listFiles, pathExists, sha256 } from './io.mjs';
import { assertion, checkTools } from './catalog-tools.mjs';
import { isExecutable, run, zcode } from './zcode.mjs';

async function readManifests(ctx) {
  const found = [];
  for (const rel of ctx.registry.manifests) {
    const file = path.join(ctx.pluginRoot, rel);
    if (!existsSync(file)) continue;
    let data = null;
    let error = '';
    try {
      data = JSON.parse(await readFile(file, 'utf8'));
    } catch (caught) {
      error = caught.message;
    }
    found.push({ path: rel, data, error });
  }
  return found;
}

export async function checkManifest(ctx) {
  const manifests = await readManifests(ctx);
  const assertions = [assertion('manifest-present', manifests.length > 0, manifests.map((m) => m.path).join(', ') || 'none')];
  for (const manifest of manifests) {
    assertions.push(assertion(`parse:${manifest.path}`, Boolean(manifest.data) && !manifest.error, manifest.error || 'ok'));
  }
  const parsed = manifests.filter((manifest) => manifest.data);
  for (const manifest of parsed) {
    assertions.push(assertion(`identity:${manifest.path}`, Boolean(manifest.data.name) && Boolean(manifest.data.version), `${manifest.data.name}@${manifest.data.version}`));
  }
  if (parsed.length > 1) {
    const names = new Set(parsed.map((manifest) => manifest.data.name));
    const versions = new Set(parsed.map((manifest) => manifest.data.version));
    assertions.push(assertion('manifest-consistent', names.size === 1 && versions.size === 1, `${[...names].join('/')} ${[...versions].join('/')}`));
  }
  const declared = [];
  for (const manifest of parsed) {
    for (const key of ['skills', 'agents']) {
      const value = manifest.data[key];
      if (typeof value !== 'string') continue;
      const rel = value.replace(/^\.\//, '').replace(/\/$/, '');
      declared.push({ key, rel, exists: await pathExists(path.join(ctx.pluginRoot, rel)) });
    }
  }
  assertions.push(assertion('declared-dirs', declared.every((entry) => entry.exists), declared.map((entry) => `${entry.key}:${entry.rel}=${entry.exists}`).join(' ')));
  if (ctx.zcodeRef) {
    const validated = await zcode(ctx.zcodeRef, ['plugins', 'validate', ctx.pluginRoot], { timeoutMs: 60_000 });
    assertions.push(assertion('cli-validate', validated.code === 0, (validated.stdout || validated.stderr).trim()));
  }
  return { feature: `${ctx.harness}:manifest`, kind: 'static', ok: assertions.every((entry) => entry.ok), assertions, details: { manifests: manifests.map((manifest) => ({ path: manifest.path, name: manifest.data?.name, version: manifest.data?.version })) } };
}

async function checkCatalog(ctx) {
  const names = await skillNames(ctx.pluginRoot, ctx.registry);
  const assertions = [assertion('skills-present', names.length > 0, `${names.length} skills`)];
  const seen = new Set();
  const rows = [];
  for (const name of names) {
    const file = path.join(ctx.pluginRoot, ctx.registry.skills, name, 'SKILL.md');
    let parsed;
    try {
      parsed = parseFrontmatter(await readFile(file, 'utf8'));
    } catch (caught) {
      assertions.push(assertion(`parse:${name}`, false, caught.message));
      continue;
    }
    rows.push({ name, declared: parsed.data.name, descriptionLength: (parsed.data.description || '').length, bodyLength: parsed.body.trim().length });
    assertions.push(assertion(`frontmatter:${name}`, parsed.hasFrontmatter && Boolean(parsed.data.name), `declared=${parsed.data.name ?? 'none'}`));
    assertions.push(assertion(`slug:${name}`, /^[a-z][a-z0-9-]*$/.test(name), name));
    assertions.push(assertion(`description:${name}`, Boolean(parsed.data.description), `${(parsed.data.description || '').length} chars`));
    assertions.push(assertion(`body:${name}`, parsed.body.trim().length > 0, `${parsed.body.trim().length} chars`));
    if (seen.has(name)) assertions.push(assertion(`unique:${name}`, false, 'duplicate skill name'));
    seen.add(name);
  }
  const cliEntries = ctx.zcodeRef ? await checkCliCatalog(ctx, names, assertions) : null;
  return { feature: `${ctx.harness}:catalog`, kind: 'static', ok: assertions.every((entry) => entry.ok), assertions, details: { skills: rows, cliEntries: cliEntries?.length ?? null } };
}

async function checkCliCatalog(ctx, names, assertions) {
  const listed = await zcode(ctx.zcodeRef, ['skills', 'list', '--json', '--cwd', ctx.pluginRoot], { timeoutMs: 120_000 });
  let cliEntries = [];
  if (listed.code === 0) {
    try {
      const payload = JSON.parse(listed.stdout);
      const root = path.resolve(ctx.pluginRoot);
      cliEntries = (payload.skills || []).filter((entry) => path.resolve(entry.directory || '').startsWith(root));
      assertions.push(assertion('cli-catalog-diagnostics', (payload.diagnostics || []).length === 0, JSON.stringify(payload.diagnostics || [])));
    } catch (caught) {
      assertions.push(assertion('cli-catalog-json', false, caught.message));
    }
  } else {
    assertions.push(assertion('cli-catalog', false, (listed.stderr || listed.stdout).trim()));
  }
  if (cliEntries.length) {
    const missing = names.filter((name) => !cliEntries.some((entry) => path.resolve(entry.directory || '') === path.join(path.resolve(ctx.pluginRoot), ctx.registry.skills, name)));
    assertions.push(assertion('cli-catalog-entries', missing.length === 0, missing.length ? `missing ${missing.join(',')}` : `${cliEntries.length} entries`));
    const withoutQualified = cliEntries.filter((entry) => !entry.qualifiedName);
    assertions.push(assertion('cli-catalog-qualified', withoutQualified.length === 0, withoutQualified.map((entry) => entry.name).join(',') || 'all qualified'));
  }
  return cliEntries;
}

async function checkAgents(ctx) {
  const dir = path.join(ctx.pluginRoot, ctx.registry.agents);
  if (!(await pathExists(dir))) {
    return { feature: `${ctx.harness}:agents`, kind: 'static', ok: true, applicable: false, assertions: [assertion('agents-shipped', true, 'not shipped')], details: {} };
  }
  const files = (await listFiles(ctx.pluginRoot)).filter((file) => file.startsWith(`${ctx.registry.agents}/`) && file.endsWith('.md'));
  const assertions = [assertion('agents-present', files.length > 0, `${files.length} agents`)];
  const seen = new Set();
  const rows = [];
  for (const file of files) {
    const parsed = parseFrontmatter(await readFile(path.join(ctx.pluginRoot, file), 'utf8'));
    const base = path.basename(file, '.md');
    rows.push({ file, name: parsed.data.name, descriptionLength: (parsed.data.description || '').length });
    assertions.push(assertion(`frontmatter:${file}`, parsed.hasFrontmatter && Boolean(parsed.data.name) && Boolean(parsed.data.description), `${parsed.data.name ?? 'none'}`));
    assertions.push(assertion(`name:${file}`, Boolean(parsed.data.name), `declared=${parsed.data.name ?? 'none'} file=${base}`));
    if (seen.has(parsed.data.name)) assertions.push(assertion(`unique:${file}`, false, 'duplicate agent name'));
    seen.add(parsed.data.name);
  }
  return { feature: `${ctx.harness}:agents`, kind: 'static', ok: assertions.every((entry) => entry.ok), assertions, details: { agents: rows } };
}

async function checkAssets(ctx) {
  const dir = path.join(ctx.pluginRoot, ctx.registry.assets[0].replace(/\/\*\*$/, ''));
  if (!(await pathExists(dir))) {
    return { feature: `${ctx.harness}:assets`, kind: 'static', ok: true, applicable: false, assertions: [assertion('assets-shipped', true, 'not shipped')], details: {} };
  }
  const manifests = (await readManifests(ctx)).filter((manifest) => manifest.data);
  const refs = new Set();
  for (const manifest of manifests) {
    if (typeof manifest.data.logo === 'string') refs.add(manifest.data.logo.replace(/^\.\//, ''));
    if (typeof manifest.data.icon === 'string') refs.add(manifest.data.icon.replace(/^\.\//, ''));
    const text = JSON.stringify(manifest.data);
    for (const match of text.matchAll(/assets\/[A-Za-z0-9._\-/]+/g)) refs.add(match[0]);
  }
  const assertions = [assertion('asset-consumers', refs.size > 0, [...refs].join(',') || 'no manifest references an asset')];
  const rows = [];
  for (const ref of refs) {
    const file = path.join(ctx.pluginRoot, ref);
    const exists = await pathExists(file);
    const size = exists ? (await readFile(file)).length : 0;
    rows.push({ ref, exists, size });
    assertions.push(assertion(`asset-exists:${ref}`, exists && size > 0, `${size} bytes`));
  }
  return { feature: `${ctx.harness}:assets`, kind: 'static', ok: assertions.every((entry) => entry.ok), assertions, details: { assets: rows } };
}

async function checkHooks(ctx) {
  const dir = path.join(ctx.pluginRoot, 'hooks');
  if (!(await pathExists(dir))) {
    return { feature: `${ctx.harness}:hooks`, kind: 'static', ok: true, applicable: false, assertions: [assertion('hooks-shipped', true, 'not shipped')], details: {} };
  }
  const candidates = ['hooks/hooks.json', 'hooks.json', 'hooks/workbuddy-hooks.json'].map((rel) => path.join(ctx.pluginRoot, rel)).filter((file) => existsSync(file));
  const assertions = [assertion('hooks-declared', candidates.length > 0, candidates.map((file) => path.relative(ctx.pluginRoot, file)).join(',') || 'none')];
  const rows = [];
  for (const file of candidates) {
    let data;
    try {
      data = JSON.parse(await readFile(file, 'utf8'));
    } catch (caught) {
      assertions.push(assertion(`hooks-json:${path.basename(file)}`, false, caught.message));
      continue;
    }
    const text = JSON.stringify(data);
    const refs = new Set([...text.matchAll(/(?:hooks|scripts)\/[A-Za-z0-9._\-/]+\.(?:sh|cmd|ps1|js|mjs)/g)].map((match) => match[0]));
    for (const ref of refs) {
      const target = path.join(ctx.pluginRoot, ref);
      const exists = await pathExists(target);
      const executable = exists && /\.(sh|cmd|ps1)$/.test(ref) ? await isExecutable(target) : true;
      rows.push({ ref, exists, executable });
      assertions.push(assertion(`hook-target:${ref}`, exists && executable, `${exists ? 'exists' : 'missing'}${executable ? '' : ' not-executable'}`));
    }
  }
  return { feature: `${ctx.harness}:hooks`, kind: 'static', ok: assertions.every((entry) => entry.ok), assertions, details: { hooks: rows } };
}

async function checkSetup(ctx) {
  const names = await skillNames(ctx.pluginRoot, ctx.registry);
  const name = names.find((entry) => entry.startsWith('setup-'));
  if (!name) {
    return { feature: `${ctx.harness}:setup`, kind: 'static', ok: true, applicable: false, assertions: [assertion('setup-shipped', true, 'not shipped')], details: {} };
  }
  const dir = path.join(ctx.pluginRoot, ctx.registry.skills, name);
  const parsed = parseFrontmatter(await readFile(path.join(dir, 'SKILL.md'), 'utf8'));
  const assertions = [
    assertion('setup-frontmatter', parsed.hasFrontmatter && parsed.data.name === name, parsed.data.name || 'none'),
    assertion('setup-body', parsed.body.trim().length > 200, `${parsed.body.trim().length} chars`),
  ];
  const refs = new Set([...parsed.body.matchAll(/references\/[A-Za-z0-9._\-/]+\.md/g)].map((match) => match[0]));
  for (const ref of refs) {
    const exists = await pathExists(path.join(dir, ref));
    assertions.push(assertion(`setup-ref:${ref}`, exists, exists ? 'exists' : 'missing'));
  }
  return { feature: `${ctx.harness}:setup`, kind: 'static', ok: assertions.every((entry) => entry.ok), staticOnly: true, assertions, details: { skill: name, references: [...refs] } };
}

async function checkProjectSkill(ctx) {
  const root = path.join(import.meta.dirname, '..');
  const readmePath = path.join(root, 'README.md');
  const readmeBody = existsSync(readmePath) ? (await readFile(readmePath, 'utf8')).trim() : '';
  const registry = validateRegistry(JSON.parse(await readFile(path.join(root, 'features', 'registry.json'), 'utf8')));
  const recipes = JSON.parse(await readFile(path.join(root, 'features', 'recipes.json'), 'utf8'));
  const scripts = [
    'verify-stack.mjs', 'verify-smoke.mjs', 'verify-publish.mjs', 'core.mjs', 'catalog.mjs',
    'catalog-tools.mjs', 'harness.mjs', 'doctor.mjs', 'report.mjs', 'io.mjs', 'zcode.mjs',
  ];
  const assertions = [
    assertion('self-doc', readmeBody.length > 0, `${readmeBody.length} chars`),
    assertion('self-registry', Boolean(registry.skills), 'valid'),
    assertion('self-recipes', Object.values(recipes).every((cases) => Array.isArray(cases) && cases.length > 0), `${Object.keys(recipes).length} features`),
    assertion('self-scripts', scripts.every((file) => existsSync(path.join(root, 'scripts', file))), scripts.join(',')),
  ];
  const help = await run(process.execPath, [path.join(root, 'scripts', 'verify-stack.mjs'), 'features', '--plugin', ctx.pluginRoot], { timeoutMs: 60_000 });
  assertions.push(assertion('self-cli', help.code === 0 && help.stdout.includes('zcode:catalog'), `exit ${help.code}`));
  return { feature: `${ctx.harness}:project-skill`, kind: 'static', ok: assertions.every((entry) => entry.ok), assertions, details: { toolRoot: root } };
}

const CHECKS = {
  manifest: checkManifest,
  catalog: checkCatalog,
  agents: checkAgents,
  assets: checkAssets,
  hooks: checkHooks,
  tools: checkTools,
  setup: checkSetup,
  'project-skill': checkProjectSkill,
};

export async function staticCheck(feature, ctx) {
  const harness = ctx.harness || 'zcode';
  const name = feature.startsWith(`${harness}:`) ? feature.slice(harness.length + 1) : feature;
  const check = CHECKS[name];
  if (!check) throw new Error(`No static check for ${feature}`);
  await mkdir(ctx.tempDir, { recursive: true });
  const result = await check({ ...ctx, harness });
  result.detailsHash = sha256(JSON.stringify(result.details));
  return result;
}
