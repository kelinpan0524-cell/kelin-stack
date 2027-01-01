import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  checkBacktickPaths,
  checkCountsAndGroups,
  checkHeadingAnchors,
  checkLegacyAndModels,
  checkManifestsAndBudgets,
} from '../dev/docs/doc-guards.mjs';
import { generateDocs, GROUPS } from '../dev/docs/gen-docs.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const genDocsScript = path.join(repo, 'dev', 'docs', 'gen-docs.mjs');
const neatCheckScript = path.join(repo, 'skills', 'kelin-neat', 'scripts', 'neat-check.mjs');

const runNode = (script, args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

async function buildMiniStack(version = '0.33.0') {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-gendocs-'));
  const core = ['kelin-mode', 'kelin-verify', 'kelin-review', 'kelin-ship'];
  const extra = ['kelin-plan'];
  const all = [...core, ...extra];

  for (const name of all) {
    await mkdir(path.join(dir, 'skills', name), { recursive: true });
    const silent = core.includes(name) ? '' : 'disable-model-invocation: true\n';
    await writeFile(
      path.join(dir, 'skills', name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: Desc for ${name}\n${silent}---\n\n# ${name}\n\n## 用法\n\nOk.\n`,
    );
  }
  await mkdir(path.join(dir, 'skills', 'kelin-mode', 'roles'), { recursive: true });
  await writeFile(path.join(dir, 'skills', 'kelin-mode', 'roles', 'worker.md'), '---\nname: Worker\ndescription: w\n---\n\nFollow rules.\n');
  await mkdir(path.join(dir, 'skills', 'kelin-mode', 'references'), { recursive: true });
  await writeFile(
    path.join(dir, 'skills', 'kelin-mode', 'references', 'routing.md'),
    '# Routing\n\n## 旧技能名重定向表\n\n| 旧名 | 新落点 |\n| --- | --- |\n| `kelin-goal` | `kelin-plan` |\n\n## 规则\n\nUse `kelin-plan`.\n',
  );

  await mkdir(path.join(dir, 'dev', 'docs'), { recursive: true });
  await writeFile(path.join(dir, 'dev', 'docs', 'gen-docs.mjs'), 'export {};\n');
  await mkdir(path.join(dir, 'dev', 'verify-stack', 'features'), { recursive: true });
  await writeFile(
    path.join(dir, 'dev', 'verify-stack', 'features', 'recipes.json'),
    JSON.stringify({ 'zcode:skill-invocation:kelin-plan': { prompt: 'p' } }),
  );
  await mkdir(path.join(dir, 'tests'), { recursive: true });
  await writeFile(path.join(dir, 'tests', 'verify-app.test.mjs'), 'export {};\n');

  for (const rel of [
    '.antigravity-plugin/plugin.json',
    '.codebuddy-plugin/plugin.json',
    '.zcode-plugin/plugin.json',
    '.claude-plugin/plugin.json',
  ]) {
    await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await writeFile(path.join(dir, rel), JSON.stringify({ name: 'kelin-stack', version }));
  }
  await writeFile(
    path.join(dir, '.codebuddy-plugin', 'marketplace.json'),
    JSON.stringify({ name: 'kelin-stack-market', metadata: { version }, plugins: [{ name: 'kelin-stack', version }] }),
  );
  await mkdir(path.join(dir, '.hermes-plugin'), { recursive: true });
  await writeFile(path.join(dir, '.hermes-plugin', 'plugin.yaml'), `name: kelin-stack\nversion: ${version}\ndescription: 36 skills\n`);
  await writeFile(
    path.join(dir, 'README.md'),
    '<a id="install"></a>\n## 安装指南\n\n[安装](#install) · [指南](#安装指南) · [用法](./skills/kelin-plan/SKILL.md#用法)\n',
  );
  return { dir, groups: [{ title: '全部', names: all }] };
}

test('real repository passes gen-docs --check with all 5 zero-LLM doc guards clean', () => {
  const res = runNode(genDocsScript, ['--root', repo, '--check']);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const data = JSON.parse(res.stdout);
  assert.equal(data.ok, true);
  assert.equal(data.skills, 36);
  assert.equal(data.recipes, 16);
  assert.deepEqual(data.guards, {
    countsAndGroups: 0,
    headingAnchors: 0,
    backtickPaths: 0,
    legacyAndModels: 0,
    manifestsAndBudgets: 0,
  });
  assert.equal(GROUPS.reduce((sum, g) => sum + g.names.length, 0), 36);
});

test('Guard 1 catches duplicate GROUPS, ghost/ungrouped skills, missing recipes.json, and stale 41/37/31/27 counts', async () => {
  const { dir, groups } = await buildMiniStack();
  try {
    const clean = await generateDocs({ root: dir, check: false, groups });
    assert.equal(clean.ok, true, JSON.stringify(clean.problems));

    // Duplicate skill in GROUPS
    const dupRes = await checkCountsAndGroups(dir, {
      skills: groups[0].names.map((name) => ({ name })),
      groups: [{ title: 'A', names: ['kelin-mode', 'kelin-verify'] }, { title: 'B', names: ['kelin-mode', 'kelin-review', 'kelin-ship', 'kelin-plan'] }],
      recipes: new Set(['kelin-plan']),
      generatedIndex: '| `/kelin-plan` | x | 无 | 有 |',
    });
    assert.ok(dupRes.some((p) => p.includes('duplicate skill in GROUPS: kelin-mode')));

    // Missing recipe marker in docs/skills.md
    const noMarker = await checkCountsAndGroups(dir, {
      skills: groups[0].names.map((name) => ({ name })),
      groups,
      recipes: new Set(['kelin-plan']),
      generatedIndex: '| `/kelin-plan` | x | 无 | 无 |',
    });
    assert.ok(noMarker.some((p) => p.includes('missing live recipe marker for kelin-plan')));

    // Stale 41 / 37 and 31 / 27 counts in README
    await writeFile(path.join(dir, 'README.md'), '本仓包含 41 个技能与 37 静音技能。\n');
    const staleRes = await generateDocs({ root: dir, check: true, groups });
    assert.equal(staleRes.ok, false);
    assert.ok(staleRes.problems.some((p) => p.includes('stale skill count')));

    await writeFile(path.join(dir, 'README.md'), '本仓包含 31 个技能与 27 个专职静音技能。\n');
    const stalePrevRes = await generateDocs({ root: dir, check: true, groups });
    assert.equal(stalePrevRes.ok, false);
    assert.ok(stalePrevRes.problems.some((p) => p.includes('stale skill count')));

    // Missing recipes.json fails closed (never silent empty)
    await rm(path.join(dir, 'dev', 'verify-stack', 'features', 'recipes.json'));
    const noRecipes = await generateDocs({ root: dir, check: true, groups });
    assert.equal(noRecipes.ok, false);
    assert.ok(noRecipes.problems.some((p) => p.includes('missing dev/verify-stack/features/recipes.json')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Guard 2 validates GitHub Chinese/English heading slugs and HTML <a id> anchors, and catches broken anchors', async () => {
  const { dir } = await buildMiniStack();
  try {
    assert.deepEqual(checkHeadingAnchors(dir), []);

    await writeFile(
      path.join(dir, 'README.md'),
      '<a id="install"></a>\n## 安装指南\n\n[ok](#install) [ok2](#安装指南) [bad](#不存在的标题) [bad2](./skills/kelin-plan/SKILL.md#missing)\n',
    );
    const probs = checkHeadingAnchors(dir);
    assert.equal(probs.length, 2, JSON.stringify(probs));
    assert.ok(probs.some((p) => p.includes('#不存在的标题')));
    assert.ok(probs.some((p) => p.includes('#missing')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Guard 3 validates backtick repo paths with CLI arg tokenization, explicit whitelist, placeholder skip, and NO verify- exemption', async () => {
  const { dir } = await buildMiniStack();
  try {
    await writeFile(
      path.join(dir, 'README.md'),
      [
        '# Demo',
        'Valid with args: `node --test tests/verify-app.test.mjs --bail`',
        'Whitelisted examples: `docs/archive/old.md`, `docs/plans/v1.md`, `skills/setup-pstack/SKILL.md`',
        'Placeholders: `skills/<name>/SKILL.md`, `skills/verify-<app>/SKILL.md`, `tests/*.test.mjs`',
        '```sh',
        'cat skills/does-not-exist/inside-fence.md',
        '```',
      ].join('\n') + '\n',
    );
    assert.deepEqual(checkBacktickPaths(dir), []);

    // Real broken path starting with verify- MUST be caught (no broad verify- exemption)
    await writeFile(
      path.join(dir, 'README.md'),
      'Broken: `node --test tests/verify-missing.test.mjs --check` and `dev/verify-stack/scripts/nope.mjs`\n',
    );
    const probs = checkBacktickPaths(dir);
    assert.equal(probs.length, 2, JSON.stringify(probs));
    assert.ok(probs.some((p) => p.includes('tests/verify-missing.test.mjs')));
    assert.ok(probs.some((p) => p.includes('dev/verify-stack/scripts/nope.mjs')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Guard 4 flags .zcode/cli/, retired skills, outdated models while allowing gpt-6.3-astra & routing redirect table', async () => {
  const { dir } = await buildMiniStack();
  try {
    // Active model gpt-6.3-astra in regular skill doc + retired skills inside routing.md redirect table are allowed
    await writeFile(path.join(dir, 'skills', 'kelin-plan', 'SKILL.md'), '---\nname: kelin-plan\ndescription: ok\n---\n\nDefault model `gpt-6.3-astra`.\n');
    assert.deepEqual(checkLegacyAndModels(dir), []);

    // .zcode/cli/, retired skill outside redirect table, outdated model in skill doc, and any hardcoded model in roles/*.md fail
    await writeFile(path.join(dir, 'README.md'), 'Old path `.zcode/cli/plugins` and `kelin-tdd` with gpt-4o and claude-3.5.\n');
    await writeFile(path.join(dir, 'skills', 'kelin-mode', 'roles', 'worker.md'), '---\nname: Worker\ndescription: w\nmodel: sonnet\n---\n\nUse gpt-6.3-astra.\n');
    const probs = checkLegacyAndModels(dir);
    assert.ok(probs.some((p) => p.includes('.zcode/cli/')));
    assert.ok(probs.some((p) => p.includes('retired skill kelin-tdd')));
    assert.ok(probs.some((p) => p.includes('outdated model gpt-4o')));
    assert.ok(probs.some((p) => p.includes('hardcoded frontmatter model')));
    assert.ok(probs.some((p) => p.includes('hardcoded model slug gpt-6.3-astra')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Guard 5 enforces 7 manifest versions, core description <=80/sum<=280, mode SKILL.md <=160L/12288B, and <=36 skills', async () => {
  const { dir } = await buildMiniStack('0.33.0');
  try {
    const mkSkills = (n = 5, coreLen = 40) => {
      const list = [
        { name: 'kelin-mode', description: 'a'.repeat(coreLen) },
        { name: 'kelin-verify', description: 'b'.repeat(coreLen) },
        { name: 'kelin-review', description: 'c'.repeat(coreLen) },
        { name: 'kelin-ship', description: 'd'.repeat(coreLen) },
      ];
      for (let i = 4; i < n; i += 1) list.push({ name: `kelin-extra-${i}`, description: 'x' });
      return list;
    };

    assert.deepEqual(checkManifestsAndBudgets(dir, { skills: mkSkills(5, 60) }), []);

    // Core description >80 and sum >280
    const longDesc = checkManifestsAndBudgets(dir, { skills: mkSkills(5, 81) });
    assert.ok(longDesc.some((p) => p.includes('exceeds 80')));
    assert.ok(longDesc.some((p) => p.includes('exceeds 280')));

    // >36 skills hard cap
    const tooMany = checkManifestsAndBudgets(dir, { skills: mkSkills(37, 40) });
    assert.ok(tooMany.some((p) => p.includes('exceeds hard cap 36')));

    // marketplace.json plugins[0].version drift
    await writeFile(
      path.join(dir, '.codebuddy-plugin', 'marketplace.json'),
      JSON.stringify({ name: 'kelin-stack-market', metadata: { version: '0.33.0' }, plugins: [{ name: 'kelin-stack', version: '0.32.0' }] }),
    );
    const verDrift = checkManifestsAndBudgets(dir, { skills: mkSkills(5, 40) });
    assert.ok(verDrift.some((p) => p.includes('manifest version values disagree')));

    // kelin-mode/SKILL.md >160 lines and >12288 bytes
    await writeFile(path.join(dir, 'skills', 'kelin-mode', 'SKILL.md'), `${'x'.repeat(100)}\n`.repeat(165));
    const bigMode = checkManifestsAndBudgets(dir, { skills: mkSkills(5, 40) });
    assert.ok(bigMode.some((p) => p.includes('max 160')));
    assert.ok(bigMode.some((p) => p.includes('max 12288')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('neat-check --agent-prose includes agent prose in docBytes/totalBytes without false broken-link failures on skill examples', () => {
  const plain = runNode(neatCheckScript, ['--root', repo, 'neat.json']);
  assert.equal(plain.status, 0, plain.stdout + plain.stderr);
  const plainData = JSON.parse(plain.stdout);
  assert.equal(plainData.ok, true);
  assert.ok(Array.isArray(plainData.docBytes) && plainData.docBytes.length >= 4);
  assert.ok(plainData.totalBytes > 0);

  const prose = runNode(neatCheckScript, ['--root', repo, '--agent-prose', 'neat.json']);
  assert.equal(prose.status, 0, prose.stdout + prose.stderr);
  const proseData = JSON.parse(prose.stdout);
  assert.equal(proseData.ok, true);
  assert.ok(proseData.docBytes.length > plainData.docBytes.length, '--agent-prose must count skill/rule prose files');
  assert.ok(proseData.totalBytes > plainData.totalBytes);
  assert.ok(proseData.docBytes.some((e) => e.file === 'skills/kelin-mode/SKILL.md'));
  assert.ok(proseData.docBytes.some((e) => e.file === 'rules/AGENTS.md'));
});
