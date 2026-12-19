#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import {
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

const PLUGIN_NAME = 'kelin-stack';
const MANIFEST_NAME = '.kelin-install.json';
const LOCK_NAME = '.kelin-stack-hermes.lock';
const HERMES_ASSETS = [
  'plugin.yaml',
  '__init__.py',
  'kelin_runtime.py',
  'kelin_tools.py',
  'kelin_hooks.py',
  'kelin_slash.py',
];

const args = process.argv.slice(2);
const flagVal = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] || '' : '';
};
const repo = path.resolve(flagVal('--repo') || path.resolve(import.meta.dirname, '..', '..', '..'));
const homeDir = path.resolve(process.env.HOME || homedir());
const dryRun = args.includes('--dry-run');
const uninstall = args.includes('--uninstall');

const rawHermesHome = (process.env.HERMES_HOME || '').trim();
const hermesRoot = rawHermesHome ? path.resolve(rawHermesHome) : path.join(homeDir, '.hermes');
const pluginsDir = path.join(hermesRoot, 'plugins');
const pluginDir = path.join(pluginsDir, PLUGIN_NAME);
const lockFile = path.join(pluginsDir, LOCK_NAME);

const die = (msg, code = 1) => {
  process.stderr.write(`${msg}\n`);
  process.exit(code);
};

