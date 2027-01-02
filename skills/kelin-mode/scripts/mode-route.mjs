import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { intent } from './mode-route-intent.mjs';
import {
  hasCrossModuleHint,
  hasSubstantiveRisk,
  modeCmd,
  MODES,
  parseJsonSafe,
  PHASE_TABLE,
  phaseMeta,
  phasesFor,
  resolvePhase,
  stageContext,
  WORKFLOW_MARKER,
} from './mode-state.mjs';

export const findVerifySkillsInRoot = (projectRoot) => {
  const found = [];
  for (const rel of ['.zcode/skills', '.agents/skills', '.workbuddy/skills', '.codebuddy/skills', '.hermes/skills']) {
    const base = path.join(projectRoot, rel);
    if (!existsSync(base) || !statSync(base).isDirectory()) continue;
    for (const name of readdirSync(base)) {
      if (/^verify-[a-z0-9][a-z0-9-]{0,62}$/.test(name) && existsSync(path.join(base, name, 'SKILL.md'))) {
        found.push(`${rel}/${name}`);
      }
    }
  }
  return [...new Set(found)].sort();
};

export function routeTask(task, projectRoot = process.cwd(), host = '') {
  const root = path.resolve(projectRoot);
  const text = String(task || '').trim();
  const statePath = path.join(root, '.kelin', 'state.json');
  let resume = null;
  if (existsSync(statePath)) {
    const parsedState = parseJsonSafe(readFileSync(statePath, 'utf8'));
    const existing = parsedState.ok ? parsedState.value : null;
    if (existing && typeof existing === 'object' && MODES.includes(existing.mode) && existing.phase) {
      const resolvedPhase = resolvePhase(existing.mode, existing.phase);
      if (resolvedPhase !== 'done' && PHASE_TABLE[resolvedPhase]) {
        const meta = phaseMeta(resolvedPhase, existing.mode);
        resume = { mode: existing.mode, phase: resolvedPhase, activeSkills: meta.activeSkills, humanSummary: meta.humanSummary };
      }
    }
  }

  const agentsFile = path.join(root, 'AGENTS.md');
  const hasWorkflow = existsSync(agentsFile) && readFileSync(agentsFile, 'utf8').includes(WORKFLOW_MARKER);
  const needsSetup = !hasWorkflow;
  const verifySkills = findVerifySkillsInRoot(root);

  const { explicitReadOnly, hasWriteIntent, isExplicitSetup, isAudit, isExplicitDeepSearch, isInvestigateCue, isPureQuestion } = intent(text);
  const isBabysit = /(盯\s*pr|盯着.*pr|看下\s*pr|守\s*pr|pr\s*评论|修\s*ci|ci\s*挂了|ci\s*红了|分支清理|清理分支|工作树清理|哪些分支能删|\bbabysit\b|\bwatch\s+pr\b|\bworktree\s+cleanup\b)/i.test(text);
  const isPrototype = !/(?:产品原型|原型图|按原型|照着?原型|demo\s*环境)/i.test(text)
    && /(?:(?:做个?|写个?|搭个?|出个?|先做|快速|最小|抛弃式)\s*原型|原型验证|(?:做个?|写个?|搭个?)\s*demo\b|\bdemo\s*(?:验证|样板|页面)|\bprototype\b|\bpoc\b|最小探针|真探针|先试一下|验证方案可行性|草稿样板|抛弃式)/i.test(text);
  const isPause = /(安全暂停|暂停一下|留个交接|保存现场|先停一下|\bpause[- ]?safely\b)/i.test(text);
  const isPureContinue = /^(继续|接着|continue|resume)$/i.test(text);
  const isPickup = /(接着上次|我们做到哪了|做到哪了|重建现场|恢复上次|\bsession[- ]?pickup\b|\bpick\s+up\s+where\b)/i.test(text)
    || (/接手/.test(text) && !/(祖传|老仓库|重构|迁移)/.test(text) && !hasWriteIntent);

  let mode = 'feature';
  let playbook = 'feature';
  let reason = '多步新需求，走标准规划、实现、验收与自审流程';
  if (isExplicitSetup) {
    mode = 'setup';
    playbook = 'setup';
    reason = '需要初始化或检查项目的 kelin-stack 接入环境';
  } else if (isAudit) {
    mode = 'audit';
    playbook = 'audit';
    reason = '只做全仓只读审查并出覆盖声明，不直接改代码';
  } else if (explicitReadOnly) {
    mode = 'investigate';
    playbook = 'investigate';
    reason = '明确要求只读，走只读调研剧本，输出带文件证据的结论且不改代码不建分支';
  } else if (isPureQuestion && !hasWriteIntent) {
    mode = 'investigate';
    playbook = 'investigate';
    reason = '纯问题询问且未明确要求改动，先走只读调研（不改代码也不建分支）';
  } else if (isBabysit) {
    mode = 'babysit';
    playbook = 'babysit';
    reason = '值守已开 PR 的 CI、评审评论或清理已合分支，走轻量 PR 值守剧本';
  } else if (isPrototype) {
    mode = 'prototype';
    playbook = 'prototype';
    reason = '做抛弃式最小原型或真探针验证方向，不走重型交付门禁';
  } else if (isInvestigateCue && !hasWriteIntent) {
    mode = 'investigate';
    playbook = 'investigate';
    reason = '只读调研与原理查证，输出带文件证据的解释或对比，不改代码也不建分支';
  } else if (/只读|\bread[- ]?only\b/i.test(text) && !hasWriteIntent) {
    mode = 'investigate';
    playbook = 'investigate';
    reason = '含只读约束且未明确要求改动，先走只读调研（如需动手实施请明确说明）';
  } else if (isPause) {
    mode = resume ? resume.mode : 'resume';
    playbook = 'pause';
    reason = resume
      ? `暂停当前 ${resume.mode} 流程（${resume.phase} 阶段），整理干净交接点`
      : '整理当前工作区状态并留下安全暂停交接单';
  } else if (isPureContinue || isPickup) {
    mode = resume ? resume.mode : 'resume';
    playbook = 'resume';
    reason = resume
      ? `续接未完成的 ${resume.mode} 流程（当前在 ${resume.phase} 阶段）`
      : '从提交历史与现状重建现场，定位下一步续跑入口';
  } else if (/(老仓库|祖传|重构|迁移|\blegacy\b|\brefactor\b|\bmigrat(?:e|ion)\b|跨仓|多仓库)/i.test(text)) {
    mode = 'legacy';
    playbook = 'legacy';
    reason = '老项目/迁移/跨仓改造，需先建功能地图与基线再切片实施';
  } else if (/(修复|修\s*bug|\bfix\b|报错|失败|崩溃|异常|500|回归|闪退|卡死|修一下)/i.test(text)) {
    mode = 'fix';
    playbook = 'fix';
    reason = '修 bug 或异常回归，走复现测试 + 防再犯加固链路';
  } else if (/(改个文案|改一行|单个文件|typo|错别字|小修|样式微调|\blight\b)/i.test(text)) {
    if (hasSubstantiveRisk(text)) {
      mode = 'feature';
      playbook = 'feature';
      reason = '涉及跨模块/多文件/权限/数据或高风险路径，自动升级标准规划与独立复审流程';
    } else {
      mode = 'light';
      playbook = 'light';
      reason = '单文件低风险小改动，免计划快速修改并走验收与交付预检';
    }
  }

  if (mode === 'setup') {
    const setupArgs = ['setup', '--root', root];
    return {
      ok: true,
      mode: 'setup',
      playbook: 'setup',
      readOnly: false,
      firstPhase: 'setup',
      ...stageContext('intake', host),
      phases: ['setup'],
      activeSkills: ['kelin-agents', 'kelin-ci', 'kelin-verify-app'],
      companionSkills: ['kelin-agents', 'kelin-ci', 'kelin-verify-app'],
      needsGrill: false,
      needsSetup,
      verifySkills,
      resume,
      reason,
      nextArgs: setupArgs,
      nextCommand: modeCmd(setupArgs),
    };
  }

  const readOnly = mode === 'audit' || mode === 'investigate';
  const isHandoffPlaybook = mode === 'resume' || playbook === 'resume' || playbook === 'pause';
  const phases = phasesFor(mode);
  const firstPhase = phases[0];
  const companions = new Set(phaseMeta(firstPhase, mode).activeSkills);
  const devFlow = !readOnly && mode !== 'babysit' && !isHandoffPlaybook;
  if (devFlow && /(产品|需求|prd|权限|审批|上传|导出|报价|订单|表单|后台|列表)/i.test(text)) companions.add('kelin-product');
  if (devFlow && /(页面|前端|界面|ui|样式|弹窗|响应|手机端|按钮|layout|css)/i.test(text)) companions.add('kelin-ui');
  if (/(多仓|跨仓|两个仓|共库)/i.test(text)) companions.add('kelin-multirepo');
  if (/(性能|慢|卡顿|耗时|benchmark|压测|延迟)/i.test(text)) companions.add('kelin-benchmark');
  if (mode === 'audit') companions.add('kelin-audit');
  const isDeepSearchCompanion = isExplicitDeepSearch || /(横评|技术选型|竞品对比|口碑对比|用户口碑|真实口碑|多源对比|多渠道(?:查|对比|分析|摸底)|跨平台(?:查|对比|分析|摸底)|行业趋势|市场趋势|竞品摸底|开源摸底|背调)/i.test(text);
  if (mode === 'investigate') {
    companions.add('kelin-unslop');
    if (isDeepSearchCompanion) companions.add('kelin-deepsearch');
  }
  if (mode === 'prototype') companions.add('kelin-brief');
  if (mode === 'babysit') companions.add('kelin-ship');
  if (isHandoffPlaybook) {
    companions.add('kelin-recall');
    companions.add('kelin-brief');
  }

  const concreteTarget = /[a-z0-9_-]+\.[a-z0-9]+|\/[a-z0-9_-]+/i.test(text);
  const nonGrillModes = new Set(['light', 'investigate', 'babysit', 'resume']);
  const explicitGrill = /(拷问|\bgrill\b)/i.test(text);
  const needsGrill = explicitGrill || (!nonGrillModes.has(mode) && !isHandoffPlaybook && (
    /(不确定|没想清|帮我想|怎么设计|模糊|大概想做)/i.test(text)
    || (mode === 'feature' && text.length > 0 && text.length <= 14 && !concreteTarget)
  ));
  const companionSkills = needsGrill ? ['kelin-grill', ...[...companions].filter((s) => s !== 'kelin-grill')] : [...companions];

  const nextArgs = resume
    ? ['status', '--root', root]
    : [
        'init',
        '--mode',
        mode,
        ...(text ? ['--task', text] : []),
        ...(hasCrossModuleHint(text) ? ['--cross-module'] : []),
        '--root',
        root,
      ];
  const setupArgs = needsSetup && !resume && !readOnly ? ['setup', '--root', root] : null;
  const nextCommand = setupArgs ? `${modeCmd(setupArgs)} && ${modeCmd(nextArgs)}` : modeCmd(nextArgs);

  return {
    ok: true,
    mode,
    playbook,
    readOnly,
    firstPhase,
    ...stageContext(readOnly ? firstPhase : resume?.phase || firstPhase, host),
    phases,
    activeSkills: phaseMeta(firstPhase, mode).activeSkills,
    companionSkills,
    needsGrill,
    needsSetup,
    verifySkills,
    resume,
    reason,
    nextArgs,
    ...(setupArgs ? { setupArgs } : {}),
    nextCommand,
  };
}
