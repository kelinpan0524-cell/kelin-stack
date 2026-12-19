#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const MARKET_NAME = 'kelin-stack-market';
const PLUGIN_NAME = 'kelin-stack';
const PLUGIN_ID = `${PLUGIN_NAME}@${MARKET_NAME}`;
const MANIFEST_NAME = '.kelin-install.json';
const LOCK_NAME = '.kelin-stack-wb.lock';
const AGENT_COLORS = { 'kelin-reviewer': 'cyan', 'kelin-verifier': 'green', 'kelin-worker': 'blue' };

const args = process.argv.slice(2);
const flagVal = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] || '' : '';
};
const repo = path.resolve(flagVal('--repo') || path.resolve(import.meta.dirname, '..', '..', '..'));
const homeDir = path.resolve(process.env.HOME || homedir());
const dryRun = args.includes('--dry-run');
const uninstall = args.includes('--uninstall');

const wbRoot = path.join(homeDir, '.workbuddy');
const pluginsDir = path.join(wbRoot, 'plugins');
const marketplacesDir = path.join(pluginsDir, 'marketplaces');
const marketDir = path.join(marketplacesDir, MARKET_NAME);
const lockFile = path.join(pluginsDir, LOCK_NAME);

const die = (msg, code = 1) => {
  process.stderr.write(`${msg}\n`);
  process.exit(code);
};

const assertNoSymlinkChain = (targetPath, rootDir) => {
  const normRoot = path.resolve(rootDir);
  const normTarget = path.resolve(targetPath);
  const rel = path.relative(normRoot, normTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) die(`拒绝越界路径: ${targetPath}`);
  let cur = normRoot;
  for (const seg of rel.split(path.sep).filter(Boolean)) {
    cur = path.join(cur, seg);
    const st = lstatSync(cur, { throwIfNoEntry: false });
    if (!st) break;
    if (st.isSymbolicLink()) die(`拒绝通过符号链接操作: ${cur}`);
  }
  if (existsSync(normRoot)) {
    let anc = normTarget;
    while (anc !== normRoot && !existsSync(anc)) anc = path.dirname(anc);
    const realRoot = realpathSync(normRoot);
    const realAnc = realpathSync(anc);
    if (realAnc !== realRoot && !realAnc.startsWith(`${realRoot}${path.sep}`)) {
      die(`拒绝目录逃逸路径: ${targetPath}`);
    }
  }
};

const verifyExistingMarketDir = () => {
  const st = lstatSync(marketDir, { throwIfNoEntry: false });
  if (!st) return false;
  if (st.isSymbolicLink() || !st.isDirectory()) die(`跳过：${marketDir} 已存在且为符号链接或非目录，不覆盖。`);
  if (realpathSync(path.dirname(marketDir)) !== realpathSync(marketplacesDir) || path.basename(marketDir) !== MARKET_NAME) {
    die(`跳过：异常目标路径 ${marketDir}`);
  }
  const mf = path.join(marketDir, MANIFEST_NAME);
  const mfSt = lstatSync(mf, { throwIfNoEntry: false });
  if (!mfSt || mfSt.isSymbolicLink() || !mfSt.isFile()) die(`跳过：${marketDir} 缺少有效安装清单 ${MANIFEST_NAME}，不覆盖。`);
  let data;
  try {
    data = JSON.parse(readFileSync(mf, 'utf8'));
  } catch (err) {
    die(`跳过：${mf} 无法解析（${err.message}），不覆盖。`);
  }
  if (!data || typeof data !== 'object' || data.mode !== 'workbuddy-plugin') {
    die(`跳过：${mf} 不是 workbuddy-plugin 清单，不覆盖。`);
  }
  return true;
};

