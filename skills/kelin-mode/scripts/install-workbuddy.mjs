#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  constants,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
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
const knownMarketplacesFile = path.join(pluginsDir, 'known_marketplaces.json');
const settingsFile = path.join(wbRoot, 'settings.json');
const lockFile = path.join(pluginsDir, LOCK_NAME);

let activeRelease = null;

const die = (msg, code = 1) => {
  if (activeRelease) {
    const fn = activeRelease;
    activeRelease = null;
    fn();
  }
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
    if (st.isSymbolicLink()) die(`拒绝通过符号链接写入: ${cur}`);
  }
  if (existsSync(normRoot)) {
    let anc = normTarget;
    while (anc !== normRoot && !existsSync(anc)) anc = path.dirname(anc);
    const realRoot = realpathSync(normRoot);
    const realAnc = realpathSync(anc);
    if (realAnc !== realRoot && !realAnc.startsWith(`${realRoot}${path.sep}`)) {
      die(`拒绝写入目录逃逸路径: ${targetPath}`);
    }
  }
};

const isPidAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
};

const acquireLock = () => {
  assertNoSymlinkChain(lockFile, homeDir);
  mkdirSync(pluginsDir, { recursive: true });
  const noFollow = constants.O_NOFOLLOW || 0;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lockFile, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollow, 0o600);
      try {
        writeSync(fd, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
      } finally {
        closeSync(fd);
      }
      const releaseFn = () => {
        if (activeRelease === releaseFn) activeRelease = null;
        try {
          unlinkSync(lockFile);
        } catch (err) {
          if (err?.code !== 'ENOENT') process.stderr.write(`释放锁文件失败 ${lockFile}: ${err.message}\n`);
        }
      };
      activeRelease = releaseFn;
      return releaseFn;
    } catch (err) {
      if (err?.code !== 'EEXIST') die(`创建锁文件失败 ${lockFile}: ${err.message}`);
      const st = lstatSync(lockFile, { throwIfNoEntry: false });
      if (!st || st.isSymbolicLink() || !st.isFile()) die(`拒绝使用非普通锁文件或符号链接: ${lockFile}`);
      let holderPid = 0;
      try {
        holderPid = Number(JSON.parse(readFileSync(lockFile, 'utf8')).pid);
      } catch {
        holderPid = 0;
      }
      if (isPidAlive(holderPid)) die(`另一进程正在执行 WorkBuddy 插件变更（pid=${holderPid}），请稍后重试。`);
      try {
        unlinkSync(lockFile);
      } catch (rmErr) {
        die(`清理陈旧锁文件失败 ${lockFile}: ${rmErr.message}`);
      }
    }
  }
  die(`无法获取 WorkBuddy 安装锁: ${lockFile}`);
};

const readJsonObjectSafe = (filePath, fallback, defaultMode) => {
  const st = lstatSync(filePath, { throwIfNoEntry: false });
  if (!st) return { existed: false, raw: null, mode: defaultMode, data: fallback };
  if (st.isSymbolicLink() || !st.isFile()) die(`拒绝写入非普通文件或符号链接: ${filePath}`);
  const raw = readFileSync(filePath, 'utf8');
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      die(`配置文件顶层不是 JSON 对象，拒绝改写: ${filePath}`);
    }
    return { existed: true, raw, mode: st.mode & 0o777, data: parsed };
  } catch (err) {
    die(`无法解析 JSON 配置，拒绝改写 ${filePath}: ${err.message}`);
  }
};