const assertNoSymlinkChain = (targetPath, rootDir) => {
  const normRoot = path.resolve(rootDir);
  const rootSt = lstatSync(normRoot, { throwIfNoEntry: false });
  if (rootSt && rootSt.isSymbolicLink()) die(`拒绝通过符号链接根目录操作: ${normRoot}`);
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

const verifyExistingPluginDir = () => {
  const st = lstatSync(pluginDir, { throwIfNoEntry: false });
  if (!st) return false;
  if (st.isSymbolicLink() || !st.isDirectory()) die(`跳过：${pluginDir} 已存在且为符号链接或非目录，不覆盖。`);
  if (realpathSync(path.dirname(pluginDir)) !== realpathSync(pluginsDir) || path.basename(pluginDir) !== PLUGIN_NAME) {
    die(`跳过：异常目标路径 ${pluginDir}`);
  }
  const mf = path.join(pluginDir, MANIFEST_NAME);
  const mfSt = lstatSync(mf, { throwIfNoEntry: false });
  if (!mfSt || mfSt.isSymbolicLink() || !mfSt.isFile()) die(`跳过：${pluginDir} 缺少有效安装清单 ${MANIFEST_NAME}，不覆盖。`);
  let data;
  try {
    data = JSON.parse(readFileSync(mf, 'utf8'));
  } catch (err) {
    die(`跳过：${mf} 无法解析（${err.message}），不覆盖。`);
  }
  if (!data || typeof data !== 'object' || data.mode !== 'hermes-plugin') {
    die(`跳过：${mf} 不是 hermes-plugin 清单，不覆盖。`);
  }
  return true;
};

const parseYamlVersion = (yamlPath) => {
  const text = readFileSync(yamlPath, 'utf8');
  const match = /^version:\s*["']?([0-9]+\.[0-9]+\.[0-9]+)["']?\s*$/m.exec(text);
  return match ? match[1] : '';
};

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
    if dest.resolve().parent != root or dest.name != "${PLUGIN_NAME}":
        sys.exit(f"拒绝操作：异常目标路径 {dest}")
    mf = dest / mf_name
    if not os.path.lexists(mf) or mf.is_symlink() or not mf.is_file():
        sys.exit(f"拒绝操作：{dest} 缺少有效安装清单 {mf_name}。")
    try:
        data = json.loads(mf.read_text(encoding="utf-8"))
    except Exception as err:
        sys.exit(f"拒绝操作：{mf} 无法解析（{err}）。")
    if not isinstance(data, dict) or data.get("mode") != "hermes-plugin":
        sys.exit(f"拒绝操作：{mf} 不是 hermes-plugin 清单。")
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

def is_owned_trash(entry):
    if entry.is_symlink() or not entry.is_dir():
        return False
    mf = entry / mf_name
    if not os.path.lexists(mf) or mf.is_symlink() or not mf.is_file():
        return False
    try:
        data = json.loads(mf.read_text(encoding="utf-8"))
    except Exception:
        return False
    return isinstance(data, dict) and data.get("mode") == "hermes-plugin"

def sweep_stale_trash():
    if not root.is_dir():
        return
    for entry in root.iterdir():
        if not entry.name.startswith(".kelin-hermes-uninstall-"):
            continue
        if is_owned_trash(entry):
            shutil.rmtree(entry, ignore_errors=True)
        else:
            sys.stderr.write(f"跳过清理非安装器归属目录: {entry}\\n")

lock_fd = open_lock(lock_path)
try:
    existed = verify_existing()
    sweep_stale_trash()
    if action == "uninstall":
        if not existed:
            sys.exit(3)
        trash = root / f".kelin-hermes-uninstall-{os.getpid()}-{os.urandom(4).hex()}"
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
  return spawnSync('python3', ['-c', py, action, pluginsDir, pluginDir, stageDir, MANIFEST_NAME, lockFile], {
    encoding: 'utf8',
    env: process.env,
  });
};

assertNoSymlinkChain(pluginDir, hermesRoot);
assertNoSymlinkChain(lockFile, hermesRoot);

if (uninstall) {
  if (dryRun) {
    const hasPlugin = verifyExistingPluginDir();
    if (!hasPlugin) {
      process.stdout.write('未找到已安装的 Hermes kelin-stack 原生插件目录，不动。\n');
      process.exit(3);
    }
    process.stdout.write(`将卸载 Hermes 原生插件目录: ${pluginDir}\n`);
    process.stdout.write('(dry-run，未删除)\n');
    process.exit(0);
  }
  if (!existsSync(pluginsDir)) {
    process.stdout.write('未找到已安装的 Hermes kelin-stack 原生插件目录，不动。\n');
    process.exit(3);
  }
  const res = runLockedDirOp('uninstall');
  if (res.status === 3) {
    process.stdout.write('未找到已安装的 Hermes kelin-stack 原生插件目录，不动。\n');
    process.exit(3);
  }
  if (res.status !== 0) die((res.stderr || res.stdout || 'Hermes 卸载失败').trim());
  process.stdout.write(`已卸载 Hermes 原生插件目录: ${pluginDir}（未修改 Hermes config.yaml，如需彻底停用可运行 hermes plugins disable kelin-stack）。\n`);
  process.exit(0);
}

const hermesSrc = path.join(repo, '.hermes-plugin');
for (const rel of HERMES_ASSETS) {
  const full = path.join(hermesSrc, rel);
  if (!existsSync(full)) die(`找不到 ${full}`, 2);
}
const version = parseYamlVersion(path.join(hermesSrc, 'plugin.yaml'));
const skillsDir = path.join(repo, 'skills');
const skillNames = readdirSync(skillsDir)
  .filter((name) => name.startsWith('kelin-') && existsSync(path.join(skillsDir, name, 'SKILL.md')))
  .sort();

process.stdout.write('宿主: hermes  范围: user（原生插件模式，不修改 Hermes config.yaml）\n');
process.stdout.write(`目标目录: ${pluginDir}\n`);
process.stdout.write(
  `包含组件: plugin.yaml + 5 Python modules + ${skillNames.length} skills（4 个开场核心技能 + kelin_skill 按需加载） + 4 tools + 2 hooks(pre_tool_call/pre_verify) + /kelin + hooks/pre-tool-use.mjs\n`,
);
process.stdout.write('排除项: .git、.kelin、.github、dev、tests、evals、skills/*/tests、其他宿主清单与专用钩子\n');

if (dryRun) {
  verifyExistingPluginDir();
  process.stdout.write('(dry-run，未写入)\n');
  process.exit(0);
}

mkdirSync(pluginsDir, { recursive: true });
const stage = mkdtempSync(path.join(pluginsDir, '.kelin-hermes-stage-'));
try {
  mkdirSync(path.join(stage, 'hooks'), { recursive: true });
  mkdirSync(path.join(stage, 'skills'), { recursive: true });
  mkdirSync(path.join(stage, 'docs'), { recursive: true });

  for (const rel of HERMES_ASSETS) {
    cpSync(path.join(hermesSrc, rel), path.join(stage, rel));
  }
  for (const hookScript of ['pre-tool-use.mjs', 'session-start.mjs']) {
    const srcHook = path.join(repo, 'hooks', hookScript);
    if (existsSync(srcHook)) cpSync(srcHook, path.join(stage, 'hooks', hookScript));
  }
  for (const name of skillNames) {
    const srcSkill = path.join(skillsDir, name);
    cpSync(srcSkill, path.join(stage, 'skills', name), {
      recursive: true,
      filter: (srcPath) => {
        const rel = path.relative(srcSkill, srcPath).split(path.sep);
        return !rel.includes('tests') && !rel.includes('__pycache__');
      },
    });
  }
  const banner = path.join(repo, 'assets', 'readme', 'hero.svg');
  if (existsSync(banner)) cpSync(banner, path.join(stage, 'assets', 'readme', 'hero.svg'));
  for (const doc of ['README.md', 'LICENSE', 'NOTICE']) {
    if (existsSync(path.join(repo, doc))) cpSync(path.join(repo, doc), path.join(stage, doc));
  }
  for (const doc of ['skills.md', 'support-matrix.md']) {
    if (existsSync(path.join(repo, 'docs', doc))) cpSync(path.join(repo, 'docs', doc), path.join(stage, 'docs', doc));
  }

  writeFileSync(
    path.join(stage, MANIFEST_NAME),
    `${JSON.stringify(
      {
        installed_at: new Date().toISOString().slice(0, 10),
        mode: 'hermes-plugin',
        version,
        entries: [...HERMES_ASSETS, 'hooks', 'skills', 'docs', 'assets'],
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  const res = runLockedDirOp('install', stage);
  if (res.status !== 0) {
    rmSync(stage, { recursive: true, force: true });
    die((res.stderr || res.stdout || 'Hermes 安装失败').trim());
  }
} catch (err) {
  rmSync(stage, { recursive: true, force: true });
  die(`Hermes 安装失败: ${err.message}`);
}

process.stdout.write(`已安装 Hermes 原生插件到: ${pluginDir}\n`);
process.stdout.write('下一步：运行 hermes plugins enable kelin-stack && hermes plugins doctor kelin-stack --ci\n');
process.stdout.write(`可选：把 kelin-stack 路由块幂等写入 SOUL.md（先预览）：node "${path.join(repo, 'skills/kelin-agents/scripts/ensure-workflow.mjs')}" --global hermes --dry-run\n`);
