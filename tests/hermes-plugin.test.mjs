import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { classify, validateRegistry } from '../dev/verify-stack/scripts/core.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const installer = path.join(repo, 'install.sh');
const preToolHook = path.join(repo, 'hooks', 'pre-tool-use.mjs');
const freezeScript = path.join(repo, 'skills', 'kelin-safety', 'scripts', 'freeze.mjs');
const releaseScript = path.join(repo, 'skills', 'kelin-release', 'scripts', 'release.mjs');
const modeScript = path.join(repo, 'skills', 'kelin-mode', 'scripts', 'mode.mjs');
const prefsScript = path.join(repo, 'skills', 'kelin-mode', 'scripts', 'prefs.mjs');
const ensureWorkflowScript = path.join(repo, 'skills', 'kelin-agents', 'scripts', 'ensure-workflow.mjs');

const initGitRepo = (dir) => {
  const git = (args) => {
    const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  };
  git(['init', '-q']);
  git(['config', 'user.email', 'test@example.invalid']);
  git(['config', 'user.name', 'Test']);
  return git;
};

test('Hermes native manifest parity, required assets, registry classify, and release plan are consistent', () => {
  const hermesYaml = readFileSync(path.join(repo, '.hermes-plugin', 'plugin.yaml'), 'utf8');
  const agy = JSON.parse(readFileSync(path.join(repo, '.antigravity-plugin', 'plugin.json'), 'utf8'));
  const wb = JSON.parse(readFileSync(path.join(repo, '.codebuddy-plugin', 'plugin.json'), 'utf8'));
  const zcode = JSON.parse(readFileSync(path.join(repo, '.zcode-plugin', 'plugin.json'), 'utf8'));
  const claude = JSON.parse(readFileSync(path.join(repo, '.claude-plugin', 'plugin.json'), 'utf8'));

  const nameMatch = /^name:\s*([A-Za-z0-9._-]+)\s*$/m.exec(hermesYaml);
  const verMatch = /^version:\s*([0-9]+\.[0-9]+\.[0-9]+)\s*$/m.exec(hermesYaml);
  assert.equal(nameMatch?.[1], 'kelin-stack');
  assert.equal(verMatch?.[1], agy.version);
  assert.equal(verMatch?.[1], wb.version);
  assert.equal(verMatch?.[1], zcode.version);
  assert.equal(verMatch?.[1], claude.version);

  for (const file of ['__init__.py', 'kelin_runtime.py', 'kelin_tools.py', 'kelin_hooks.py', 'kelin_slash.py']) {
    assert.ok(existsSync(path.join(repo, '.hermes-plugin', file)), `missing .hermes-plugin/${file}`);
  }

  assert.doesNotMatch(hermesYaml, /\b41\b/, 'plugin.yaml must not keep stale 41 count');
  const registry = validateRegistry(JSON.parse(readFileSync(path.join(repo, 'dev', 'verify-stack', 'features', 'registry.json'), 'utf8')));
  assert.deepEqual(classify({ paths: ['.hermes-plugin/plugin.yaml', '.hermes-plugin/__init__.py'], registry }).features, ['zcode:tools']);
  assert.deepEqual(
    classify({ paths: ['skills/kelin-mode/scripts/install-hermes.mjs'], registry }).features,
    ['zcode:skill-invocation:kelin-mode', 'zcode:tools'],
  );

  const relPlan = spawnSync(process.execPath, [releaseScript, '--root', repo, '--bump', 'patch'], { encoding: 'utf8' });
  assert.equal(relPlan.status, 0, relPlan.stderr);
  const plan = JSON.parse(relPlan.stdout);
  assert.ok(plan.manifests.includes('.hermes-plugin/plugin.yaml'), 'release.mjs must track .hermes-plugin/plugin.yaml');
});

