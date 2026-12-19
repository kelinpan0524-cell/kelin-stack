import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const repo = path.resolve(import.meta.dirname, '..');
const syncScript = path.join(repo, 'dev', 'docs', 'sync-openai-yaml.mjs');
const offlineScript = path.join(repo, 'dev', 'verify-stack', 'scripts', 'offline-check.mjs');

const runNode = (script, args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

async function buildMinimalRepo() {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-vis-'));
  const ver = '0.32.0';
  await mkdir(path.join(dir, '.zcode-plugin'), { recursive: true });
  await writeFile(path.join(dir, '.zcode-plugin', 'plugin.json'), JSON.stringify({ name: 'kelin-stack', version: ver }));

  const coreSkills = ['kelin-mode', 'kelin-verify', 'kelin-review', 'kelin-ship'];
  for (const name of coreSkills) {
    await mkdir(path.join(dir, 'skills', name), { recursive: true });
    await writeFile(
      path.join(dir, 'skills', name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: Core entry ${name}\n---\n\n# ${name}\n`,
    );
  }

  for (const name of ['kelin-plan', 'kelin-guard']) {
    await mkdir(path.join(dir, 'skills', name, 'agents'), { recursive: true });
    await writeFile(
      path.join(dir, 'skills', name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: Silent skill ${name}\ndisable-model-invocation: true\n---\n\n# ${name}\n`,
    );
    await writeFile(
      path.join(dir, 'skills', name, 'agents', 'openai.yaml'),
      'policy:\n  allow_implicit_invocation: false\n',
    );
  }

  const rolesDir = path.join(dir, 'skills', 'kelin-mode', 'roles');
  await mkdir(rolesDir, { recursive: true });
  for (const role of ['worker', 'reviewer', 'verifier']) {
    await writeFile(
      path.join(rolesDir, `${role}.md`),
      `---\nname: Kelin ${role}\ndescription: Role ${role}\n---\n\n# ${role}\n\nFollow rules.\n`,
    );
  }

  const featuresDir = path.join(dir, 'dev', 'verify-stack', 'features');
  await mkdir(featuresDir, { recursive: true });
  await writeFile(
    path.join(featuresDir, 'registry.json'),
    JSON.stringify({
      skills: 'skills',
      agents: 'agents',
      manifests: ['.zcode-plugin/plugin.json'],
      assets: [],
      hooks: [],
      setup: [],
      tools: [],
      nonRuntime: [],
    }),
  );
  await writeFile(path.join(featuresDir, 'recipes.json'), JSON.stringify({}));
  return dir;
}

test('real repository passes visibility and offline checks with 4 visible and 27 silent skills', () => {
  const syncRes = runNode(syncScript, ['--root', repo, '--check']);
  assert.equal(syncRes.status, 0, syncRes.stdout + syncRes.stderr);
  const syncData = JSON.parse(syncRes.stdout);
  assert.equal(syncData.ok, true);
  assert.deepEqual(syncData.visible, ['kelin-mode', 'kelin-review', 'kelin-ship', 'kelin-verify']);
  assert.equal(syncData.silent, 27);
  assert.deepEqual(syncData.problems, []);

  const offlineRes = runNode(offlineScript, ['--root', repo]);
  assert.equal(offlineRes.status, 0, offlineRes.stdout + offlineRes.stderr);
  const offlineData = JSON.parse(offlineRes.stdout);
  assert.equal(offlineData.ok, true);
  assert.equal(offlineData.skills, 31);
  assert.deepEqual(offlineData.problems, []);
});

test('enforces core description <=80 chars, no core disable flag, and removes stray core openai.yaml', async () => {
  const dir = await buildMinimalRepo();
  try {
    assert.equal(runNode(syncScript, ['--root', dir, '--check']).status, 0);
    assert.equal(runNode(offlineScript, ['--root', dir]).status, 0);

    const modeFile = path.join(dir, 'skills', 'kelin-mode', 'SKILL.md');
    await writeFile(modeFile, `---\nname: kelin-mode\ndescription: ${'a'.repeat(81)}\n---\n\n# mode\n`);
    const tooLong = runNode(syncScript, ['--root', dir, '--check']);
    assert.equal(tooLong.status, 1);
    assert.match(tooLong.stdout, /exceeds 80/);
    assert.equal(runNode(offlineScript, ['--root', dir]).status, 1);

    await writeFile(modeFile, '---\nname: kelin-mode\ndescription: Short core desc\ndisable-model-invocation: true\n---\n\n# mode\n');
    const coreHidden = runNode(syncScript, ['--root', dir, '--check']);
    assert.equal(coreHidden.status, 1);
    assert.match(coreHidden.stdout, /core skill must not set disable-model-invocation/);

    await writeFile(modeFile, '---\nname: kelin-mode\ndescription: Short core desc\n---\n\n# mode\n');
    const strayYaml = path.join(dir, 'skills', 'kelin-mode', 'agents', 'openai.yaml');
    await mkdir(path.dirname(strayYaml), { recursive: true });
    await writeFile(strayYaml, 'policy:\n  allow_implicit_invocation: false\n');
    const strayCheck = runNode(syncScript, ['--root', dir, '--check']);
    assert.equal(strayCheck.status, 1);
    assert.match(strayCheck.stdout, /core skill must not have agents\/openai\.yaml/);

    const cleaned = runNode(syncScript, ['--root', dir]);
    assert.equal(cleaned.status, 0, cleaned.stdout + cleaned.stderr);
    assert.equal(existsSync(strayYaml), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('rejects quoted "true", single-quoted \'true\', false, and missing disable-model-invocation on silent skills', async () => {
  const dir = await buildMinimalRepo();
  try {
    const planFile = path.join(dir, 'skills', 'kelin-plan', 'SKILL.md');

    for (const badLine of [
      'disable-model-invocation: "true"',
      "disable-model-invocation: 'true'",
      'disable-model-invocation: false',
    ]) {
      await writeFile(planFile, `---\nname: kelin-plan\ndescription: Silent\n${badLine}\n---\n\n# plan\n`);
      const syncFail = runNode(syncScript, ['--root', dir, '--check']);
      assert.equal(syncFail.status, 1, `expected reject for ${badLine}`);
      assert.match(syncFail.stdout, /must be bare boolean true/);
      const offlineFail = runNode(offlineScript, ['--root', dir]);
      assert.equal(offlineFail.status, 1, `offline-check must reject ${badLine}`);
      assert.match(offlineFail.stdout, /must be bare boolean true/);
    }

    await writeFile(planFile, '---\nname: kelin-plan\ndescription: Silent\n---\n\n# plan\n');
    const missingFail = runNode(syncScript, ['--root', dir, '--check']);
    assert.equal(missingFail.status, 1);
    assert.match(missingFail.stdout, /missing bare boolean disable-model-invocation: true/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('generates missing agents/openai.yaml and detects drift', async () => {
  const dir = await buildMinimalRepo();
  try {
    const yamlPath = path.join(dir, 'skills', 'kelin-guard', 'agents', 'openai.yaml');
    await rm(yamlPath);
    const missing = runNode(syncScript, ['--root', dir, '--check']);
    assert.equal(missing.status, 1);
    assert.match(missing.stdout, /missing agents\/openai\.yaml/);

    const generated = runNode(syncScript, ['--root', dir]);
    assert.equal(generated.status, 0, generated.stdout + generated.stderr);
    assert.equal(readFileSync(yamlPath, 'utf8'), 'policy:\n  allow_implicit_invocation: false\n');
    assert.equal(runNode(syncScript, ['--root', dir, '--check']).status, 0);

    await writeFile(yamlPath, 'policy:\n  allow_implicit_invocation: true\n');
    const drifted = runNode(syncScript, ['--root', dir, '--check']);
    assert.equal(drifted.status, 1);
    assert.match(drifted.stdout, /drift in agents\/openai\.yaml/);
    const offlineDrift = runNode(offlineScript, ['--root', dir]);
    assert.equal(offlineDrift.status, 1);
    assert.match(offlineDrift.stdout, /drift in agents\/openai\.yaml/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('offline-check rejects root agents/ directory, missing role cards, and hardcoded model slugs', async () => {
  const dir = await buildMinimalRepo();
  try {
    await mkdir(path.join(dir, 'agents'), { recursive: true });
    await writeFile(path.join(dir, 'agents', 'kelin-worker.md'), '---\nname: w\ndescription: d\n---\n\nbody\n');
    const rootAgents = runNode(offlineScript, ['--root', dir]);
    assert.equal(rootAgents.status, 1);
    assert.match(rootAgents.stdout, /root agents directory must not exist/);
    await rm(path.join(dir, 'agents'), { recursive: true, force: true });

    const workerFile = path.join(dir, 'skills', 'kelin-mode', 'roles', 'worker.md');
    const origWorker = readFileSync(workerFile, 'utf8');

    await writeFile(workerFile, '---\nname: Kelin Worker\ndescription: Role worker\nmodel: sonnet\n---\n\n# worker\n');
    const fmModel = runNode(offlineScript, ['--root', dir]);
    assert.equal(fmModel.status, 1);
    assert.match(fmModel.stdout, /hardcoded frontmatter model/);

    await writeFile(workerFile, '---\nname: Kelin Worker\ndescription: Role worker\n---\n\nUse gpt-6.3-astra only.\n');
    const bodyModel = runNode(offlineScript, ['--root', dir]);
    assert.equal(bodyModel.status, 1);
    assert.match(bodyModel.stdout, /hardcoded model slug/);

    await rm(workerFile);
    const missingRole = runNode(offlineScript, ['--root', dir]);
    assert.equal(missingRole.status, 1);
    assert.match(missingRole.stdout, /missing role card/);

    await writeFile(workerFile, origWorker);
    assert.equal(runNode(offlineScript, ['--root', dir]).status, 0);

    // Non-kelin- prefixed skill directory is rejected
    await mkdir(path.join(dir, 'skills', 'custom-foo', 'agents'), { recursive: true });
    await writeFile(path.join(dir, 'skills', 'custom-foo', 'SKILL.md'), '---\nname: custom-foo\ndescription: Bad prefix\ndisable-model-invocation: true\n---\n\n# bad\n');
    await writeFile(path.join(dir, 'skills', 'custom-foo', 'agents', 'openai.yaml'), 'policy:\n  allow_implicit_invocation: false\n');
    const badPrefix = runNode(offlineScript, ['--root', dir]);
    assert.equal(badPrefix.status, 1);
    assert.match(badPrefix.stdout, /kelin- slug/);
    await rm(path.join(dir, 'skills', 'custom-foo'), { recursive: true, force: true });

    // .codebuddy-plugin/marketplace.json dual-version drift is rejected
    const { chmod } = await import('node:fs/promises');
    await mkdir(path.join(dir, '.codebuddy-plugin'), { recursive: true });
    await mkdir(path.join(dir, 'hooks'), { recursive: true });
    await writeFile(path.join(dir, 'hooks', 'run-node.sh'), '#!/bin/sh\nexec node "$@"\n');
    await chmod(path.join(dir, 'hooks', 'run-node.sh'), 0o755);
    await writeFile(path.join(dir, 'hooks', 'workbuddy-hooks.json'), JSON.stringify({
      hooks: {
        SessionStart: [{ hooks: [{ type: 'command', command: '${CODEBUDDY_PLUGIN_ROOT}/hooks/run-node.sh' }] }],
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '${CODEBUDDY_PLUGIN_ROOT}/hooks/run-node.sh' }] }],
      },
    }));
    await writeFile(path.join(dir, '.codebuddy-plugin', 'plugin.json'), JSON.stringify({ name: 'kelin-stack', version: '0.32.0' }));
    await writeFile(
      path.join(dir, '.codebuddy-plugin', 'marketplace.json'),
      JSON.stringify({ name: 'kelin-stack-market', metadata: { version: '0.32.0' }, plugins: [{ name: 'kelin-stack', version: '0.31.0' }] }),
    );
    const badMarket = runNode(offlineScript, ['--root', dir]);
    assert.equal(badMarket.status, 1);
    assert.match(badMarket.stdout, /plugin version 0\.31\.0 disagrees/);

    await writeFile(
      path.join(dir, '.codebuddy-plugin', 'marketplace.json'),
      JSON.stringify({ name: 'kelin-stack-market', metadata: { version: '0.30.0' }, plugins: [{ name: 'kelin-stack', version: '0.32.0' }] }),
    );
    const badMeta = runNode(offlineScript, ['--root', dir]);
    assert.equal(badMeta.status, 1);
    assert.match(badMeta.stdout, /metadata\.version 0\.30\.0 disagrees/);

    await writeFile(
      path.join(dir, '.codebuddy-plugin', 'marketplace.json'),
      JSON.stringify({ name: 'kelin-stack-market', metadata: { version: '0.32.0' }, plugins: [{ name: 'kelin-stack', version: '0.32.0' }] }),
    );
    assert.equal(runNode(offlineScript, ['--root', dir]).status, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