const writeFileAtomicMode = (filePath, content, mode) => {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const noFollow = constants.O_NOFOLLOW || 0;
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const fd = openSync(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollow, 0o600);
  try {
    writeSync(fd, content, 0, 'utf8');
  } catch (err) {
    closeSync(fd);
    rmSync(tmp, { force: true });
    throw err;
  }
  closeSync(fd);
  try {
    chmodSync(tmp, mode);
    renameSync(tmp, filePath);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
};

const writeJsonAtomic = (filePath, obj, mode) => {
  writeFileAtomicMode(filePath, `${JSON.stringify(obj, null, 2)}\n`, mode);
};

const restoreFileState = (filePath, snap) => {
  try {
    if (snap.existed && snap.raw !== null) {
      writeFileAtomicMode(filePath, snap.raw, snap.mode);
    } else if (!snap.existed && existsSync(filePath)) {
      rmSync(filePath, { force: true });
    }
  } catch (err) {
    process.stderr.write(`回滚配置 ${filePath} 失败: ${err.message}\n`);
  }
};

const isOwnedKnownEntry = (entry) =>
  Boolean(
    entry &&
      typeof entry === 'object' &&
      !Array.isArray(entry) &&
      entry.type === 'directory' &&
      entry.source?.source === 'directory' &&
      typeof entry.source?.path === 'string' &&
      typeof entry.installLocation === 'string' &&
      path.resolve(entry.source.path) === marketDir &&
      path.resolve(entry.installLocation) === marketDir,
  );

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

// Atomically swap two directories on macOS/Linux so an upgrade never exposes a missing marketDir window.
const atomicExchangeDirs = (dirA, dirB) => {
  if (process.platform === 'darwin' || process.platform === 'linux') {
    const py = [
      'import ctypes, os, sys',
      'a, b = os.fsencode(sys.argv[1]), os.fsencode(sys.argv[2])',
      'if sys.platform == "darwin":',
      '  libc = ctypes.CDLL("/usr/lib/libSystem.B.dylib", use_errno=True)',
      '  libc.renamex_np.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]',
      '  libc.renamex_np.restype = ctypes.c_int',
      '  rc = libc.renamex_np(a, b, 0x00000002)',
      'else:',
      '  libc = ctypes.CDLL("libc.so.6", use_errno=True)',
      '  libc.renameat2.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]',
      '  libc.renameat2.restype = ctypes.c_int',
      '  rc = libc.renameat2(-100, a, -100, b, 2)',
      'if rc != 0:',
      '  err = ctypes.get_errno()',
      '  raise OSError(err, os.strerror(err))',
    ].join('\n');
    const res = spawnSync('python3', ['-c', py, dirA, dirB], { encoding: 'utf8' });
    if (res.status === 0) return;
    if (res.error?.code !== 'ENOENT') {
      throw new Error((res.stderr || res.stdout || `atomic exchange failed (exit ${res.status})`).trim());
    }
  }
  const tmp = `${dirB}.swap-${process.pid}-${Date.now()}`;
  renameSync(dirB, tmp);
  try {
    renameSync(dirA, dirB);
  } catch (err) {
    renameSync(tmp, dirB);
    throw err;
  }
  renameSync(tmp, dirA);
};

const normalizeAgentForWorkBuddy = (raw, stem) => {
  const lines = raw.split(/\r?\n/);
  if (lines[0] !== '---') return raw;
  const end = lines.indexOf('---', 1);
  if (end < 0) return raw;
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

const recoverInterruptedUninstall = () => {
  if (existsSync(marketDir) || !existsSync(marketplacesDir)) return;
  const candidates = readdirSync(marketplacesDir)
    .filter((name) => name.startsWith(`${MARKET_NAME}.uninstall-`))
    .sort();
  if (!candidates.length) return;
  const candidate = path.join(marketplacesDir, candidates[candidates.length - 1]);
  const mf = path.join(candidate, MANIFEST_NAME);
  if (existsSync(mf)) {
    try {
      const parsed = JSON.parse(readFileSync(mf, 'utf8'));
      if (parsed?.mode === 'workbuddy-plugin') renameSync(candidate, marketDir);
    } catch (err) {
      process.stderr.write(`忽略不可读的残留卸载目录 ${candidate}: ${err.message}\n`);
    }
  }
};

assertNoSymlinkChain(marketDir, homeDir);
assertNoSymlinkChain(knownMarketplacesFile, homeDir);
assertNoSymlinkChain(settingsFile, homeDir);
assertNoSymlinkChain(lockFile, homeDir);

if (uninstall) {
  const runUninstall = () => {
    if (!dryRun) recoverInterruptedUninstall();
    const hasMarket = verifyExistingMarketDir();
    const known = readJsonObjectSafe(knownMarketplacesFile, {}, 0o644);
    const settings = readJsonObjectSafe(settingsFile, {}, 0o600);
    const hasKnownKey = Object.prototype.hasOwnProperty.call(known.data, MARKET_NAME);
    if (hasKnownKey && !isOwnedKnownEntry(known.data[MARKET_NAME])) {
      die(`检测到外部登记的同名市场 ${MARKET_NAME}（来源非本安装器目录），拒绝卸载并保留原配置。`);
    }
    const hasOwnedKnown = hasKnownKey && isOwnedKnownEntry(known.data[MARKET_NAME]);
    const hasEnabledEntry =
      settings.data.enabledPlugins &&
      typeof settings.data.enabledPlugins === 'object' &&
      !Array.isArray(settings.data.enabledPlugins) &&
      Object.prototype.hasOwnProperty.call(settings.data.enabledPlugins, PLUGIN_ID);

    if (!hasMarket && !hasOwnedKnown) {
      if (hasEnabledEntry) {
        die(`未找到本安装器登记的 ${MARKET_NAME}，但 settings.json 存在 ${PLUGIN_ID}（可能为外部安装），拒绝修改。`);
      }
      process.stdout.write('未找到已安装的 WorkBuddy kelin-stack 原生插件，不动。\n');
      return 3;
    }

    process.stdout.write(`将卸载 WorkBuddy 原生插件市场目录: ${marketDir}\n`);
    if (hasOwnedKnown) process.stdout.write(`将从 ${knownMarketplacesFile} 移除 ${MARKET_NAME}\n`);
    if (hasEnabledEntry) process.stdout.write(`将从 ${settingsFile} 的 enabledPlugins 移除 ${PLUGIN_ID}\n`);
    if (dryRun) {
      process.stdout.write('(dry-run，未删除)\n');
      return 0;
    }

    let movedBackup = '';
    let knownWritten = false;
    let settingsWritten = false;
    try {
      if (hasMarket) {
        movedBackup = `${marketDir}.uninstall-${process.pid}-${Date.now()}`;
        renameSync(marketDir, movedBackup);
      }
      if (hasOwnedKnown) {
        const nextKnown = { ...known.data };
        delete nextKnown[MARKET_NAME];
        writeJsonAtomic(knownMarketplacesFile, nextKnown, known.mode);
        knownWritten = true;
      }
      if (process.env.KELIN_INSTALL_SIMULATE_SETTINGS_FAIL === '1') {
        throw new Error('simulated settings failure during uninstall');
      }
      if (hasEnabledEntry) {
        const nextEnabled = { ...settings.data.enabledPlugins };
        delete nextEnabled[PLUGIN_ID];
        writeJsonAtomic(settingsFile, { ...settings.data, enabledPlugins: nextEnabled }, settings.mode);
        settingsWritten = true;
      }
      if (movedBackup) rmSync(movedBackup, { recursive: true, force: true });
    } catch (err) {
      if (settingsWritten) restoreFileState(settingsFile, settings);
      if (knownWritten) restoreFileState(knownMarketplacesFile, known);
      if (movedBackup && existsSync(movedBackup) && !existsSync(marketDir)) {
        try {
          renameSync(movedBackup, marketDir);
        } catch (restoreErr) {
          process.stderr.write(`回滚卸载目录失败（备份保留在 ${movedBackup}）: ${restoreErr.message}\n`);
        }
      }
      die(`WorkBuddy 卸载失败并已回滚: ${err.message}`);
    }
    process.stdout.write('WorkBuddy 原生插件卸载完成。\n');
    return 0;
  };

  if (dryRun) {
    process.exit(runUninstall());
  } else {
    const release = acquireLock();
    let code = 0;
    try {
      code = runUninstall();
    } finally {
      release();
    }
    process.exit(code);
  }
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
const agentsDir = path.join(repo, 'agents');
const agentFiles = existsSync(agentsDir) ? readdirSync(agentsDir).filter((f) => f.endsWith('.md')).sort() : [];

process.stdout.write('宿主: workbuddy  范围: user（原生插件市场模式）\n');
process.stdout.write(`插件目录: ${path.join(marketDir, 'plugins', PLUGIN_NAME)}\n`);
process.stdout.write(`登记配置: ${knownMarketplacesFile} + ${settingsFile} (${PLUGIN_ID})\n`);
process.stdout.write(
  `包含组件: manifest(.codebuddy-plugin) + ${skillNames.length} skills + ${agentFiles.length} agents + hooks(SessionStart/PreToolUse + run-node.sh) + assets + docs\n`,
);
process.stdout.write('排除项: .git、.kelin、.github、evals、ZCode hooks/hooks.json、Antigravity 根 hooks.json\n');

const validatePreconditions = () => {
  const existed = verifyExistingMarketDir();
  const known = readJsonObjectSafe(knownMarketplacesFile, {}, 0o644);
  if (Object.prototype.hasOwnProperty.call(known.data, MARKET_NAME) && !isOwnedKnownEntry(known.data[MARKET_NAME])) {
    die(`检测到外部登记的同名市场 ${MARKET_NAME}，拒绝覆盖原配置。`);
  }
  const settings = readJsonObjectSafe(settingsFile, {}, 0o600);
  if (
    settings.data.enabledPlugins !== undefined &&
    (typeof settings.data.enabledPlugins !== 'object' || settings.data.enabledPlugins === null || Array.isArray(settings.data.enabledPlugins))
  ) {
    die(`配置文件 enabledPlugins 不是对象，拒绝改写: ${settingsFile}`);
  }
  return { existed, known, settings };
};

validatePreconditions();
if (dryRun) {
  process.stdout.write('(dry-run，未写入)\n');
  process.exit(0);
}

mkdirSync(marketplacesDir, { recursive: true });
const release = acquireLock();
const stage = mkdtempSync(path.join(marketplacesDir, '.kelin-wb-stage-'));
let swapped = false;
let dirCreated = false;
let knownWritten = false;
let settingsWritten = false;
let knownSnap = null;
let settingsSnap = null;

try {
  const stageMarketMetaDir = path.join(stage, '.codebuddy-plugin');
  const stagePluginDir = path.join(stage, 'plugins', PLUGIN_NAME);
  mkdirSync(stageMarketMetaDir, { recursive: true });
  mkdirSync(path.join(stagePluginDir, '.codebuddy-plugin'), { recursive: true });
  mkdirSync(path.join(stagePluginDir, 'hooks'), { recursive: true });
  mkdirSync(path.join(stagePluginDir, 'skills'), { recursive: true });
  mkdirSync(path.join(stagePluginDir, 'agents'), { recursive: true });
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

  // Drop custom "hooks" path in staged plugin because hooks/workbuddy-hooks.json is installed at default hooks/hooks.json.
  const stagedMeta = { ...meta };
  delete stagedMeta.hooks;
  writeFileSync(path.join(stagePluginDir, '.codebuddy-plugin', 'plugin.json'), `${JSON.stringify(stagedMeta, null, 2)}\n`, 'utf8');

  cpSync(wbHooksPath, path.join(stagePluginDir, 'hooks', 'hooks.json'));
  cpSync(runNodePath, path.join(stagePluginDir, 'hooks', 'run-node.sh'));
  chmodSync(path.join(stagePluginDir, 'hooks', 'run-node.sh'), 0o755);
  cpSync(path.join(repo, 'hooks', 'session-start.mjs'), path.join(stagePluginDir, 'hooks', 'session-start.mjs'));
  cpSync(path.join(repo, 'hooks', 'pre-tool-use.mjs'), path.join(stagePluginDir, 'hooks', 'pre-tool-use.mjs'));

  for (const name of skillNames) {
    cpSync(path.join(skillsDir, name), path.join(stagePluginDir, 'skills', name), { recursive: true });
  }
  for (const file of agentFiles) {
    const stem = path.basename(file, '.md');
    const body = readFileSync(path.join(agentsDir, file), 'utf8');
    writeFileSync(path.join(stagePluginDir, 'agents', file), normalizeAgentForWorkBuddy(body, stem), 'utf8');
  }
  if (existsSync(path.join(repo, 'assets', 'logo.svg'))) {
    cpSync(path.join(repo, 'assets', 'logo.svg'), path.join(stagePluginDir, 'assets', 'logo.svg'));
  }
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

  // Recover any interrupted uninstall and re-read configs under lock immediately before commit.
  recoverInterruptedUninstall();
  const latest = validatePreconditions();
  knownSnap = latest.known;
  settingsSnap = latest.settings;

  if (latest.existed) {
    atomicExchangeDirs(stage, marketDir);
    swapped = true;
  } else {
    renameSync(stage, marketDir);
    dirCreated = true;
  }
  if (process.env.KELIN_INSTALL_SIMULATE_SWAP_FAIL === '1') {
    throw new Error('simulated post-swap failure');
  }

  const nextKnown = {
    ...knownSnap.data,
    [MARKET_NAME]: {
      type: 'directory',
      source: { source: 'directory', path: marketDir },
      installLocation: marketDir,
      description: 'Kelin Stack：把活干扎实的工作流插件',
      lastUpdated: new Date().toISOString(),
      autoUpdate: false,
    },
  };
  writeJsonAtomic(knownMarketplacesFile, nextKnown, knownSnap.mode);
  knownWritten = true;

  if (process.env.KELIN_INSTALL_SIMULATE_SETTINGS_FAIL === '1') {
    throw new Error('simulated settings write failure');
  }

  const nextEnabled =
    settingsSnap.data.enabledPlugins && typeof settingsSnap.data.enabledPlugins === 'object'
      ? { ...settingsSnap.data.enabledPlugins }
      : {};
  nextEnabled[PLUGIN_ID] = true;
  writeJsonAtomic(settingsFile, { ...settingsSnap.data, enabledPlugins: nextEnabled }, settingsSnap.mode);
  settingsWritten = true;

  // Delete old backup only after directory swap and both config files have committed cleanly.
  if (swapped) rmSync(stage, { recursive: true, force: true });
} catch (err) {
  if (settingsWritten && settingsSnap) restoreFileState(settingsFile, settingsSnap);
  if (knownWritten && knownSnap) restoreFileState(knownMarketplacesFile, knownSnap);
  if (swapped) {
    try {
      atomicExchangeDirs(stage, marketDir);
    } catch (restoreErr) {
      process.stderr.write(`回滚原子目录交换失败（旧版保留在 ${stage}）: ${restoreErr.message}\n`);
    }
    rmSync(stage, { recursive: true, force: true });
  } else {
    if (dirCreated) rmSync(marketDir, { recursive: true, force: true });
    rmSync(stage, { recursive: true, force: true });
  }
  release();
  die(`WorkBuddy 安装失败并已回滚: ${err.message}`);
}

release();
process.stdout.write(`已安装 WorkBuddy 原生完全体插件到: ${path.join(marketDir, 'plugins', PLUGIN_NAME)}\n`);
process.stdout.write(`已登记市场与启用项: ${PLUGIN_ID}（重启 WorkBuddy 生效）\n`);
