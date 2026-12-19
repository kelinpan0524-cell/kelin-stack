import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { validatePlanGate } from './plan-gate.mjs';

const coding = new Set(['feature', 'fix', 'legacy', 'light']);
const postDesign = new Set(['build', 'verify', 'review', 'refine', 'ship']);
const LEGACY_LIGHT_PHASE = { design: 'build', ship: 'verify', reflect: 'done' };
const read = file => JSON.parse(readFileSync(file, 'utf8'));

// Duplicated locally from merge-lane.mjs so --subset kelin-delegate stays self-contained without kelin-ship.
const HIGH_RISK_PATTERNS = [
  /^\.github\//i,
  /^\.mergify\.ya?ml$/i,
  /^hooks\//i,
  /^hooks\.json$/i,
  /(?:^|\/)(?:guards|ratchet|kelin-policy)\.json$/i,
  /(?:^|\/)REVIEW\.md$/,
  /(?:^|\/)(?:preflight|merge-lane|run-acceptance|gen-docs|mode)\.[^/]+$/i,
  /(?:^|\/)[^/]*-(?:check|gate|guard|eval)\.[^/]+$/i,
  /(?:^|\/)(?:install\.sh|Dockerfile[^/]*|docker-compose[^/]*\.ya?ml|Caddyfile|nginx\.conf)$/i,
  /(?:^|\/)(?:deploy|prod|production|infra|k8s|terraform)(?:\/|\.)/i,
  /(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/i,
  /(?:^|\/)(?:auth|oauth|rbac|permission|acl|session|security|payment|billing|checkout|migration|migrations|schema|prisma)(?:\/|\.|[-_])/i,
  /\.sql$/i,
  /(?:^|\/)\.env(?:\.|$)/i,
  /\.(?:pem|key|p12|crt)$/i,
  /\.(?:xlsx|xls|csv|tsv|numbers)$/i,
];

const SUBSTANTIVE_RISK_RE = /(跨文件|多文件|多个文件|两个文件|几个文件|[2-9]\s*个文件|multi[- ]?file|two files|multiple files|权限|审批|鉴权|认证|授权|安全|数据库|数据迁移|表结构|字段变更|迁移|支付|计费|账单|结算|对外接口|公开接口|api\s*契约|webhook|schema|migration|auth|oauth|rbac|permission|payment|billing|public\s+api|breaking\s+change|生产环境|部署)/i;
const PATH_TOKEN_RE = /(?:\.?[A-Za-z0-9_-]+\/)+[A-Za-z0-9._-]+|\b[A-Za-z0-9_-]+\.[A-Za-z0-9]{1,10}\b|\.env(?:\.[A-Za-z0-9._-]+)?/g;
const isKelinRuntime = (rel) => /(?:^|\/)\.kelin(?:\/(?!ci(?:\/|$)).*)?$/.test(rel);

export function isHighRiskPath(filePath) {
  const normalized = String(filePath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  return HIGH_RISK_PATTERNS.some((re) => re.test(normalized));
}

export function hasCrossModuleHint(text) {
  return /(跨模块|多模块|cross[- ]?module|架构重构)/i.test(String(text || ''));
}

export function hasSubstantiveRisk(text) {
  const raw = String(text || '').trim();
  if (!raw) return false;
  if (hasCrossModuleHint(raw) || SUBSTANTIVE_RISK_RE.test(raw)) return true;
  for (const match of raw.matchAll(PATH_TOKEN_RE)) {
    if (isHighRiskPath(match[0])) return true;
  }
  return false;
}

const canonicalPath = (targetPath) => {
  const resolved = path.resolve(targetPath);
  let cur = resolved;
  const tail = [];
  while (!existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) return resolved;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  try {
    return path.join(realpathSync(cur), ...tail);
  } catch {
    return resolved;
  }
};

const gitTopLevel = (start) => {
  const res = spawnSync('git', ['-C', start, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  if (res.status !== 0 || !res.stdout.trim()) return null;
  return canonicalPath(res.stdout.trim());
};

export function changedRepoFiles(start) {
  const top = gitTopLevel(start);
  if (!top) return [];
  const files = new Set();
  const git = (argv) => spawnSync('git', ['-C', top, ...argv], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });

  const st = git(['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (st.status === 0 && st.stdout) {
    const parts = st.stdout.split('\0');
    for (let i = 0; i < parts.length; i += 1) {
      const entry = parts[i];
      if (entry.length < 4) continue;
      const xy = entry.slice(0, 2);
      const firstPath = entry.slice(3).replace(/\\/g, '/');
      if (firstPath && !isKelinRuntime(firstPath)) files.add(firstPath);
      if (xy.includes('R') || xy.includes('C')) {
        const secondPath = (parts[i + 1] || '').replace(/\\/g, '/');
        if (secondPath && !isKelinRuntime(secondPath)) files.add(secondPath);
        i += 1;
      }
    }
  }

  const head = git(['rev-parse', '--verify', '--quiet', 'HEAD']);
  if (head.status === 0 && head.stdout.trim()) {
    const headSha = head.stdout.trim();
    let baseRef = '';
    for (const ref of ['origin/main', 'origin/master', 'main', 'master']) {
      const rev = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
      if (rev.status === 0 && rev.stdout.trim() && rev.stdout.trim() !== headSha) {
        baseRef = ref;
        break;
      }
    }
    if (baseRef) {
      const committed = git(['diff', '--name-only', '-z', `${baseRef}...HEAD`]);
      if (committed.status === 0 && committed.stdout) {
        for (const rel of committed.stdout.split('\0')) {
          const norm = rel.replace(/\\/g, '/');
          if (norm && !isKelinRuntime(norm)) files.add(norm);
        }
      }
    }
  }

  return [...files].sort();
}

const normalizeTargetRel = (root, target) => {
  if (!target) return '';
  const base = gitTopLevel(root) || canonicalPath(root);
  const rel = path.relative(base, canonicalPath(target)).split(path.sep).join('/');
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return '';
  return rel;
};

export function assessLightScope(root, state = {}, target = '') {
  const reasons = [];
  if (state?.crossModule === true) reasons.push('cross-module');
  if (hasSubstantiveRisk(state?.task)) reasons.push('risky-task');
  const files = new Set(changedRepoFiles(root));
  const relTarget = normalizeTargetRel(root, target);
  if (relTarget && !isKelinRuntime(relTarget)) files.add(relTarget);
  const fileList = [...files].sort();
  if (fileList.some(isHighRiskPath)) reasons.push('high-risk-path');
  if (fileList.length > 1) reasons.push('multi-file');
  return { needsPlan: reasons.length > 0, reasons, files: fileList };
}

// Respect nested project scopes, including non-Git workspaces. Don't inherit a parent repo.
export function workflowRoot(start) {
  let root = path.resolve(start);
  for (;;) {
    if (['state.json', 'plan.md', 'plan-gate.json'].some(f => existsSync(path.join(root, '.kelin', f)))) return root;
    if (existsSync(path.join(root, '.git')) || path.dirname(root) === root) return null;
    root = path.dirname(root);
  }
}

export function checkWorkflow(start, { target, action = 'write', workflowGate = 'on' } = {}) {
  const root = workflowRoot(start);
  if (!root) return {};
  const dir = path.join(root, '.kelin');
  // Planning, review and verification must still be able to write their receipts.
  if (target && /^\.kelin\/(?!ci(?:\/|$))/.test(path.relative(canonicalPath(root), canonicalPath(target)).split(path.sep).join('/'))) return {};
  const file = path.join(dir, 'state.json');
  const planFile = path.join(dir, 'plan.md');
  const gateFile = path.join(dir, 'plan-gate.json');
  const skipWriteGate = workflowGate === 'off' && action === 'write';
  const info = { root };
  try {
    if (existsSync(file)) {
      let state;
      try {
        state = read(file);
      } catch {
        if (skipWriteGate) return {};
        return { error: 'Check state.json, plan.md and plan-gate.json (missing or unreadable)' };
      }
      const mode = state?.mode;
      const rawPhase = state?.phase;
      if (!mode || !rawPhase) return skipWriteGate ? {} : { error: 'state.json (invalid)' };
      const phase = mode === 'light' ? (LEGACY_LIGHT_PHASE[rawPhase] || rawPhase) : rawPhase;
      if (['done', 'reflect'].includes(phase)) return {};
      if (['audit', 'investigate'].includes(mode)) return { error: 'read-only workflow' };
      if (skipWriteGate) return {};
      if (!coding.has(mode)) return {};
      info.mode = mode;
      info.phase = phase;
      if (!postDesign.has(phase)) {
        return {
          ...info,
          error: mode === 'light' ? 'Advance light workflow to build before editing' : 'Complete design and independent plan review first',
        };
      }
      if (action === 'ship') {
        const expected = mode === 'light' ? 'verify' : 'ship';
        if (phase !== expected) return { ...info, error: `Advance to ${expected} before delivery` };
      }
      if (mode === 'light') {
        const hasPlanArtifact = existsSync(planFile) || existsSync(gateFile);
        const scope = assessLightScope(root, state, target);
        if (!hasPlanArtifact && !scope.needsPlan) return info;
        if (scope.needsPlan && !existsSync(planFile)) {
          return {
            ...info,
            error: `Light mode restricted (${scope.reasons.join(', ')}): add plan.md and plan-gate.json or use feature mode`,
          };
        }
      }
    } else if (skipWriteGate) {
      return {};
    }
    const receipt = read(gateFile);
    const result = validatePlanGate(receipt, { baseDir: dir, planFile, requireResolved: true });
    if (!result.ok) info.error = 'plan-gate.json (' + result.problems.map(p => p.code).join(', ') + ')';
  } catch {
    info.error = 'Check state.json, plan.md and plan-gate.json (missing or unreadable)';
  }
  return info;
}
