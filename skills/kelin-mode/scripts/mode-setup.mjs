import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { findVerifySkillsInRoot } from './mode-route.mjs';
import {
  assertSafeWriteTarget,
  isGitRepo,
  modeCmd,
  parseJsonSafe,
  SKILLS_DIR,
  stageContext,
  VALID_HOSTS,
  WORKFLOW_MARKER,
} from './mode-state.mjs';

const detectHost = (explicit) => {
  if (explicit) return explicit;
  if (process.env.ZCODE_PLUGIN_ROOT) return 'zcode';
  if (process.env.CODEBUDDY_PLUGIN_ROOT || process.env.WORKBUDDY_PLUGIN_ROOT) return 'workbuddy';
  if (process.env.HERMES_PLUGIN_ROOT) return 'hermes';
  if (process.env.PLUGIN_ROOT) return 'antigravity';
  if (existsSync(path.join(homedir(), '.gemini', 'config', 'plugins', 'kelin-stack'))) return 'antigravity';
  if (existsSync(path.join(homedir(), '.workbuddy', 'plugins', 'marketplaces', 'kelin-stack-market'))) return 'workbuddy';
  const hermesBase = (process.env.HERMES_HOME || '').trim() || path.join(homedir(), '.hermes');
  if (existsSync(path.join(hermesBase, 'plugins', 'kelin-stack'))) return 'hermes';
  if (existsSync(path.join(homedir(), '.codex'))) return 'codex';
  return 'zcode';
};

