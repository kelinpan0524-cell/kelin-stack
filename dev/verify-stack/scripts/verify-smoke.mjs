import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseFrontmatter, validateRegistry } from './core.mjs';
import { nowIso, readJson, writeJson } from './io.mjs';

const REGISTRY = path.join(import.meta.dirname, '..', 'features', 'registry.json');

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

    const offline = spawnSync(process.execPath, [path.join(pluginRoot, 'dev', 'verify-stack', 'scripts', 'offline-check.mjs')], { encoding: 'utf8', env: baseEnv });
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
      const instOk = dry.status === 0 && inst.status === 0 && uninst.status === 0 && !existsSync(installedPlugin);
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
        self.skills, self.tools, self.hooks, self.commands = {}, {}, {}, {}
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
          out.skillCount === 31 &&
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
      const registry = validateRegistry(await readJson(REGISTRY));
      const coreSkills = ['kelin-mode', 'kelin-verify', 'kelin-review', 'kelin-ship'];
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