test('pre-tool-use.mjs --host hermes enforces safety modes and freeze for terminal/write_file/patch', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-hermes-ptu-'));
  try {
    await mkdir(path.join(dir, 'src'), { recursive: true });
    await mkdir(path.join(dir, 'docs'), { recursive: true });

    const runPtu = (payload, mode = 'strict') => {
      const res = spawnSync(process.execPath, [preToolHook, '--host', 'hermes'], {
        encoding: 'utf8',
        input: JSON.stringify(payload),
        env: {
          ...process.env,
          KELIN_SAFETY: mode,
          ZCODE_PROJECT_DIR: '/should-be-ignored-for-hermes',
          CODEBUDDY_PROJECT_DIR: '/should-be-ignored-for-hermes',
        },
      });
      assert.equal(res.status, 0, res.stderr);
      return JSON.parse(res.stdout);
    };

    assert.equal(runPtu({ tool_name: 'terminal', tool_input: { command: 'rm -rf /' }, cwd: dir }, 'off').decision, 'allow');
    assert.equal(runPtu({ tool_name: 'terminal', tool_input: { command: 'rm -rf /' }, cwd: dir }, 'strict').decision, 'deny');
    assert.equal(runPtu({ tool_name: 'terminal', tool_input: { command: 'rm -rf ./tmp-data' }, cwd: dir }, 'strict').decision, 'ask');
    assert.equal(runPtu({ tool_name: 'terminal', tool_input: { command: 'rm -rf ./tmp-data' }, cwd: dir }, 'relaxed').decision, 'allow');
    assert.equal(runPtu({ tool_name: 'terminal', tool_input: { command: 'ls' }, cwd: dir }, 'strict').decision, 'allow');

    const freezeRes = spawnSync(process.execPath, [freezeScript, 'set', 'src', '--root', dir], { encoding: 'utf8' });
    assert.equal(freezeRes.status, 0, freezeRes.stderr);

    assert.equal(
      runPtu({ tool_name: 'write_file', tool_input: { path: path.join(dir, 'docs', 'out.md') }, cwd: dir }, 'strict').decision,
      'deny',
    );
    assert.equal(
      runPtu({ tool_name: 'write_file', tool_input: { path: path.join(dir, 'src', 'ok.js') }, cwd: dir }, 'strict').decision,
      'allow',
    );
    assert.equal(
      runPtu({ tool_name: 'patch', tool_input: { path: path.join(dir, 'docs', 'out.md') }, cwd: dir }, 'strict').decision,
      'deny',
    );
    assert.equal(
      runPtu(
        { tool_name: 'patch', tool_input: { patch: `*** Begin Patch\n*** Update File: ${path.join(dir, 'docs', 'v4a.md')}\n*** End Patch` }, cwd: dir },
        'strict',
      ).decision,
      'deny',
    );
    assert.equal(
      runPtu(
        { tool_name: 'patch', tool_input: { path: path.join(dir, 'src', 'ok.js'), patch: `*** Begin Patch\n*** Update File: ${path.join(dir, 'docs', 'v4a.md')}\n*** End Patch` }, cwd: dir },
        'strict',
      ).decision,
      'deny',
    );
    assert.equal(
      runPtu(
        {
          tool_name: 'patch',
          tool_input: {
            patch: `*** Begin Patch\n*** Add File: ${path.join(dir, 'src', 'new.js')}\n*** Move File: ${path.join(dir, 'src', 'a.js')} -> ${path.join(dir, 'docs', 'moved.js')}\n*** End Patch`,
          },
          cwd: dir,
        },
        'strict',
      ).decision,
      'deny',
    );
    const linkInDocsToSrc = path.join(dir, 'docs', 'link-to-src.js');
    await writeFile(path.join(dir, 'src', 'real.js'), 'export const r = 1;\n');
    await symlink(path.join(dir, 'src', 'real.js'), linkInDocsToSrc);
    assert.equal(
      runPtu(
        {
          tool_name: 'patch',
          tool_input: {
            patch: `*** Begin Patch\n*** Move File: ${linkInDocsToSrc} -> ${path.join(dir, 'src', 'moved-link.js')}\n*** End Patch`,
          },
          cwd: dir,
        },
        'strict',
      ).decision,
      'deny',
    );
    assert.equal(
      runPtu(
        { tool_name: 'terminal', tool_input: { command: 'echo x > ../docs/escape.txt', workdir: path.join(dir, 'src') }, cwd: dir },
        'strict',
      ).decision,
      'deny',
    );
    assert.equal(
      runPtu(
        { tool_name: 'terminal', tool_input: { command: `echo x > ${path.join(dir, 'docs', 'from-outside.txt')}`, workdir: tmpdir() }, cwd: tmpdir() },
        'strict',
      ).decision,
      'deny',
    );
    const outsideSymDir = await mkdtemp(path.join(tmpdir(), 'kelin-hermes-outsym-'));
    try {
      const outsideLinkToDocs = path.join(outsideSymDir, 'link-to-docs');
      await symlink(path.join(dir, 'docs'), outsideLinkToDocs);
      assert.equal(
        runPtu(
          { tool_name: 'terminal', tool_input: { command: `echo x > ${path.join(outsideLinkToDocs, 'via-sym.txt')}`, workdir: outsideSymDir }, cwd: outsideSymDir },
          'strict',
        ).decision,
        'deny',
      );
      assert.equal(
        runPtu(
          { tool_name: 'terminal', tool_input: { command: `cd "${dir}" && echo x > docs/after-cd.txt`, workdir: outsideSymDir }, cwd: outsideSymDir },
          'strict',
        ).decision,
        'deny',
      );
      // Chained cd into parent then repo, and parent cd + relative redirect into repo/docs
      const dirParent = path.dirname(dir);
      const dirBase = path.basename(dir);
      assert.equal(
        runPtu(
          { tool_name: 'terminal', tool_input: { command: `cd "${dirParent}" && cd "${dirBase}" && echo x > docs/chained-cd.txt`, workdir: outsideSymDir }, cwd: outsideSymDir },
          'strict',
        ).decision,
        'deny',
      );
      assert.equal(
        runPtu(
          { tool_name: 'terminal', tool_input: { command: `cd "${dirParent}" && echo x > "${dirBase}/docs/parent-rel.txt"`, workdir: outsideSymDir }, cwd: outsideSymDir },
          'strict',
        ).decision,
        'deny',
      );
      // Command substitution $(cd /repo && ... 2> docs/test.log) started from outside must deny
      assert.equal(
        runPtu(
          { tool_name: 'terminal', tool_input: { command: `output=$(cd "${dir}" && echo err 2> docs/test.log)`, workdir: outsideSymDir }, cwd: outsideSymDir },
          'strict',
        ).decision,
        'deny',
      );
      assert.equal(
        runPtu(
          { tool_name: 'terminal', tool_input: { command: `output=$(cd "${dirParent}" && cd "${dirBase}" && echo err > docs/test2.log)`, workdir: outsideSymDir }, cwd: outsideSymDir },
          'strict',
        ).decision,
        'deny',
      );
      assert.equal(
        runPtu(
          { tool_name: 'terminal', tool_input: { command: `output=$(cd "${outsideSymDir}" && echo ok > ok-sub.log)`, workdir: outsideSymDir }, cwd: outsideSymDir },
          'strict',
        ).decision,
        'allow',
      );
      // Deleting a leaf symlink (pointing outside) via an outside dir symlink to frozen docs/ must still hit freeze root and deny
      const outsideTargetFile = path.join(outsideSymDir, 'target-outside.md');
      await writeFile(outsideTargetFile, 'outside\n');
      const docsLeafToOutside = path.join(dir, 'docs', 'leaf-to-outside.md');
      await symlink(outsideTargetFile, docsLeafToOutside);
      assert.equal(
        runPtu(
          {
            tool_name: 'patch',
            tool_input: { patch: `*** Begin Patch\n*** Delete File: ${path.join(outsideLinkToDocs, 'leaf-to-outside.md')}\n*** End Patch` },
            cwd: outsideSymDir,
          },
          'strict',
        ).decision,
        'deny',
      );
      assert.equal(
        runPtu(
          { tool_name: 'terminal', tool_input: { command: `cd "${outsideSymDir}" && echo x > ok-unfrozen.txt`, workdir: outsideSymDir }, cwd: outsideSymDir },
          'strict',
        ).decision,
        'allow',
      );
    } finally {
      await rm(outsideSymDir, { recursive: true, force: true });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Installed Hermes plugin exposes 4 core skills, 4 tools, 2 hooks, /kelin, and enforces pre_verify + safety end-to-end', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'kelin-hermes-e2e-'));
  try {
    const fakeHome = path.join(base, 'home');
    const hermesHome = path.join(fakeHome, '.hermes');
    const ws = path.join(base, 'demo-repo');
    const plainRepo = path.join(base, 'plain-repo');
    await mkdir(fakeHome, { recursive: true });
    await mkdir(path.join(ws, 'src'), { recursive: true });
    await mkdir(path.join(ws, 'docs'), { recursive: true });
    await mkdir(plainRepo, { recursive: true });

    const gitWs = initGitRepo(ws);
    await writeFile(path.join(ws, 'src', 'app.js'), 'export const x = 1;\n');
    await writeFile(path.join(ws, 'docs', 'note.md'), 'hello\n');
    gitWs(['add', '-A']);
    gitWs(['commit', '-qm', 'init']);
    gitWs(['checkout', '-qb', 'feat/demo']);

    const gitPlain = initGitRepo(plainRepo);
    await writeFile(path.join(plainRepo, 'README.md'), 'plain\n');
    gitPlain(['add', '-A']);
    gitPlain(['commit', '-qm', 'init']);

    const env = { ...process.env, HOME: fakeHome, HERMES_HOME: hermesHome };
    const inst = spawnSync('bash', [installer, '--host', 'hermes', '--scope', 'user'], { encoding: 'utf8', env });
    assert.equal(inst.status, 0, `${inst.stdout}\n${inst.stderr}`);

    const installedDir = path.join(hermesHome, 'plugins', 'kelin-stack');
    assert.ok(existsSync(path.join(installedDir, 'plugin.yaml')));
    assert.ok(existsSync(path.join(installedDir, '__init__.py')));
    assert.ok(!existsSync(path.join(installedDir, '.git')), 'installed plugin must exclude .git');
    assert.ok(!existsSync(path.join(installedDir, 'skills', 'kelin-delegate', 'tests')), 'installed plugin must exclude tests/');
    assert.ok(!existsSync(path.join(installedDir, 'dev')), 'installed plugin must exclude dev/');
    assert.ok(!existsSync(path.join(hermesHome, 'config.yaml')), 'installer must not create/modify config.yaml');

    if (spawnSync('which', ['hermes'], { encoding: 'utf8' }).status === 0) {
      const doc = spawnSync('hermes', ['plugins', 'doctor', installedDir, '--ci'], { encoding: 'utf8', env });
      assert.equal(doc.status, 0, `hermes plugins doctor failed:\n${doc.stdout}\n${doc.stderr}`);
    }

    const freezeRes = spawnSync(process.execPath, [freezeScript, 'set', 'src', '--root', ws], { encoding: 'utf8' });
    assert.equal(freezeRes.status, 0, freezeRes.stderr);

    const nonGitProj = path.join(base, 'nongit-proj');
    await mkdir(path.join(nonGitProj, 'src'), { recursive: true });
    await mkdir(path.join(nonGitProj, 'docs'), { recursive: true });
    const ngFreeze = spawnSync(process.execPath, [freezeScript, 'set', 'src', '--root', nonGitProj], { encoding: 'utf8' });
    assert.equal(ngFreeze.status, 0, ngFreeze.stderr);

    const outsideEscape = path.join(base, 'outside-escape.txt');
    await writeFile(outsideEscape, 'outside\n');
    await symlink(outsideEscape, path.join(ws, 'src', 'escape-link.txt'));

    const pyScript = `
import importlib.util, json, os, pathlib, sys

plugin_dir = pathlib.Path(sys.argv[1])
ws = pathlib.Path(sys.argv[2])
plain = pathlib.Path(sys.argv[3])
nongit = pathlib.Path(sys.argv[4])

spec = importlib.util.spec_from_file_location("ks_hermes_e2e", plugin_dir / "__init__.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

class FakeCtx:
    def __init__(self):
        self.skills = {}
        self.tools = {}
        self.hooks = {}
        self.commands = {}
    def register_skill(self, name, path, description=""):
        self.skills[name] = (str(path), description)
    def register_tool(self, name, toolset, schema, handler, **kw):
        self.tools[name] = {"toolset": toolset, "schema": schema, "handler": handler}
    def register_hook(self, name, cb):
        self.hooks[name] = cb
    def register_command(self, name, cb, **kw):
        self.commands[name] = cb

ctx = FakeCtx()
mod.register(ctx)

assert sorted(ctx.skills) == ["kelin-mode", "kelin-review", "kelin-ship", "kelin-verify"], ctx.skills
for sname, (spath, sdesc) in ctx.skills.items():
    assert pathlib.Path(spath).is_file(), spath
    assert len(sdesc) <= 60, (sname, len(sdesc))
assert sorted(ctx.tools) == ["kelin_gate", "kelin_mode", "kelin_skill", "kelin_verify"]
assert sorted(ctx.hooks) == ["pre_tool_call", "pre_verify"]
assert "kelin" in ctx.commands

# 1. kelin_skill on-demand loader + traversal guard
skill_list = json.loads(ctx.tools["kelin_skill"]["handler"]({"action": "list"}))
assert skill_list["ok"] and skill_list["count"] == 36, skill_list
for tname, tinfo in ctx.tools.items():
    assert "41" not in json.dumps(tinfo["schema"]), f"stale 41 in {tname}"
# Installed plugin lacks dev/health.mjs -> health returns STACK_ONLY
health_inst = json.loads(ctx.tools["kelin_gate"]["handler"]({"action": "health", "root": str(ws)}))
assert not health_inst["ok"] and health_inst.get("action") == "health" and health_inst.get("status") == "STACK_ONLY", health_inst
plan_view = json.loads(ctx.tools["kelin_skill"]["handler"]({"action": "view", "name": "kelin-plan"}))
assert plan_view["ok"] and pathlib.Path(plan_view["skill_dir"]).is_dir() and "kelin-plan" in plan_view["content"]
ref_view = json.loads(ctx.tools["kelin_skill"]["handler"]({"action": "view", "name": "kelin-mode", "reference": "playbooks.md"}))
assert ref_view["ok"] and "investigate" in ref_view["content"]
bad_skill = json.loads(ctx.tools["kelin_skill"]["handler"]({"action": "view", "name": "../etc"}))
assert not bad_skill["ok"]
bad_ref = json.loads(ctx.tools["kelin_skill"]["handler"]({"action": "view", "name": "kelin-mode", "reference": "../SKILL.md"}))
assert not bad_ref["ok"]

# 2. kelin_mode route/init/status/budget
route = json.loads(ctx.tools["kelin_mode"]["handler"]({"action": "route", "root": str(ws), "task": "修复报价提交 500 报错"}))
assert route["ok"] and route["mode"] == "fix", route
init = json.loads(ctx.tools["kelin_mode"]["handler"]({"action": "init", "root": str(ws), "mode": "light"}))
assert init["ok"] and init["phase"] == "intake", init
budget = json.loads(ctx.tools["kelin_mode"]["handler"]({"action": "budget"}))
assert budget["exit_code"] == 0 and isinstance(budget.get("ok"), bool) and 0 <= budget["maxAgents"] <= 2, budget

# 3. pre_tool_call safety + freeze + decoupled KELIN_WORKFLOW_GATE + invalid mode fail-closed
pre_tool = ctx.hooks["pre_tool_call"]
os.environ["KELIN_SAFETY"] = "off"
os.environ.pop("KELIN_WORKFLOW_GATE", None)
assert pre_tool(tool_name="terminal", args={"command": "rm -rf /", "workdir": str(ws)}) is None
# Default KELIN_WORKFLOW_GATE=on blocks source edits (both targeted and empty-target) even with safety off.
pending_write = pre_tool(tool_name="write_file", args={"path": str(ws / "src/app.js")})
assert pending_write and pending_write["action"] == "block", pending_write
os.environ["TERMINAL_CWD"] = str(ws)
try:
    pending_empty = pre_tool(tool_name="write_file", args={})
    assert pending_empty and pending_empty["action"] == "block", pending_empty
    os.environ["KELIN_WORKFLOW_GATE"] = "bogus-gate"
    invalid_empty = pre_tool(tool_name="write_file", args={})
    assert invalid_empty and invalid_empty["action"] == "block", invalid_empty
    os.environ["KELIN_WORKFLOW_GATE"] = "off"
    assert pre_tool(tool_name="write_file", args={}) is None
    os.environ["KELIN_SAFETY"] = "strict"
    frz_empty = pre_tool(tool_name="write_file", args={})
    assert frz_empty and frz_empty["action"] == "block", frz_empty
finally:
    os.environ.pop("TERMINAL_CWD", None)
    os.environ.pop("KELIN_WORKFLOW_GATE", None)
    os.environ["KELIN_SAFETY"] = "off"
assert pre_tool(tool_name="write_file", args={"path": str(ws / ".kelin/plan.md")}) is None
# Invalid KELIN_WORKFLOW_GATE fails closed to on.
os.environ["KELIN_WORKFLOW_GATE"] = "bogus-gate"
invalid_gate_write = pre_tool(tool_name="write_file", args={"path": str(ws / "src/app.js")})
assert invalid_gate_write and invalid_gate_write["action"] == "block", invalid_gate_write
# Explicit KELIN_WORKFLOW_GATE=off skips workflow write-gate without weakening freeze when KELIN_SAFETY=strict.
os.environ["KELIN_WORKFLOW_GATE"] = "off"
assert pre_tool(tool_name="write_file", args={"path": str(ws / "src/app.js")}) is None
os.environ["KELIN_SAFETY"] = "strict"
assert pre_tool(tool_name="write_file", args={"path": str(ws / "src/app.js")}) is None
frz_gate_off = pre_tool(tool_name="write_file", args={"path": str(ws / "docs/note.md")})
assert frz_gate_off and frz_gate_off["action"] == "block", frz_gate_off
os.environ.pop("KELIN_WORKFLOW_GATE", None)
os.environ["KELIN_SAFETY"] = "off"
import hashlib
plan_body = "test plan"
(ws / ".kelin/plan.md").write_text(plan_body)
(ws / ".kelin/plan-gate.json").write_text(json.dumps({
    "planHash": hashlib.sha256(plan_body.encode()).hexdigest(), "decisions": [],
    "lenses": [{"name": n, "summary": "checked", "reviewer": "codex", "verdict": "approved", "findings": []}
               for n in ("product","engineering")]}))
(ws / ".kelin/state.json").write_text(json.dumps({"phase": "build", "mode": "light", "history": []}))

os.environ["KELIN_SAFETY"] = "bogus-mode"
blk_invalid = pre_tool(tool_name="terminal", args={"command": "rm -rf /", "workdir": str(ws)})
assert blk_invalid and blk_invalid["action"] == "block", blk_invalid
os.environ["KELIN_SAFETY"] = "strict"
assert pre_tool(tool_name="read_file", args={"path": str(ws / "docs/note.md")}) is None
blk = pre_tool(tool_name="terminal", args={"command": "rm -rf /", "workdir": str(ws)})
assert blk and blk["action"] == "block", blk
apr = pre_tool(tool_name="terminal", args={"command": "rm -rf ./old-build", "workdir": str(ws)})
assert apr and apr["action"] == "approve", apr
assert pre_tool(tool_name="terminal", args={"command": "ls", "workdir": str(ws)}) is None
frz_write = pre_tool(tool_name="write_file", args={"path": str(ws / "docs/note.md")})
assert frz_write and frz_write["action"] == "block", frz_write
assert pre_tool(tool_name="write_file", args={"path": str(ws / "src/app.js")}) is None
frz_sub_redir = pre_tool(tool_name="terminal", args={"command": "echo x > ../docs/escape.txt", "workdir": str(ws / "src")})
assert frz_sub_redir and frz_sub_redir["action"] == "block", frz_sub_redir
# Symlink inside frozen src pointing outside must still hit freeze root and block
frz_sym = pre_tool(tool_name="write_file", args={"path": str(ws / "src/escape-link.txt")})
assert frz_sym and frz_sym["action"] == "block", frz_sym
# Non-git directory freeze guard (write_file + terminal workdir)
ng_write = pre_tool(tool_name="write_file", args={"path": str(nongit / "docs/out.md")})
assert ng_write and ng_write["action"] == "block", ng_write
ng_term = pre_tool(tool_name="terminal", args={"command": "echo x > ../docs/out.md", "workdir": str(nongit / "src")})
assert ng_term and ng_term["action"] == "block", ng_term
# Multi-file V4A patch (unfrozen first + frozen second) & path+patch coexistence must block
multi_patch = f"*** Begin Patch\\n*** Update File: {plain / 'README.md'}\\n*** Update File: {ws / 'docs/note.md'}\\n*** End Patch"
frz_multi = pre_tool(tool_name="patch", args={"patch": multi_patch})
assert frz_multi and frz_multi["action"] == "block", frz_multi
coexist_patch = f"*** Begin Patch\\n*** Update File: {ws / 'docs/note.md'}\\n*** End Patch"
frz_coexist = pre_tool(tool_name="patch", args={"path": str(ws / "src/app.js"), "patch": coexist_patch})
assert frz_coexist and frz_coexist["action"] == "block", frz_coexist
# Hermes Move File: src -> dst (both source and destination checked)
move_patch = f"*** Begin Patch\\n*** Add File: {ws / 'src/ok.js'}\\n*** Move File: {ws / 'src/app.js'} -> {ws / 'docs/escaped.js'}\\n*** End Patch"
frz_move = pre_tool(tool_name="patch", args={"patch": move_patch})
assert frz_move and frz_move["action"] == "block", frz_move
# Redirect from outside frozen repo into frozen repo must block
frz_from_outside = pre_tool(tool_name="terminal", args={"command": f"echo x > {ws / 'docs/from-outside.md'}", "workdir": str(plain)})
assert frz_from_outside and frz_from_outside["action"] == "block", frz_from_outside
# Relative path resolves against Hermes gateway scope_terminal_cwd() and TERMINAL_CWD
import types
old_cwd = os.getcwd()
os.chdir(str(plain))
os.environ.pop("TERMINAL_CWD", None)
fake_agent_pkg = types.ModuleType("agent")
fake_runtime_cwd = types.ModuleType("agent.runtime_cwd")
fake_runtime_cwd.scope_terminal_cwd = lambda: str(ws)
sys.modules["agent"] = fake_agent_pkg
sys.modules["agent.runtime_cwd"] = fake_runtime_cwd
try:
    frz_scoped = pre_tool(tool_name="write_file", args={"path": "docs/note.md"})
    assert frz_scoped and frz_scoped["action"] == "block", frz_scoped
finally:
    sys.modules.pop("agent.runtime_cwd", None)
    sys.modules.pop("agent", None)
os.environ["TERMINAL_CWD"] = str(ws)
try:
    frz_rel_task = pre_tool(tool_name="write_file", args={"path": "docs/note.md"})
    assert frz_rel_task and frz_rel_task["action"] == "block", frz_rel_task
finally:
    os.environ.pop("TERMINAL_CWD", None)
    os.chdir(old_cwd)
# Corrupt non-UTF-8 safety.mode fails closed to strict
saved_safety = os.environ.pop("KELIN_SAFETY", None)
bad_mode_file = pathlib.Path.home() / ".kelin" / "safety.mode"
bad_mode_file.parent.mkdir(parents=True, exist_ok=True)
bad_mode_file.write_bytes(b"\\xff\\xfe")
blk_corrupt = pre_tool(tool_name="terminal", args={"command": "rm -rf /", "workdir": str(ws)})
assert blk_corrupt and blk_corrupt["action"] == "block", blk_corrupt
bad_mode_file.unlink()
if saved_safety is not None:
    os.environ["KELIN_SAFETY"] = saved_safety

# 4. pre_verify + kelin_verify fingerprint lifecycle
pre_verify = ctx.hooks["pre_verify"]
# Non-kelin repo stays silent
assert pre_verify(attempt=0, changed_paths=[str(plain / "README.md")]) is None
# Editing only .kelin/* stays silent
assert pre_verify(attempt=0, changed_paths=[str(ws / ".kelin/state.json")]) is None
# Add verify.json + edit src/app.js -> pre_verify nudges once
(ws / ".kelin" / "verify.json").write_text(json.dumps({"checks": [{"id": "ok", "cmd": "node -e \\"process.exit(0)\\""}]}), encoding="utf-8")
(ws / "src" / "app.js").write_text("export const x = 2;\\n", encoding="utf-8")
nudge = pre_verify(attempt=0, changed_paths=[str(ws / "src/app.js")])
assert nudge and nudge["action"] == "continue" and "demo-repo" in nudge["message"], nudge
# Bounded to 1 nudge per turn
assert pre_verify(attempt=1, changed_paths=[str(ws / "src/app.js")]) is None
# Run kelin_verify under minimal PATH -> atomic acceptance.json -> pre_verify passes silently!
saved_path = os.environ.get("PATH", "")
os.environ["PATH"] = "/usr/bin:/bin"
ver = json.loads(ctx.tools["kelin_verify"]["handler"]({"root": str(ws)}))
os.environ["PATH"] = saved_path
assert ver["ok"] and ver["verdict"] == "VERIFIED", ver
assert (ws / ".kelin" / "acceptance.json").is_file()
assert pre_verify(attempt=0, changed_paths=[str(ws / "src/app.js")]) is None
chk_cur = json.loads(ctx.tools["kelin_verify"]["handler"]({"root": str(ws), "action": "check"}))
assert chk_cur["ok"] and chk_cur["status"] == "CURRENT" and chk_cur["total"] == 1 and chk_cur["passed"] == 1 and chk_cur["failed"] == 0, chk_cur
# Modify verify.json without touching code -> specHash mismatch -> STALE!
(ws / ".kelin" / "verify.json").write_text(json.dumps({"checks": [{"id": "ok", "cmd": "node -e \\"process.exit(0)\\""}, {"id": "ok2", "cmd": "node -e \\"process.exit(0)\\""}]}), encoding="utf-8")
chk_spec_stale = json.loads(ctx.tools["kelin_verify"]["handler"]({"root": str(ws), "action": "check"}))
assert not chk_spec_stale["ok"] and chk_spec_stale["status"] == "STALE", chk_spec_stale
nudge_spec = pre_verify(attempt=0, changed_paths=[str(ws / "src/app.js")])
assert nudge_spec and nudge_spec["action"] == "continue" and "STALE" in nudge_spec["message"], nudge_spec
# Re-verify then test custom specPath binding & missing spec invalidation
ver2 = json.loads(ctx.tools["kelin_verify"]["handler"]({"root": str(ws)}))
assert ver2["ok"] and ver2["verdict"] == "VERIFIED" and ver2.get("specPath") == ".kelin/verify.json", ver2
# Removing default verify.json invalidates receipt (never CURRENT)
saved_verify_spec = (ws / ".kelin" / "verify.json").read_text(encoding="utf-8")
(ws / ".kelin" / "verify.json").unlink()
chk_missing_spec = json.loads(ctx.tools["kelin_verify"]["handler"]({"root": str(ws), "action": "check"}))
assert not chk_missing_spec["ok"] and chk_missing_spec["status"] == "STALE", chk_missing_spec
# Custom specPath stays bound even when a different .kelin/verify.json exists, and detects custom spec edits
custom_spec = ws / "custom-verify.json"
custom_spec.write_text(json.dumps({"checks": [{"id": "c1", "cmd": "node -e \\"process.exit(0)\\""}]}), encoding="utf-8")
(ws / ".kelin" / "verify.json").write_text(saved_verify_spec, encoding="utf-8")
ver_custom = json.loads(ctx.tools["kelin_verify"]["handler"]({"root": str(ws), "spec_path": "custom-verify.json"}))
assert ver_custom["ok"] and ver_custom.get("specPath") == "custom-verify.json", ver_custom
chk_custom_cur = json.loads(ctx.tools["kelin_verify"]["handler"]({"root": str(ws), "action": "check"}))
assert chk_custom_cur["ok"] and chk_custom_cur["status"] == "CURRENT", chk_custom_cur
custom_spec.write_text(json.dumps({"checks": [{"id": "c1", "cmd": "node -e \\"process.exit(0)\\""}, {"id": "c2", "cmd": "node -e \\"process.exit(0)\\""}]}), encoding="utf-8")
chk_custom_stale = json.loads(ctx.tools["kelin_verify"]["handler"]({"root": str(ws), "action": "check"}))
assert not chk_custom_stale["ok"] and chk_custom_stale["status"] == "STALE", chk_custom_stale
custom_spec.unlink()
# Re-verify default spec, then edit code -> STALE -> pre_verify nudges again!
ver3 = json.loads(ctx.tools["kelin_verify"]["handler"]({"root": str(ws)}))
assert ver3["ok"] and ver3["verdict"] == "VERIFIED", ver3
(ws / "src" / "app.js").write_text("export const x = 3;\\n", encoding="utf-8")
chk_stale = json.loads(ctx.tools["kelin_verify"]["handler"]({"root": str(ws), "action": "check"}))
assert not chk_stale["ok"] and chk_stale["status"] == "STALE", chk_stale
nudge2 = pre_verify(attempt=0, changed_paths=[str(ws / "src/app.js")])
assert nudge2 and nudge2["action"] == "continue" and "STALE" in nudge2["message"], nudge2

# A stale receipt cannot pass preflight, even through the native plugin.
(ws / ".kelin/state.json").write_text(json.dumps({"phase": "ship", "mode": "light", "history": []}))
pf_stale = json.loads(ctx.tools["kelin_gate"]["handler"]({"action": "preflight", "root": str(ws)}))
assert not pf_stale["ok"] and "acceptance" in str(pf_stale), pf_stale
ver4 = json.loads(ctx.tools["kelin_verify"]["handler"]({"root": str(ws)}))
assert ver4["ok"], ver4

# 5. kelin_gate preflight, gate_scan & review_check (default, custom review_file, and symlink review.json refusal)
pf = json.loads(ctx.tools["kelin_gate"]["handler"]({"action": "preflight", "root": str(ws)}))
assert pf["ok"], pf
gs = json.loads(ctx.tools["kelin_gate"]["handler"]({"action": "gate_scan", "root": str(ws)}))
assert gs["ok"], gs
(ws / ".kelin" / "review.md").write_text("---\\nverdict: clean\\n---\\n# 结论\\nP0: 0 / P1: 0\\n", encoding="utf-8")
rc_write = json.loads(ctx.tools["kelin_gate"]["handler"]({"action": "review_check", "root": str(ws), "write_stamp": True}))
assert rc_write["ok"] and rc_write["status"] == "CURRENT", rc_write
rc_read = json.loads(ctx.tools["kelin_gate"]["handler"]({"action": "review_check", "root": str(ws)}))
assert rc_read["ok"] and rc_read["status"] == "CURRENT", rc_read
custom_rev = ws / "docs" / "custom-review.md"
custom_rev.write_text("---\\nverdict: clean\\n---\\n# 结论\\nP0: 0 / P1: 0\\n", encoding="utf-8")
rc_custom = json.loads(ctx.tools["kelin_gate"]["handler"]({"action": "review_check", "root": str(ws), "review_file": "docs/custom-review.md", "write_stamp": True}))
assert rc_custom["ok"] and rc_custom["status"] == "CURRENT" and rc_custom.get("reportFile") == "docs/custom-review.md", rc_custom
# Symlink .kelin/review.json must be refused without overwriting target
outside_rev = ws.parent / "outside-review.json"
outside_rev.write_text("KEEP_REVIEW", encoding="utf-8")
rev_stamp = ws / ".kelin" / "review.json"
rev_stamp.unlink()
rev_stamp.symlink_to(outside_rev)
rc_sym = json.loads(ctx.tools["kelin_gate"]["handler"]({"action": "review_check", "root": str(ws), "write_stamp": True}))
assert not rc_sym["ok"] and "符号链接" in str(rc_sym.get("error", "")), rc_sym
assert outside_rev.read_text(encoding="utf-8") == "KEEP_REVIEW"
rev_stamp.unlink()
# Canonical .kelin/review-gate.json with report=".kelin/review.md" works via render=True + write_stamp=True
(ws / ".kelin" / "review.md").unlink()
(ws / ".kelin" / "review-gate.json").write_text(json.dumps({
    "verdict": "clean",
    "intent": "hermes review_check json gate render",
    "reviewers": [{"name": "codex", "status": "clean", "model": None}],
    "findings": [],
    "checked": ["tests"],
    "report": ".kelin/review.md",
}), encoding="utf-8")
rc_gate = json.loads(ctx.tools["kelin_gate"]["handler"]({"action": "review_check", "root": str(ws), "write_stamp": True, "render": True}))
assert rc_gate["ok"] and rc_gate["status"] == "CURRENT" and rc_gate.get("sourceKind") == "json-gate", rc_gate
assert (ws / ".kelin" / "review.md").is_file() and "# 审查报告" in (ws / ".kelin" / "review.md").read_text(encoding="utf-8")
rc_gate_read = json.loads(ctx.tools["kelin_gate"]["handler"]({"action": "review_check", "root": str(ws)}))
assert rc_gate_read["ok"] and rc_gate_read["status"] == "CURRENT", rc_gate_read
(ws / ".kelin" / "review-gate.json").unlink()
rev_stamp.unlink()

# 5b. Verify dynamic timeout calculation and SIGTERM cleanup on run_node_script timeout
tools_mod = mod._load_sibling("ks_tools_check", "kelin_tools.py")
rt_mod = mod._load_sibling("ks_rt_check", "kelin_runtime.py")
long_spec = ws / ".kelin" / "long-spec.json"
long_spec.write_text(json.dumps({"checks": [{"id": "a", "cmd": "true", "timeoutMs": 200000}, {"id": "b", "cmd": "true", "timeoutMs": "5e5"}]}), encoding="utf-8")
assert tools_mod._compute_verify_timeout_s(long_spec) == 730
long_spec.unlink()
pid_file = ws / ".kelin" / "child.pid"
slow_spec = ws / ".kelin" / "slow-spec.json"
slow_spec.write_text(json.dumps({"checks": [{"id": "s", "cmd": f"sleep 30 & echo $! > {pid_file}; wait"}]}), encoding="utf-8")
t_res = rt_mod.run_node_script("skills/kelin-verify/scripts/run-acceptance.mjs", [str(slow_spec), "--root", str(ws), "--json"], cwd=ws, timeout=1)
assert not t_res["ok"] and "timed out" in str(t_res.get("error", "")), t_res
if pid_file.is_file():
    child_pid = int(pid_file.read_text(encoding="utf-8").strip())
    alive = True
    try:
        os.kill(child_pid, 0)
    except ProcessLookupError:
        alive = False
    assert not alive, f"child process {child_pid} leaked after timeout"
    pid_file.unlink()
slow_spec.unlink()

# 6. /kelin slash command
cmd = ctx.commands["kelin"]
out_ws = cmd(str(ws))
assert "demo-repo" in out_ws and "light/ship" in out_ws and "STALE" in out_ws and "冻结中" in out_ws, out_ws
assert "strict" in cmd("safety")
assert "4 个核心入口" in cmd("skills")

# 7. kelin_verify refuses symlink acceptance.json
acc_file = ws / ".kelin" / "acceptance.json"
outside = ws.parent / "outside-target.json"
outside.write_text("KEEP", encoding="utf-8")
acc_file.unlink()
acc_file.symlink_to(outside)
sym_ver = json.loads(ctx.tools["kelin_verify"]["handler"]({"root": str(ws)}))
assert not sym_ver["ok"] and "符号链接" in str(sym_ver.get("receiptWriteError", "")), sym_ver
assert outside.read_text(encoding="utf-8") == "KEEP"
print("ALL_HERMES_E2E_OK")
`;
    const pyRes = spawnSync('python3', ['-c', pyScript, installedDir, ws, plainRepo, nonGitProj], { encoding: 'utf8', env });
    assert.equal(pyRes.status, 0, `python e2e failed:\n${pyRes.stdout}\n${pyRes.stderr}`);
    assert.match(pyRes.stdout, /ALL_HERMES_E2E_OK/);
  } finally {
    await rm(base, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  }
});

test('Hermes installer enforces dry-run, atomic upgrade/uninstall, ownership, symlink guards, and failure recovery', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'kelin-hermes-inst-'));
  try {
    const fakeHome = path.join(base, 'home');
    const hermesHome = path.join(fakeHome, '.hermes');
    const proj = path.join(base, 'proj');
    await mkdir(fakeHome, { recursive: true });
    await mkdir(proj, { recursive: true });
    const env = { ...process.env, HOME: fakeHome, HERMES_HOME: hermesHome };
    const pluginDir = path.join(hermesHome, 'plugins', 'kelin-stack');

    // Empty environment --uninstall has zero filesystem side effects
    const emptyHermes = path.join(base, 'never-installed-hermes');
    const emptyUninst = spawnSync('bash', [installer, '--host', 'hermes', '--scope', 'user', '--uninstall'], {
      encoding: 'utf8',
      env: { ...env, HERMES_HOME: emptyHermes },
    });
    assert.equal(emptyUninst.status, 0, emptyUninst.stderr);
    assert.ok(!existsSync(emptyHermes), 'uninstall on empty HERMES_HOME must not create directories or lock files');

    // Dry-run does not write
    const dry = spawnSync('bash', [installer, '--host', 'hermes', '--scope', 'user', '--dry-run'], { encoding: 'utf8', env });
    assert.equal(dry.status, 0, dry.stderr);
    assert.ok(!existsSync(pluginDir));

    // Full plugin rejects --symlink
    const badLink = spawnSync('bash', [installer, '--host', 'hermes', '--scope', 'user', '--symlink'], { encoding: 'utf8', env });
    assert.equal(badLink.status, 2);

    // Install + idempotent upgrade
    const ins1 = spawnSync('bash', [installer, '--host', 'hermes', '--scope', 'user'], { encoding: 'utf8', env });
    assert.equal(ins1.status, 0, ins1.stderr);
    assert.ok(existsSync(path.join(pluginDir, '.kelin-install.json')));
    const ins2 = spawnSync('bash', [installer, '--host', 'hermes', '--scope', 'user'], { encoding: 'utf8', env });
    assert.equal(ins2.status, 0, ins2.stderr);

    // Simulated swap failure leaves existing installation intact
    const swapFail = spawnSync('bash', [installer, '--host', 'hermes', '--scope', 'user'], {
      encoding: 'utf8',
      env: { ...env, KELIN_INSTALL_SIMULATE_SWAP_FAIL: '1' },
    });
    assert.notEqual(swapFail.status, 0);
    assert.ok(existsSync(path.join(pluginDir, 'plugin.yaml')));

    // Simulated uninstall cleanup failure still removes live target and allows clean reinstall
    const uninstFail = spawnSync('bash', [installer, '--host', 'hermes', '--scope', 'user', '--uninstall'], {
      encoding: 'utf8',
      env: { ...env, KELIN_INSTALL_SIMULATE_UNINSTALL_CLEANUP_FAIL: '1' },
    });
    assert.notEqual(uninstFail.status, 0);
    assert.ok(!existsSync(pluginDir));
    // Unowned .kelin-hermes-uninstall-* backup directory must never be swept
    const unownedBackup = path.join(hermesHome, 'plugins', '.kelin-hermes-uninstall-user-backup');
    await mkdir(unownedBackup, { recursive: true });
    await writeFile(path.join(unownedBackup, 'keep.txt'), 'mine\n');
    const ins3 = spawnSync('bash', [installer, '--host', 'hermes', '--scope', 'user'], { encoding: 'utf8', env });
    assert.equal(ins3.status, 0, ins3.stderr);
    assert.ok(existsSync(pluginDir));
    assert.ok(existsSync(path.join(unownedBackup, 'keep.txt')), 'installer must not delete unowned .kelin-hermes-uninstall-* directory');
    await rm(unownedBackup, { recursive: true, force: true });

    // Subset rejects path traversal like ../docs
    const badSubset = spawnSync('bash', [installer, '--host', 'hermes', '--scope', 'user', '--subset', '../docs'], { encoding: 'utf8', env });
    assert.equal(badSubset.status, 2);
    assert.ok(!existsSync(path.join(hermesHome, 'docs')));

    // Clean uninstall
    const uninst = spawnSync('bash', [installer, '--host', 'hermes', '--scope', 'user', '--uninstall'], { encoding: 'utf8', env });
    assert.equal(uninst.status, 0, uninst.stderr);
    assert.ok(!existsSync(pluginDir));

    // Refuse overwriting foreign directory lacking .kelin-install.json
    await mkdir(pluginDir, { recursive: true });
    await writeFile(path.join(pluginDir, 'custom.txt'), 'foreign\n');
    const foreign = spawnSync('bash', [installer, '--host', 'hermes', '--scope', 'user'], { encoding: 'utf8', env });
    assert.notEqual(foreign.status, 0);
    assert.ok(existsSync(path.join(pluginDir, 'custom.txt')));
    await rm(pluginDir, { recursive: true, force: true });

    // Refuse symlinked HERMES_HOME
    const realTarget = path.join(base, 'real-hermes');
    const linkTarget = path.join(base, 'link-hermes');
    await mkdir(realTarget, { recursive: true });
    await symlink(realTarget, linkTarget);
    const symRes = spawnSync('bash', [installer, '--host', 'hermes', '--scope', 'user'], {
      encoding: 'utf8',
      env: { ...env, HERMES_HOME: linkTarget },
    });
    assert.notEqual(symRes.status, 0);

    // Project scope + subset roundtrip
    const projInst = spawnSync('bash', [installer, '--host', 'hermes', '--scope', 'project', '--path', proj, '--subset', 'kelin-principles'], {
      encoding: 'utf8',
      env,
    });
    assert.equal(projInst.status, 0, projInst.stderr);
    assert.ok(existsSync(path.join(proj, '.hermes', 'skills', 'kelin-principles', 'SKILL.md')));
    const projUninst = spawnSync('bash', [installer, '--host', 'hermes', '--scope', 'project', '--path', proj, '--uninstall'], {
      encoding: 'utf8',
      env,
    });
    assert.equal(projUninst.status, 0, projUninst.stderr);
    assert.ok(!existsSync(path.join(proj, '.hermes', 'skills', 'kelin-principles')));

    // mode.mjs setup --host hermes & prefs.mjs --host hermes
    const setupRes = spawnSync(process.execPath, [modeScript, 'setup', '--root', proj, '--host', 'hermes'], { encoding: 'utf8', env });
    assert.equal(setupRes.status, 0, setupRes.stderr);
    assert.equal(JSON.parse(setupRes.stdout).host, 'hermes');

    const prefsDir = path.join(base, 'prefs');
    const setPref = spawnSync(process.execPath, [prefsScript, 'set', 'kelin-mode', '--host', 'hermes', '--text', 'prefer-native', '--dir', prefsDir], {
      encoding: 'utf8',
      env,
    });
    assert.equal(setPref.status, 0, setPref.stderr);
    const getPref = spawnSync(process.execPath, [prefsScript, 'get', 'kelin-mode', '--host', 'hermes', '--dir', prefsDir], {
      encoding: 'utf8',
      env,
    });
    assert.equal(getPref.status, 0, getPref.stderr);
    assert.equal(JSON.parse(getPref.stdout).value, 'prefer-native');

    // ensure-workflow.mjs --global hermes (dry-run, append to SOUL.md, idempotent re-run, symlink refusal)
    const soulHermes = path.join(base, 'soul-hermes');
    const soulFile = path.join(soulHermes, 'SOUL.md');
    await mkdir(soulHermes, { recursive: true });
    await writeFile(soulFile, '# 我是谁\n\n私人管家。\n', 'utf8');
    const wfEnv = { ...env, HERMES_HOME: soulHermes };
    const wfDry = spawnSync(process.execPath, [ensureWorkflowScript, '--global', 'hermes', '--dry-run'], { encoding: 'utf8', env: wfEnv });
    assert.equal(wfDry.status, 0, wfDry.stderr);
    assert.equal(JSON.parse(wfDry.stdout).action, 'would-append');
    assert.equal(readFileSync(soulFile, 'utf8'), '# 我是谁\n\n私人管家。\n');

    const wfApply = spawnSync(process.execPath, [ensureWorkflowScript, '--global', 'hermes'], { encoding: 'utf8', env: wfEnv });
    assert.equal(wfApply.status, 0, wfApply.stderr);
    assert.equal(JSON.parse(wfApply.stdout).action, 'appended');
    const soulBody = readFileSync(soulFile, 'utf8');
    assert.match(soulBody, /# 我是谁/);
    assert.match(soulBody, /<!-- kelin:workflow:start -->/);
    assert.match(soulBody, /kelin_mode/);
    assert.match(soulBody, /kelin_verify/);

    const wfAgain = spawnSync(process.execPath, [ensureWorkflowScript, '--global', 'hermes'], { encoding: 'utf8', env: wfEnv });
    assert.equal(wfAgain.status, 0, wfAgain.stderr);
    assert.equal(JSON.parse(wfAgain.stdout).action, 'present');

    const freshHermes = path.join(base, 'fresh-soul-hermes');
    const wfCreate = spawnSync(process.execPath, [ensureWorkflowScript, '--global', 'hermes'], {
      encoding: 'utf8',
      env: { ...env, HERMES_HOME: freshHermes },
    });
    assert.equal(wfCreate.status, 0, wfCreate.stderr);
    assert.equal(JSON.parse(wfCreate.stdout).action, 'created');
    assert.ok(existsSync(path.join(freshHermes, 'SOUL.md')));

    const symSoulHermes = path.join(base, 'sym-soul-hermes');
    await mkdir(symSoulHermes, { recursive: true });
    const realTargetSoul = path.join(base, 'real-soul.md');
    await writeFile(realTargetSoul, 'keep\n', 'utf8');
    await symlink(realTargetSoul, path.join(symSoulHermes, 'SOUL.md'));
    const wfSym = spawnSync(process.execPath, [ensureWorkflowScript, '--global', 'hermes'], {
      encoding: 'utf8',
      env: { ...env, HERMES_HOME: symSoulHermes },
    });
    assert.notEqual(wfSym.status, 0);
    assert.equal(readFileSync(realTargetSoul, 'utf8'), 'keep\n');
  } finally {
    await rm(base, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  }
});

test('Hermes kelin_gate(action=health) locks execution to non-symlink stack_root/dev/health.mjs and blocks other projects', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'kelin-hermes-health-'));
  try {
    const fakeStack = path.join(base, 'fake-stack');
    const otherProj = path.join(base, 'other-proj');
    const sentinel = path.join(otherProj, 'boom-ran.txt');
    await cp(path.join(repo, '.hermes-plugin'), path.join(fakeStack, '.hermes-plugin'), { recursive: true });
    await mkdir(path.join(fakeStack, 'dev'), { recursive: true });
    await mkdir(path.join(fakeStack, 'hooks'), { recursive: true });
    for (const s of ['kelin-mode', 'kelin-verify', 'kelin-review', 'kelin-ship']) {
      await mkdir(path.join(fakeStack, 'skills', s), { recursive: true });
      await writeFile(path.join(fakeStack, 'skills', s, 'SKILL.md'), `---\nname: ${s}\ndescription: stub\n---\n`);
    }
    await mkdir(path.join(otherProj, 'tests'), { recursive: true });

    const stubHealth = [
      'import fs from "node:fs";',
      'const idx = process.argv.indexOf("--root");',
      'const rootArg = idx >= 0 ? process.argv[idx + 1] : "";',
      'console.log(JSON.stringify({ ok: true, cwd: fs.realpathSync(process.cwd()), rootArg: fs.realpathSync(rootArg) }));',
    ].join('\n') + '\n';
    await writeFile(path.join(fakeStack, 'dev', 'health.mjs'), stubHealth);
    await writeFile(
      path.join(otherProj, 'tests', 'boom.test.mjs'),
      `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(sentinel)}, 'EXECUTED');\n`,
    );

    const py = `
import importlib.util, json, pathlib, sys
stack = pathlib.Path(sys.argv[1]).resolve()
other = pathlib.Path(sys.argv[2]).resolve()
spec = importlib.util.spec_from_file_location("ks_health_lock", stack / ".hermes-plugin" / "__init__.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
class Ctx:
    def __init__(self): self.tools = {}
    def register_skill(self, *a, **k): pass
    def register_hook(self, *a, **k): pass
    def register_command(self, *a, **k): pass
    def register_tool(self, name, toolset, schema, handler, **k): self.tools[name] = handler
ctx = Ctx()
mod.register(ctx)
gate = ctx.tools["kelin_gate"]

# Path 2: source checkout with root == stack_root runs pinned dev/health.mjs
ok_res = json.loads(gate({"action": "health", "root": str(stack)}))
assert ok_res["ok"] and ok_res["cwd"] == str(stack) and ok_res["rootArg"] == str(stack), ok_res

# Path 3: source checkout with root == other_project returns STACK_ONLY without running other_project
blk_other = json.loads(gate({"action": "health", "root": str(other)}))
assert not blk_other["ok"] and blk_other["action"] == "health" and blk_other["status"] == "STACK_ONLY", blk_other

# Symlinked dev/health.mjs is rejected as STACK_ONLY
outside = stack.parent / "outside-health.mjs"
outside.write_text("console.log(JSON.stringify({ok: true}))\\n", encoding="utf-8")
(stack / "dev" / "health.mjs").unlink()
(stack / "dev" / "health.mjs").symlink_to(outside)
blk_sym = json.loads(gate({"action": "health", "root": str(stack)}))
assert not blk_sym["ok"] and blk_sym["status"] == "STACK_ONLY", blk_sym
print("HEALTH_LOCK_OK")
`;
    const res = spawnSync('python3', ['-c', py, fakeStack, otherProj], { encoding: 'utf8' });
    assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /HEALTH_LOCK_OK/);
    assert.equal(existsSync(sentinel), false, 'other project tests must NEVER execute via Hermes health');
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