// Use OS flock + kernel atomic directory swap (matching Antigravity installer) so concurrent installs/uninstalls cannot interleave.
const runLockedDirOp = (action, stageDir = '') => {
  const py = `
import ctypes, errno, fcntl, json, os, pathlib, shutil, stat, sys

action, root_s, dest_s, stage_s, mf_name, lock_s = sys.argv[1:7]
root = pathlib.Path(root_s).resolve()
dest = pathlib.Path(dest_s)
lock_path = pathlib.Path(lock_s)

def open_lock(path_obj):
    path_obj.parent.mkdir(parents=True, exist_ok=True)
    flags = os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(path_obj, flags, 0o600)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise OSError(f"refuse non-regular lock file: {path_obj}")
        fcntl.flock(fd, fcntl.LOCK_EX)
        return fd
    except Exception:
        os.close(fd)
        raise

def verify_existing():
    if not os.path.lexists(dest):
        return False
    if dest.is_symlink() or not dest.is_dir():
        sys.exit(f"拒绝操作：{dest} 是符号链接或非目录。")
    if dest.resolve().parent != root or dest.name != "${MARKET_NAME}":
        sys.exit(f"拒绝操作：异常目标路径 {dest}")
    mf = dest / mf_name
    if not os.path.lexists(mf) or mf.is_symlink() or not mf.is_file():
        sys.exit(f"拒绝操作：{dest} 缺少有效安装清单 {mf_name}。")
    try:
        data = json.loads(mf.read_text(encoding="utf-8"))
    except Exception as err:
        sys.exit(f"拒绝操作：{mf} 无法解析（{err}）。")
    if not isinstance(data, dict) or data.get("mode") != "workbuddy-plugin":
        sys.exit(f"拒绝操作：{mf} 不是 workbuddy-plugin 清单。")
    return True

def atomic_exchange(src_path, dst_path):
    if os.environ.get("KELIN_INSTALL_SIMULATE_SWAP_FAIL") == "1":
        raise OSError(errno.EIO, "simulated swap failure")
    src_b, dst_b = os.fsencode(src_path), os.fsencode(dst_path)
    if sys.platform == "darwin":
        libc = ctypes.CDLL("/usr/lib/libSystem.B.dylib", use_errno=True)
        libc.renamex_np.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
        libc.renamex_np.restype = ctypes.c_int
        rc = libc.renamex_np(src_b, dst_b, 0x00000002)
    elif sys.platform.startswith("linux"):
        libc = ctypes.CDLL("libc.so.6", use_errno=True)
        libc.renameat2.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        libc.renameat2.restype = ctypes.c_int
        rc = libc.renameat2(-100, src_b, -100, dst_b, 2)
    else:
        raise OSError(errno.ENOSYS, "atomic directory exchange unsupported on this platform")
    if rc != 0:
        err = ctypes.get_errno()
        raise OSError(err, os.strerror(err))

def sweep_stale_trash():
    if not root.is_dir():
        return
    for entry in root.iterdir():
        if entry.name.startswith(".kelin-wb-uninstall-") and not entry.is_symlink() and entry.is_dir():
            shutil.rmtree(entry, ignore_errors=True)

lock_fd = open_lock(lock_path)
try:
    sweep_stale_trash()
    existed = verify_existing()
    if action == "uninstall":
        if not existed:
            sys.exit(3)
        trash = root / f".kelin-wb-uninstall-{os.getpid()}-{os.urandom(4).hex()}"
        os.rename(dest, trash)
        if os.environ.get("KELIN_INSTALL_SIMULATE_UNINSTALL_CLEANUP_FAIL") == "1":
            raise OSError(errno.EIO, "simulated uninstall cleanup failure")
        shutil.rmtree(trash)
    elif action == "install":
        stage = pathlib.Path(stage_s)
        if not existed:
            if os.environ.get("KELIN_INSTALL_SIMULATE_SWAP_FAIL") == "1":
                raise OSError(errno.EIO, "simulated swap failure")
            os.rename(stage, dest)
        else:
            atomic_exchange(stage, dest)
            shutil.rmtree(stage, ignore_errors=True)
    else:
        sys.exit(f"unknown action: {action}")
finally:
    os.close(lock_fd)
`;
  const res = spawnSync('python3', ['-c', py, action, marketplacesDir, marketDir, stageDir, MANIFEST_NAME, lockFile], {
    encoding: 'utf8',
    env: process.env,
  });
  return res;
};

