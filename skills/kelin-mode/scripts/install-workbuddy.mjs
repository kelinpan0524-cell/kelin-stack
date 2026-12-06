#!/usr/bin/env node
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
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const MARKET_NAME = 'kelin-stack-market';
const PLUGIN_NAME = 'kelin-stack';
const PLUGIN_ID = `${PLUGIN_NAME}@${MARKET_NAME}`;
const MANIFEST_NAME = '.kelin-install.json';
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
    if (st.isSymbolicLink()) die(`拒绝通过符号链接写入: ${cur}`);
  }
  if (existsSync(normRoot)) {
    const existingAncestor = (() => {
      let p = normTarget;
      while (p !== normRoot && !existsSync(p)) p = path.dirname(p);
      return p;
    })();
    const realRoot = realpathSync(normRoot);
    const realAnc = realpathSync(existingAncestor);
    if (realAnc !== realRoot && !realAnc.startsWith(`${realRoot}${path.sep}`)) {
      die(`拒绝写入目录逃逸路径: ${targetPath}`);
    }
  }
};

const readJsonObjectSafe = (filePath, fallback) => {
  const st = lstatSync(filePath, { throwIfNoEntry: false });
  if (!st) return { existed: false, data: fallback };
  if (st.isSymbolicLink() || !st.isFile()) die(`拒绝写入非普通文件或符号链接: ${filePath}`);
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      die(`配置文件顶层不是 JSON 对象，拒绝改写: ${filePath}`);
    }
    return { existed: true, data: parsed };
  } catch (err) {
    die(`无法解析 JSON 配置，拒绝改写 ${filePath}: ${err.message}`);
  }
};