export function runSetup({ root = process.cwd(), host = '', apply = false, withVerifyApp = false, withPrecommit = false, withReviewPolicy = false } = {}) {
  const dirRoot = path.resolve(root);
  const targetHost = detectHost(host);
  if (!VALID_HOSTS.has(targetHost)) {
    return { ok: false, error: `--host must be one of ${[...VALID_HOSTS].join(', ')}` };
  }

  const actions = [];
  const checks = [];
  const nextSteps = [];
  const pushCheck = (id, status, detail, extra = {}) => checks.push({ id, status, detail, ...extra });

  const agentsFile = path.join(dirRoot, 'AGENTS.md');
  const gitignoreFile = path.join(dirRoot, '.gitignore');
  const policyFile = path.join(dirRoot, 'kelin-policy.json');
  const reviewPolicyFile = path.join(dirRoot, 'REVIEW.md');
  try {
    assertSafeWriteTarget(dirRoot, agentsFile);
    assertSafeWriteTarget(dirRoot, gitignoreFile);
    assertSafeWriteTarget(dirRoot, policyFile);
    if (withReviewPolicy && !existsSync(reviewPolicyFile)) {
      assertSafeWriteTarget(dirRoot, reviewPolicyFile);
    }
  } catch (error) {
    return { ok: false, error: error.message, applied: false, root: dirRoot, host: targetHost, checks, actions, nextSteps };
  }
  const agentsExists = existsSync(agentsFile);
  const agentsText = agentsExists ? readFileSync(agentsFile, 'utf8') : '';
  const hasWorkflow = agentsExists && agentsText.includes(WORKFLOW_MARKER);
  const ensureWfScript = path.join(SKILLS_DIR, 'kelin-agents', 'scripts', 'ensure-workflow.mjs');
  if (hasWorkflow) {
    pushCheck('agents-workflow', 'ready', 'AGENTS.md 已包含 kelin 工作流块');
  } else if (!existsSync(ensureWfScript)) {
    pushCheck('agents-workflow', 'unavailable', '未安装 kelin-agents（缺少 ensure-workflow.mjs）');
  } else if (apply) {
    const res = spawnSync(process.execPath, [ensureWfScript, agentsFile], { encoding: 'utf8' });
    const parsed = parseJsonSafe(res.stdout);
    const action = (parsed.ok && parsed.value?.action) || (res.status === 0 ? 'applied' : 'failed');
    pushCheck('agents-workflow', res.status === 0 ? 'applied' : 'error', res.status === 0 ? `已更新 AGENTS.md (${action})` : (res.stderr || res.stdout).trim().slice(0, 160));
    if (res.status === 0) actions.push({ step: 'ensure-workflow', file: 'AGENTS.md', action });
  } else {
    pushCheck('agents-workflow', 'missing', agentsExists ? 'AGENTS.md 缺少 kelin 工作流块' : '缺少 AGENTS.md，将在 --apply 时创建骨架');
    actions.push({ step: 'ensure-workflow', file: 'AGENTS.md', action: agentsExists ? 'would-append' : 'would-create' });
  }

  const isGit = isGitRepo(dirRoot);
  const giText = existsSync(gitignoreFile) ? readFileSync(gitignoreFile, 'utf8') : '';
  const runtimeIgnored = isGit
    ? spawnSync('git', ['-C', dirRoot, 'check-ignore', '-q', '.kelin/state.json'], { encoding: 'utf8' }).status === 0
    : /^\s*\/?\.kelin(?:\/\*?)?\s*$/m.test(giText);
  const ciUnignored = isGit
    ? spawnSync('git', ['-C', dirRoot, 'check-ignore', '-q', '.kelin/ci/agents-check.mjs'], { encoding: 'utf8' }).status !== 0
    : (!/^\s*\/?\.kelin\/?\s*$/m.test(giText) || /^\s*!\/?\.kelin\/ci\/\s*$/m.test(giText));
  if (runtimeIgnored && ciUnignored) {
    pushCheck('gitignore', 'ready', '.gitignore 已忽略 .kelin/*（保留 !.kelin/ci/ 可追踪）');
  } else if (apply) {
    let nextGi = giText.replace(/^\s*\/?\.kelin\/?\s*$/gm, '.kelin/*');
    if (nextGi && !nextGi.endsWith('\n')) nextGi += '\n';
    if (!/^\s*\/?\.kelin\/\*\s*$/m.test(nextGi)) nextGi += '.kelin/*\n';
    if (!/^\s*!\/?\.kelin\/ci\/\s*$/m.test(nextGi)) nextGi += '!.kelin/ci/\n';
    writeFileSync(gitignoreFile, nextGi);
    const verifiedRuntime = !isGit || spawnSync('git', ['-C', dirRoot, 'check-ignore', '-q', '.kelin/state.json'], { encoding: 'utf8' }).status === 0;
    const verifiedCi = !isGit || spawnSync('git', ['-C', dirRoot, 'check-ignore', '-q', '.kelin/ci/agents-check.mjs'], { encoding: 'utf8' }).status !== 0;
    if (!verifiedRuntime || !verifiedCi) {
      pushCheck('gitignore', 'error', '写入 .gitignore 后 git check-ignore 校验仍未放行 .kelin/ci/ 或未忽略 .kelin/state.json');
    } else {
      pushCheck('gitignore', 'applied', '已配置 .gitignore 规则（.kelin/* 且保留 !.kelin/ci/）');
      actions.push({ step: 'gitignore', file: '.gitignore', action: 'added-kelin' });
    }
  } else {
    pushCheck('gitignore', 'missing', runtimeIgnored ? '.gitignore 阻断了 .kelin/ci/ 追踪，建议改为 .kelin/* + !.kelin/ci/' : '.gitignore 尚未忽略 .kelin/*');
    actions.push({ step: 'gitignore', file: '.gitignore', action: 'would-add-kelin' });
  }

  const policyCheckScript = path.join(SKILLS_DIR, 'kelin-mode', 'scripts', 'policy-check.mjs');
  if (existsSync(policyFile)) {
    const pCheck = spawnSync(process.execPath, [policyCheckScript, policyFile], { encoding: 'utf8' });
    const parsedP = parseJsonSafe(pCheck.stdout);
    const validPolicy = pCheck.status === 0 && parsedP.ok && parsedP.value?.ok === true;
    pushCheck('policy', validPolicy ? 'ready' : 'error', validPolicy ? '已配置且校验通过 kelin-policy.json' : `kelin-policy.json 无效: ${(pCheck.stderr || parsedP.value?.problems?.join('; ') || 'parse error').slice(0, 140)}`);
  } else if (apply) {
    copyFileSync(path.join(SKILLS_DIR, 'kelin-mode', 'templates', 'kelin-policy.json'), policyFile);
    pushCheck('policy', 'applied', '已生成默认边界策略 kelin-policy.json');
    actions.push({ step: 'policy', file: 'kelin-policy.json', action: 'created' });
  } else {
    pushCheck('policy', 'missing', '尚未创建 kelin-policy.json（将复制安全默认模板）');
    actions.push({ step: 'policy', file: 'kelin-policy.json', action: 'would-create' });
  }

  const reviewPolicyTpl = path.join(SKILLS_DIR, 'kelin-mode', 'templates', 'REVIEW.md');
  if (existsSync(reviewPolicyFile)) {
    pushCheck('review-policy', 'ready', '已配置仓库审查契约 REVIEW.md');
  } else if (withReviewPolicy && apply) {
    if (!existsSync(reviewPolicyTpl)) {
      pushCheck('review-policy', 'error', '缺少模板 skills/kelin-mode/templates/REVIEW.md');
    } else {
      copyFileSync(reviewPolicyTpl, reviewPolicyFile);
      pushCheck('review-policy', 'applied', '已生成仓库审查契约 REVIEW.md（防审查钻牛角尖）');
      actions.push({ step: 'review-policy', file: 'REVIEW.md', action: 'created' });
    }
  } else if (withReviewPolicy) {
    pushCheck('review-policy', 'missing', '尚未创建 REVIEW.md（将复制防钻牛角尖审查契约模板）');
    actions.push({ step: 'review-policy', file: 'REVIEW.md', action: 'would-create' });
  } else {
    pushCheck('review-policy', 'optional', '尚未创建 REVIEW.md（可加 --with-review-policy 生成审查契约）');
  }

  const existingVerify = findVerifySkillsInRoot(dirRoot);
  const genScript = path.join(SKILLS_DIR, 'kelin-verify-app', 'scripts', 'generate.mjs');
  if (withVerifyApp) {
    if (!existsSync(genScript)) {
      pushCheck('verify-app', 'unavailable', '未安装 kelin-verify-app（缺少 generate.mjs）');
    } else {
      const outDir = targetHost === 'zcode'
        ? path.join(dirRoot, '.zcode', 'skills')
        : targetHost === 'workbuddy'
          ? path.join(dirRoot, '.workbuddy', 'skills')
          : targetHost === 'hermes'
            ? path.join(dirRoot, '.hermes', 'skills')
            : path.join(dirRoot, '.agents', 'skills');
      const genArgs = apply ? ['--root', dirRoot, '--out', outDir, '--write', '--sync'] : ['--root', dirRoot, '--out', outDir];
      const res = spawnSync(process.execPath, [genScript, ...genArgs], { encoding: 'utf8' });
      const detail = res.status === 0 ? (apply ? '已同步本地 verify-* 验证手册' : '可生成本地 verify-* 验证手册') : (res.stderr || res.stdout).trim().slice(0, 160);
      pushCheck('verify-app', res.status === 0 ? (apply ? 'applied' : 'preview') : 'error', detail);
      if (res.status === 0) actions.push({ step: 'verify-app', outDir: path.relative(dirRoot, outDir), action: apply ? 'synced' : 'would-sync' });
    }
  } else {
    pushCheck('verify-app', existingVerify.length ? 'ready' : 'optional', existingVerify.length ? `已发现本地验证: ${existingVerify.join(', ')}` : '尚未生成本地 verify-*（可加 --with-verify-app）');
  }

  const precommitScript = path.join(SKILLS_DIR, 'kelin-ci', 'scripts', 'install-precommit.mjs');
  if (!isGit) {
    pushCheck('precommit', 'skipped', '当前目录不是 Git 仓库，跳过提交前检查');
  } else if (!existsSync(precommitScript)) {
    pushCheck('precommit', 'unavailable', '未安装 kelin-ci（缺少 install-precommit.mjs）');
  } else {
    const preCheck = spawnSync(process.execPath, [precommitScript, dirRoot, '--check'], { encoding: 'utf8' });
    const parsedPre = parseJsonSafe(preCheck.stdout);
    const preAction = (parsedPre.ok && parsedPre.value?.action) || 'missing';
    if (preAction === 'installed') {
      pushCheck('precommit', 'ready', '已安装 kelin pre-commit 检查');
    } else if (preAction === 'foreign') {
      pushCheck('precommit', 'preserved', '检测到已有自定义 pre-commit，保持不覆盖');
    } else if (withPrecommit && apply) {
      const ins = spawnSync(process.execPath, [precommitScript, dirRoot], { encoding: 'utf8' });
      pushCheck('precommit', ins.status === 0 ? 'applied' : 'error', ins.status === 0 ? '已安装 kelin pre-commit 检查' : (ins.stderr || ins.stdout).trim().slice(0, 160));
      if (ins.status === 0) actions.push({ step: 'precommit', file: '.git/hooks/pre-commit', action: 'installed' });
    } else if (withPrecommit) {
      pushCheck('precommit', 'missing', '尚未安装提交前防误提交检查');
      actions.push({ step: 'precommit', file: '.git/hooks/pre-commit', action: 'would-install' });
    } else {
      pushCheck('precommit', 'optional', '尚未安装提交前防误提交检查（可加 --with-precommit）');
    }
  }

  let budgetInfo = null;
  const budgetRes = spawnSync(process.execPath, [path.join(SKILLS_DIR, 'kelin-mode', 'scripts', 'budget.mjs')], { encoding: 'utf8' });
  if (budgetRes.status === 0) {
    const parsedBudget = parseJsonSafe(budgetRes.stdout);
    budgetInfo = parsedBudget.ok ? parsedBudget.value : null;
  }
  pushCheck('budget', budgetInfo ? 'ready' : 'unknown', budgetInfo ? `建议最多并发 ${budgetInfo.maxAgents} 个工程子代理（只读搜索最多 ${budgetInfo.maxSearchAgents ?? budgetInfo.maxAgents} 个）` : '未能读取内存预算');

  const safetyEnv = (process.env.KELIN_SAFETY || '').trim().toLowerCase();
  const safetyFile = path.join(homedir(), '.kelin', 'safety.mode');
  const safetyVal = safetyEnv || (existsSync(safetyFile) ? readFileSync(safetyFile, 'utf8').trim().toLowerCase() : '');
  const safetyMode = safetyVal || 'off';
  const safetyEnableCmd = safetyEnv === 'off'
    ? 'unset KELIN_SAFETY && mkdir -p ~/.kelin && echo relaxed > ~/.kelin/safety.mode'
    : 'mkdir -p ~/.kelin && echo relaxed > ~/.kelin/safety.mode';
  const safetyDormant = safetyMode === 'off';
  pushCheck(
    'safety',
    safetyMode,
    safetyDormant
      ? `PreToolUse 安全模式=off（当前休眠，未拦截高危命令；可选启用 relaxed 拦灾难级、放行普通高危，strict 拦灾难级并提示确认高危：${safetyEnableCmd}）`
      : `PreToolUse 安全模式=${safetyMode}（relaxed 拦灾难级、放行普通高危，strict 拦灾难级并提示确认高危；设 off 可关闭）`,
    safetyDormant ? { enableCommand: safetyEnableCmd } : {},
  );

  const delegateFile = path.join(homedir(), '.kelin', 'delegate.json');
  pushCheck('delegate', existsSync(delegateFile) ? 'ready' : 'optional', existsSync(delegateFile) ? '已配置 ~/.kelin/delegate.json 审查委托' : '未配置 ~/.kelin/delegate.json（可选）');

  const applyFlags = ['setup', '--root', dirRoot, '--host', targetHost, '--apply'];
  if (withVerifyApp) applyFlags.push('--with-verify-app');
  if (withPrecommit) applyFlags.push('--with-precommit');
  if (withReviewPolicy) applyFlags.push('--with-review-policy');
  const applyArgs = !apply && actions.length ? applyFlags : null;
  const applyCommand = applyArgs ? modeCmd(applyArgs) : null;
  if (applyCommand) nextSteps.push(`确认无误后执行：${applyCommand}`);
  if (!existingVerify.length && !withVerifyApp) nextSteps.push('需要一键生成项目验收手册时可附带 --with-verify-app');
  if (safetyDormant) nextSteps.push(`可选启用高危命令防护（默认休眠）：${safetyEnableCmd}`);
  const routeSample = modeCmd(['route', '--task', '你的需求', '--root', dirRoot]);
  nextSteps.push(`开始做任务前，直接描述你的目标或运行：${routeSample}`);

  const readyCount = checks.filter((c) => c.status === 'ready' || c.status === 'applied').length;
  return {
    ok: checks.every((c) => c.status !== 'error'),
    applied: Boolean(apply),
    root: dirRoot,
    host: targetHost,
    ...stageContext('intake', targetHost),
    checks,
    actions,
    applyCommand,
    applyArgs,
    nextSteps,
    summary: apply ? `接入配置已执行（${readyCount}/${checks.length} 项就绪）` : `预览完成（未改动文件，${actions.length} 项待应用）`,
  };
}