const normalizeAgentForWorkBuddy = (raw, stem) => {
  const rewritten = raw.replace(/\.\.\/\.\.\/(kelin-[a-z0-9-]+)\//g, '../skills/$1/');
  const lines = rewritten.split(/\r?\n/);
  if (lines[0] !== '---') return rewritten;
  const end = lines.indexOf('---', 1);
  if (end < 0) return rewritten;
  const fm = lines.slice(1, end);
  let hasName = false;
  let hasModel = false;
  let hasColor = false;
  const out = fm.map((line) => {
    if (/^name:\s*/.test(line)) {
      hasName = true;
      return `name: ${stem}`;
    }
    if (/^model:\s*/.test(line)) hasModel = true;
    if (/^color:\s*/.test(line)) hasColor = true;
    return line;
  });
  if (!hasName) out.unshift(`name: ${stem}`);
  if (!hasModel) out.push('model: inherit');
  if (!hasColor) out.push(`color: ${AGENT_COLORS[stem] || 'blue'}`);
  return ['---', ...out, '---', ...lines.slice(end + 1)].join('\n');
};

assertNoSymlinkChain(marketDir, homeDir);
assertNoSymlinkChain(lockFile, homeDir);

if (uninstall) {
  if (dryRun) {
    const hasMarket = verifyExistingMarketDir();
    if (!hasMarket) {
      process.stdout.write('未找到已安装的 WorkBuddy kelin-stack 本地插件目录，不动。\n');
      process.exit(3);
    }
    process.stdout.write(`将卸载 WorkBuddy 本地插件市场目录: ${marketDir}\n`);
    process.stdout.write('(dry-run，未删除)\n');
    process.exit(0);
  }
  const res = runLockedDirOp('uninstall');
  if (res.status === 3) {
    process.stdout.write('未找到已安装的 WorkBuddy kelin-stack 本地插件目录，不动。\n');
    process.exit(3);
  }
  if (res.status !== 0) die((res.stderr || res.stdout || 'WorkBuddy 卸载失败').trim());
  process.stdout.write(`已卸载 WorkBuddy 本地插件市场目录: ${marketDir}（未修改 WorkBuddy 配置文件，如需彻底关闭请在客户端插件列表停用）。\n`);
  process.exit(0);
}

const manifestPath = path.join(repo, '.codebuddy-plugin', 'plugin.json');
const wbHooksPath = path.join(repo, 'hooks', 'workbuddy-hooks.json');
const runNodePath = path.join(repo, 'hooks', 'run-node.sh');
if (!existsSync(manifestPath)) die(`找不到 ${manifestPath}`, 2);
if (!existsSync(wbHooksPath)) die(`找不到 ${wbHooksPath}`, 2);
if (!existsSync(runNodePath)) die(`找不到 ${runNodePath}`, 2);

const meta = JSON.parse(readFileSync(manifestPath, 'utf8'));
const skillsDir = path.join(repo, 'skills');
const skillNames = readdirSync(skillsDir)
  .filter((name) => name.startsWith('kelin-') && existsSync(path.join(skillsDir, name, 'SKILL.md')))
  .sort();
const rolesDir = path.join(repo, 'skills', 'kelin-mode', 'roles');
const roleFiles = existsSync(rolesDir) ? readdirSync(rolesDir).filter((f) => f.endsWith('.md')).sort() : [];

process.stdout.write('宿主: workbuddy  范围: user（原生本地插件市场目录，不修改 WorkBuddy 配置文件）\n');
process.stdout.write(`目标目录: ${marketDir}\n`);
process.stdout.write(
  `包含组件: marketplace.json + plugin.json + ${skillNames.length} skills + ${roleFiles.length} agents + hooks(SessionStart/PreToolUse + run-node.sh) + assets + docs\n`,
);
process.stdout.write('排除项: .git、.kelin、.github、dev、tests、evals、skills/*/tests、ZCode hooks/hooks.json、Antigravity 根 hooks.json\n');

if (dryRun) {
  verifyExistingMarketDir();
  process.stdout.write('(dry-run，未写入)\n');
  process.exit(0);
}

mkdirSync(marketplacesDir, { recursive: true });
const stage = mkdtempSync(path.join(marketplacesDir, '.kelin-wb-stage-'));
try {
  const stageMarketMetaDir = path.join(stage, '.codebuddy-plugin');
  const stagePluginDir = path.join(stage, 'plugins', PLUGIN_NAME);
  mkdirSync(stageMarketMetaDir, { recursive: true });
  mkdirSync(path.join(stagePluginDir, '.codebuddy-plugin'), { recursive: true });
  mkdirSync(path.join(stagePluginDir, 'hooks'), { recursive: true });
  mkdirSync(path.join(stagePluginDir, 'skills'), { recursive: true });
  if (roleFiles.length > 0) mkdirSync(path.join(stagePluginDir, 'agents'), { recursive: true });
  mkdirSync(path.join(stagePluginDir, 'assets'), { recursive: true });
  mkdirSync(path.join(stagePluginDir, 'docs'), { recursive: true });

  writeFileSync(
    path.join(stageMarketMetaDir, 'marketplace.json'),
    `${JSON.stringify(
      {
        name: MARKET_NAME,
        description: 'Kelin Stack：把活干扎实的工作流插件',
        owner: meta.author || { name: 'Arono' },
        metadata: { version: meta.version || '0.0.0', description: 'Kelin Stack：把活干扎实的工作流插件' },
        plugins: [
          {
            name: PLUGIN_NAME,
            description: meta.description || '',
            source: `./plugins/${PLUGIN_NAME}`,
            version: meta.version || '0.0.0',
            author: meta.author || { name: 'Arono' },
            category: meta.category || 'developer-tools',
            license: meta.license || 'MIT',
          },
        ],
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  const stagedMeta = { ...meta };
  delete stagedMeta.hooks;
  if (roleFiles.length > 0) stagedMeta.agents = './agents';
  writeFileSync(path.join(stagePluginDir, '.codebuddy-plugin', 'plugin.json'), `${JSON.stringify(stagedMeta, null, 2)}\n`, 'utf8');

  cpSync(wbHooksPath, path.join(stagePluginDir, 'hooks', 'hooks.json'));
  cpSync(runNodePath, path.join(stagePluginDir, 'hooks', 'run-node.sh'));
  chmodSync(path.join(stagePluginDir, 'hooks', 'run-node.sh'), 0o755);
  cpSync(path.join(repo, 'hooks', 'session-start.mjs'), path.join(stagePluginDir, 'hooks', 'session-start.mjs'));
  cpSync(path.join(repo, 'hooks', 'pre-tool-use.mjs'), path.join(stagePluginDir, 'hooks', 'pre-tool-use.mjs'));

  for (const name of skillNames) {
    const srcSkill = path.join(skillsDir, name);
    cpSync(srcSkill, path.join(stagePluginDir, 'skills', name), {
      recursive: true,
      filter: (srcPath) => {
        const rel = path.relative(srcSkill, srcPath).split(path.sep);
        return !rel.includes('tests') && !rel.includes('__pycache__');
      },
    });
  }
  for (const file of roleFiles) {
    const outFile = file.startsWith('kelin-') ? file : `kelin-${file}`;
    const stem = path.basename(outFile, '.md');
    const body = readFileSync(path.join(rolesDir, file), 'utf8');
    writeFileSync(path.join(stagePluginDir, 'agents', outFile), normalizeAgentForWorkBuddy(body, stem), 'utf8');
  }
  if (existsSync(path.join(repo, 'assets', 'logo.svg'))) {
    cpSync(path.join(repo, 'assets', 'logo.svg'), path.join(stagePluginDir, 'assets', 'logo.svg'));
  }
  const banner = path.join(repo, 'assets', 'readme', 'hero.svg');
  if (existsSync(banner)) cpSync(banner, path.join(stagePluginDir, 'assets', 'readme', 'hero.svg'));
  for (const doc of ['README.md', 'LICENSE', 'NOTICE']) {
    if (existsSync(path.join(repo, doc))) cpSync(path.join(repo, doc), path.join(stagePluginDir, doc));
  }
  for (const doc of ['skills.md', 'support-matrix.md']) {
    if (existsSync(path.join(repo, 'docs', doc))) cpSync(path.join(repo, 'docs', doc), path.join(stagePluginDir, 'docs', doc));
  }

  writeFileSync(
    path.join(stage, MANIFEST_NAME),
    `${JSON.stringify(
      {
        installed_at: new Date().toISOString().slice(0, 10),
        mode: 'workbuddy-plugin',
        version: meta.version || '',
        pluginId: PLUGIN_ID,
        entries: ['.codebuddy-plugin', 'plugins'],
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  const res = runLockedDirOp('install', stage);
  if (res.status !== 0) {
    rmSync(stage, { recursive: true, force: true });
    die((res.stderr || res.stdout || 'WorkBuddy 安装失败').trim());
  }
} catch (err) {
  rmSync(stage, { recursive: true, force: true });
  die(`WorkBuddy 安装失败: ${err.message}`);
}

process.stdout.write(`已安装 WorkBuddy 原生完全体插件目录: ${path.join(marketDir, 'plugins', PLUGIN_NAME)}\n`);
process.stdout.write(`下一步（首次使用）：在 WorkBuddy 插件市场添加本地目录 ${marketDir}，启用 ${PLUGIN_ID} 后重启客户端即可（后续升级只需重跑本脚本）。\n`);