const writeJsonAtomic = (filePath, obj) => {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
  try {
    renameSync(tmp, filePath);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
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

assertNoSymlinkChain(marketDir, homeDir);
assertNoSymlinkChain(knownMarketplacesFile, homeDir);
assertNoSymlinkChain(settingsFile, homeDir);

if (uninstall) {
  const hasMarket = verifyExistingMarketDir();
  const known = readJsonObjectSafe(knownMarketplacesFile, {});
  const settings = readJsonObjectSafe(settingsFile, {});
  const hasKnownEntry = Object.prototype.hasOwnProperty.call(known.data, MARKET_NAME);
  const hasEnabledEntry =
    settings.data.enabledPlugins &&
    typeof settings.data.enabledPlugins === 'object' &&
    !Array.isArray(settings.data.enabledPlugins) &&
    Object.prototype.hasOwnProperty.call(settings.data.enabledPlugins, PLUGIN_ID);

  if (!hasMarket && !hasKnownEntry && !hasEnabledEntry) {
    process.stdout.write('未找到已安装的 WorkBuddy kelin-stack 原生插件，不动。\n');
    process.exit(3);
  }
  process.stdout.write(`将卸载 WorkBuddy 原生插件市场目录: ${marketDir}\n`);
  if (hasKnownEntry) process.stdout.write(`将从 ${knownMarketplacesFile} 移除 ${MARKET_NAME}\n`);
  if (hasEnabledEntry) process.stdout.write(`将从 ${settingsFile} 的 enabledPlugins 移除 ${PLUGIN_ID}\n`);
  if (dryRun) {
    process.stdout.write('(dry-run，未删除)\n');
    process.exit(0);
  }
  if (hasMarket) rmSync(marketDir, { recursive: true, force: true });
  if (hasKnownEntry) {
    delete known.data[MARKET_NAME];
    writeJsonAtomic(knownMarketplacesFile, known.data);
  }
  if (hasEnabledEntry) {
    delete settings.data.enabledPlugins[PLUGIN_ID];
    writeJsonAtomic(settingsFile, settings.data);
  }
  process.stdout.write('WorkBuddy 原生插件卸载完成。\n');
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
const agentsDir = path.join(repo, 'agents');
const agentFiles = existsSync(agentsDir) ? readdirSync(agentsDir).filter((f) => f.endsWith('.md')).sort() : [];

process.stdout.write('宿主: workbuddy  范围: user（原生插件市场模式）\n');
process.stdout.write(`插件目录: ${path.join(marketDir, 'plugins', PLUGIN_NAME)}\n`);
process.stdout.write(`登记配置: ${knownMarketplacesFile} + ${settingsFile} (${PLUGIN_ID})\n`);
process.stdout.write(
  `包含组件: manifest(.codebuddy-plugin) + ${skillNames.length} skills + ${agentFiles.length} agents + hooks(SessionStart/PreToolUse + run-node.sh) + rules/kelin-stack.mdc + assets + docs\n`,
);
process.stdout.write('排除项: .git、.kelin、.github、evals、ZCode hooks/hooks.json、Antigravity 根 hooks.json\n');

// Validate target state & existing JSON before dry-run exits so failures surface early
const existed = verifyExistingMarketDir();
const known = readJsonObjectSafe(knownMarketplacesFile, {});
const settings = readJsonObjectSafe(settingsFile, {});
if (settings.data.enabledPlugins !== undefined && (typeof settings.data.enabledPlugins !== 'object' || settings.data.enabledPlugins === null || Array.isArray(settings.data.enabledPlugins))) {
  die(`配置文件 enabledPlugins 不是对象，拒绝改写: ${settingsFile}`);
}

if (dryRun) {
  process.stdout.write('(dry-run，未写入)\n');
  process.exit(0);
}

mkdirSync(marketplacesDir, { recursive: true });
const stage = mkdtempSync(path.join(marketplacesDir, '.kelin-wb-stage-'));
let backupDir = '';
try {
  const stageMarketMetaDir = path.join(stage, '.codebuddy-plugin');
  const stagePluginDir = path.join(stage, 'plugins', PLUGIN_NAME);
  mkdirSync(stageMarketMetaDir, { recursive: true });
  mkdirSync(path.join(stagePluginDir, '.codebuddy-plugin'), { recursive: true });
  mkdirSync(path.join(stagePluginDir, 'hooks'), { recursive: true });
  mkdirSync(path.join(stagePluginDir, 'skills'), { recursive: true });
  mkdirSync(path.join(stagePluginDir, 'agents'), { recursive: true });
  mkdirSync(path.join(stagePluginDir, 'rules'), { recursive: true });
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

  const rulesAgentsPath = path.join(repo, 'rules', 'AGENTS.md');
  if (existsSync(rulesAgentsPath)) {
    const rulesBody = readFileSync(rulesAgentsPath, 'utf8').trim();
    const mdc = [
      '---',
      'description: Kelin Stack workflow guardrails and phase routing',
      'globs: **/*',
      'alwaysApply: true',
      'enabled: true',
      '---',
      '',
      rulesBody,
      '',
    ].join('\n');
    writeFileSync(path.join(stagePluginDir, 'rules', 'kelin-stack.mdc'), mdc, 'utf8');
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

  if (process.env.KELIN_INSTALL_SIMULATE_SWAP_FAIL === '1') {
    throw new Error('simulated swap failure');
  }

  if (existed) {
    backupDir = `${marketDir}.bak-${process.pid}-${Date.now()}`;
    renameSync(marketDir, backupDir);
    try {
      renameSync(stage, marketDir);
    } catch (swapErr) {
      renameSync(backupDir, marketDir);
      backupDir = '';
      throw swapErr;
    }
    rmSync(backupDir, { recursive: true, force: true });
    backupDir = '';
  } else {
    renameSync(stage, marketDir);
  }

  known.data[MARKET_NAME] = {
    type: 'directory',
    source: { source: 'directory', path: marketDir },
    installLocation: marketDir,
    description: 'Kelin Stack：把活干扎实的工作流插件',
    lastUpdated: new Date().toISOString(),
    autoUpdate: false,
  };
  writeJsonAtomic(knownMarketplacesFile, known.data);

  const enabled = settings.data.enabledPlugins && typeof settings.data.enabledPlugins === 'object' ? { ...settings.data.enabledPlugins } : {};
  enabled[PLUGIN_ID] = true;
  settings.data.enabledPlugins = enabled;
  writeJsonAtomic(settingsFile, settings.data);
} catch (err) {
  rmSync(stage, { recursive: true, force: true });
  if (backupDir && existsSync(backupDir) && !existsSync(marketDir)) {
    try {
      renameSync(backupDir, marketDir);
    } catch (restoreErr) {
      process.stderr.write(`回滚旧版目录失败（备份保留在 ${backupDir}）: ${restoreErr.message}\n`);
    }
  }
  die(`WorkBuddy 安装失败: ${err.message}`);
}

process.stdout.write(`已安装 WorkBuddy 原生完全体插件到: ${path.join(marketDir, 'plugins', PLUGIN_NAME)}\n`);
process.stdout.write(`已登记市场与启用项: ${PLUGIN_ID}（重启 WorkBuddy 生效）\n`);
