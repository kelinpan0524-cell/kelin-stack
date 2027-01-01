import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const RETIRED_SKILLS = [
  'kelin-verify-stack',
  'kelin-health',
  'kelin-docs',
  'kelin-evals',
  'kelin-goal',
  'kelin-blast-radius',
  'kelin-tdd',
  'kelin-test-audit',
  'kelin-loop',
  'kelin-decision-log',
];

export const CORE_SKILLS = ['kelin-mode', 'kelin-verify', 'kelin-review', 'kelin-ship'];
export const OUTDATED_MODEL_RE = /\b(?:gpt-4(?:\.[0-9]+|o)?|gpt-5(?:\.[0-9]+)?|claude-3(?:\.[0-9]+)?|gemini-2(?:\.[0-9]+)?)\b/i;
export const HARDCODED_MODEL_RE = /\b(?:claude-(?:opus|sonnet|haiku|3|4)[a-z0-9._-]*|gpt-(?:4|5|6)[a-z0-9._-]*|o[134]-(?:mini|preview|pro)\b|gemini-(?:1|2|3|4)[a-z0-9._-]*|deepseek-(?:r1|v3|chat|coder)[a-z0-9._-]*)\b/i;
export const STALE_COUNT_RE = /(?<!\d)(?:(?:41|31)\s*(?:个?技能|个\s*skills?|skills?)|(?:37|27)\s*(?:个?静音|个?专职|silent))/i;
export const BACKTICK_PATH_WHITELIST = ['docs/archive/', 'docs/plans/', 'skills/setup-pstack/'];

const TRACKED_PREFIX_RE = /^(?:skills|dev|tests|hooks|rules|docs|evals|assets|agents-digest)\//;
const PLACEHOLDER_RE = /[<>*${}]|\.\.\./;
const RETIRED_SKILL_RE = new RegExp(`(?<![A-Za-z0-9_-])(${RETIRED_SKILLS.join('|')})(?![A-Za-z0-9_-])`, 'g');
const EXPECTED_PLAYBOOKS = ['audit', 'babysit', 'feature', 'fix', 'investigate', 'legacy', 'light', 'prototype', 'resume'];

export function stripFencedCode(md) {
  const out = [];
  let fence = null;
  for (const line of String(md || '').split(/\r?\n/)) {
    const trimmed = line.trimStart();
    if (!fence) {
      const m = /^(`{3,}|~{3,})/.exec(trimmed);
      if (m) {
        fence = { ch: m[1][0], len: m[1].length };
        out.push('');
        continue;
      }
      out.push(line);
    } else {
      const closeRe = new RegExp(`^${fence.ch}{${fence.len},}\\s*$`);
      if (closeRe.test(trimmed)) fence = null;
      out.push('');
    }
  }
  return out.join('\n');
}

export function slugifyHeading(raw) {
  const cleaned = String(raw || '')
    .replace(/\s+#+\s*$/, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/[`*_~]/g, '')
    .trim()
    .toLowerCase();
  return cleaned.replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');
}

export function extractAnchors(md) {
  const stripped = stripFencedCode(md);
  const anchors = new Set();
  const seen = new Map();
  for (const line of stripped.split('\n')) {
    for (const m of line.matchAll(/<(?:a|h[1-6])\b[^>]*(?:\bid|\bname)\s*=\s*["']([^"']+)["']/gi)) {
      anchors.add(m[1]);
    }
    const h = /^#{1,6}\s+(.+)$/.exec(line.trim());
    if (!h) continue;
    const base = slugifyHeading(h[1]);
    if (!base) continue;
    const count = seen.get(base) || 0;
    seen.set(base, count + 1);
    anchors.add(count === 0 ? base : `${base}-${count}`);
  }
  return anchors;
}

const walkMarkdown = (root, relDir, predicate = () => true) => {
  const base = path.join(root, relDir);
  if (!existsSync(base)) return [];
  const out = [];
  const visit = (dir, prefix) => {
    for (const entry of readdirSync(dir)) {
      const rel = prefix ? `${prefix}/${entry}` : entry;
      const abs = path.join(dir, entry);
      const st = statSync(abs);
      if (st.isDirectory()) visit(abs, rel);
      else if (entry.endsWith('.md') && predicate(rel)) out.push(rel);
    }
  };
  visit(base, relDir);
  return out.sort();
};

const collectDocFiles = (root, { includeRoles = false, includeReview = false } = {}) => {
  const files = [];
  for (const top of ['README.md', 'AGENTS.md', ...(includeReview ? ['REVIEW.md'] : [])]) {
    if (existsSync(path.join(root, top))) files.push(top);
  }
  files.push(...walkMarkdown(root, 'docs'));
  files.push(...walkMarkdown(root, 'skills', (rel) =>
    /^skills\/[^/]+\/SKILL\.md$/.test(rel)
    || /^skills\/[^/]+\/references\/[^/]+\.md$/.test(rel)
    || (includeRoles && /^skills\/[^/]+\/roles\/[^/]+\.md$/.test(rel))));
  return [...new Set(files)].sort();
};

export async function checkCountsAndGroups(root, { skills, groups, recipes, generatedIndex }) {
  const problems = [];
  const skillNames = new Set(skills.map((s) => s.name));
  const seenInGroups = new Set();
  let groupTotal = 0;

  for (const group of groups) {
    for (const name of group.names) {
      groupTotal += 1;
      if (seenInGroups.has(name)) problems.push(`guard1: duplicate skill in GROUPS: ${name}`);
      seenInGroups.add(name);
      if (!skillNames.has(name)) problems.push(`guard1: ghost skill in GROUPS: ${name}`);
    }
  }
  for (const name of skillNames) {
    if (!seenInGroups.has(name)) problems.push(`guard1: ungrouped skill: ${name}`);
  }
  if (skills.length !== groupTotal) {
    problems.push(`guard1: skills count (${skills.length}) disagrees with GROUPS sum (${groupTotal})`);
  }

  for (const recipeSkill of recipes) {
    if (!skillNames.has(recipeSkill)) {
      problems.push(`guard1: recipes.json references missing skill: ${recipeSkill}`);
    } else if (typeof generatedIndex === 'string') {
      const rowRe = new RegExp(`^\\|\\s*\`/${recipeSkill}\`\\s*\\|[^\\n]+\\|\\s*有\\s*\\|$`, 'm');
      if (!rowRe.test(generatedIndex)) {
        problems.push(`guard1: docs/skills.md missing live recipe marker for ${recipeSkill}`);
      }
    }
  }

  const modeFile = path.join(root, 'skills', 'kelin-mode', 'scripts', 'mode.mjs');
  if (existsSync(modeFile)) {
    try {
      const mod = await import(`${pathToFileURL(modeFile).href}?t=${Date.now()}`);
      const keys = Object.keys(mod.PHASES_BY_MODE || {}).sort();
      if (keys.join(',') !== EXPECTED_PLAYBOOKS.join(',')) {
        problems.push(`guard1: PHASES_BY_MODE playbooks (${keys.join(',')}) disagree with expected 9 playbooks`);
      }
    } catch (error) {
      problems.push(`guard1: failed to inspect mode.mjs PHASES_BY_MODE: ${error.message}`);
    }
  }

  const activeFiles = [
    ...collectDocFiles(root, { includeRoles: true, includeReview: true }),
    ...(existsSync(path.join(root, 'agents-digest', 'kelin-AGENTS.md')) ? ['agents-digest/kelin-AGENTS.md'] : []),
    ...(existsSync(path.join(root, '.hermes-plugin', 'plugin.yaml')) ? ['.hermes-plugin/plugin.yaml'] : []),
  ].filter((rel) => rel !== 'docs/support-matrix.md');

  for (const rel of activeFiles) {
    const raw = readFileSync(path.join(root, rel), 'utf8');
    const lines = stripFencedCode(raw).split('\n');
    lines.forEach((line, idx) => {
      if (STALE_COUNT_RE.test(line)) {
        problems.push(`guard1: stale skill count in ${rel}:${idx + 1}: ${line.trim().slice(0, 80)}`);
      }
    });
  }
  return problems;
}

export function checkHeadingAnchors(root) {
  const problems = [];
  const files = collectDocFiles(root);
  const anchorCache = new Map();
  const getAnchors = (absPath) => {
    if (!anchorCache.has(absPath)) anchorCache.set(absPath, extractAnchors(readFileSync(absPath, 'utf8')));
    return anchorCache.get(absPath);
  };

  for (const rel of files) {
    const abs = path.join(root, rel);
    const stripped = stripFencedCode(readFileSync(abs, 'utf8'));
    const lines = stripped.split('\n');
    lines.forEach((line, idx) => {
      const refs = [];
      for (const m of line.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) refs.push(m[1]);
      for (const m of line.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi)) refs.push(m[1]);
      for (const rawRef of refs) {
        if (/^(?:https?:|mailto:|tel:)/i.test(rawRef)) continue;
        const hashIdx = rawRef.indexOf('#');
        if (hashIdx < 0) continue;
        const targetRel = rawRef.slice(0, hashIdx);
        let anchor = rawRef.slice(hashIdx + 1);
        if (!anchor) continue;
        try { anchor = decodeURIComponent(anchor); } catch {}
        const targetAbs = targetRel ? path.resolve(path.dirname(abs), targetRel) : abs;
        if (!existsSync(targetAbs)) {
          problems.push(`guard2: broken link target in ${rel}:${idx + 1}: ${rawRef}`);
          continue;
        }
        if (targetAbs.endsWith('.md')) {
          const valid = getAnchors(targetAbs);
          if (!valid.has(anchor) && !valid.has(anchor.toLowerCase())) {
            problems.push(`guard2: missing anchor #${anchor} in ${rel}:${idx + 1} -> ${path.relative(root, targetAbs)}`);
          }
        }
      }
    });
  }
  return problems;
}

export function checkBacktickPaths(root) {
  const problems = [];
  const files = collectDocFiles(root, { includeRoles: true, includeReview: true })
    .filter((rel) => rel !== 'docs/support-matrix.md');

  for (const rel of files) {
    const stripped = stripFencedCode(readFileSync(path.join(root, rel), 'utf8'));
    const lines = stripped.split('\n');
    lines.forEach((line, idx) => {
      for (const m of line.matchAll(/(`+)([^`\n]+?)\1/g)) {
        const tokens = m[2].split(/\s+/);
        for (const rawToken of tokens) {
          let token = rawToken
            .replace(/^['"(\[]+/, '')
            .replace(/['")\].,;:!?。，；：！？、）］】]+$/, '')
            .replace(/^\.\//, '');
          if (!token || token.startsWith('-')) continue;
          token = token.replace(/#.*$/, '').replace(/:\d+(?:-\d+)?$/, '');
          if (!TRACKED_PREFIX_RE.test(token)) continue;
          if (PLACEHOLDER_RE.test(token)) continue;
          if (BACKTICK_PATH_WHITELIST.some((prefix) => token.startsWith(prefix))) continue;
          const clean = token.replace(/\/+$/, '');
          if (!existsSync(path.join(root, clean))) {
            problems.push(`guard3: missing repo path in ${rel}:${idx + 1}: ${token}`);
          }
        }
      }
    });
  }
  return problems;
}

const stripRedirectTable = (md) => {
  const lines = String(md || '').split(/\r?\n/);
  const out = [];
  let skipping = false;
  for (const line of lines) {
    if (/^##\s+旧技能名重定向表/.test(line.trim())) {
      skipping = true;
      out.push('');
      continue;
    }
    if (skipping && /^##\s+/.test(line.trim())) skipping = false;
    out.push(skipping ? '' : line);
  }
  return out.join('\n');
};

export function checkLegacyAndModels(root) {
  const problems = [];
  const files = [
    ...collectDocFiles(root, { includeRoles: true, includeReview: true }),
    ...(existsSync(path.join(root, 'rules', 'AGENTS.md')) ? ['rules/AGENTS.md'] : []),
    ...(existsSync(path.join(root, 'agents-digest', 'kelin-AGENTS.md')) ? ['agents-digest/kelin-AGENTS.md'] : []),
  ].filter((rel) => rel !== 'CHANGELOG.md' && rel !== 'docs/support-matrix.md' && !rel.startsWith('dev/'));

  for (const rel of files) {
    let raw = readFileSync(path.join(root, rel), 'utf8');
    if (rel === 'skills/kelin-mode/references/routing.md') raw = stripRedirectTable(raw);
    const lines = raw.split(/\r?\n/);
    const isRole = /^skills\/kelin-mode\/roles\/[^/]+\.md$/.test(rel);
    lines.forEach((line, idx) => {
      if (line.includes('.zcode/cli/')) {
        problems.push(`guard4: legacy .zcode/cli/ path in ${rel}:${idx + 1}`);
      }
      for (const m of line.matchAll(RETIRED_SKILL_RE)) {
        problems.push(`guard4: retired skill ${m[1]} referenced in ${rel}:${idx + 1}`);
      }
      const outdated = OUTDATED_MODEL_RE.exec(line);
      if (outdated) {
        problems.push(`guard4: outdated model ${outdated[0]} in ${rel}:${idx + 1}`);
      }
      if (isRole) {
        if (/^model:\s*\S+/i.test(line)) problems.push(`guard4: hardcoded frontmatter model in ${rel}:${idx + 1}`);
        const hard = HARDCODED_MODEL_RE.exec(line);
        if (hard) problems.push(`guard4: hardcoded model slug ${hard[0]} in ${rel}:${idx + 1}`);
      }
    });
  }
  return problems;
}

export function checkManifestsAndBudgets(root, { skills }) {
  const problems = [];
  const jsonManifests = [
    '.antigravity-plugin/plugin.json',
    '.codebuddy-plugin/plugin.json',
    '.zcode-plugin/plugin.json',
    '.claude-plugin/plugin.json',
  ];
  const versions = [];
  for (const rel of jsonManifests) {
    const abs = path.join(root, rel);
    if (!existsSync(abs)) {
      problems.push(`guard5: missing manifest ${rel}`);
      continue;
    }
    try {
      const data = JSON.parse(readFileSync(abs, 'utf8'));
      if (!data.version) problems.push(`guard5: missing version in ${rel}`);
      else versions.push({ source: rel, version: String(data.version) });
    } catch (error) {
      problems.push(`guard5: invalid JSON in ${rel}: ${error.message}`);
    }
  }

  const marketRel = '.codebuddy-plugin/marketplace.json';
  const marketAbs = path.join(root, marketRel);
  if (!existsSync(marketAbs)) {
    problems.push(`guard5: missing manifest ${marketRel}`);
  } else {
    try {
      const m = JSON.parse(readFileSync(marketAbs, 'utf8'));
      if (!m?.metadata?.version) problems.push(`guard5: missing metadata.version in ${marketRel}`);
      else versions.push({ source: `${marketRel}#metadata.version`, version: String(m.metadata.version) });
      const entry = Array.isArray(m?.plugins) ? m.plugins.find((p) => p?.name === 'kelin-stack') || m.plugins[0] : null;
      if (!entry?.version) problems.push(`guard5: missing plugins[0].version in ${marketRel}`);
      else versions.push({ source: `${marketRel}#plugins[0].version`, version: String(entry.version) });
    } catch (error) {
      problems.push(`guard5: invalid JSON in ${marketRel}: ${error.message}`);
    }
  }

  const hermesRel = '.hermes-plugin/plugin.yaml';
  const hermesAbs = path.join(root, hermesRel);
  if (!existsSync(hermesAbs)) {
    problems.push(`guard5: missing manifest ${hermesRel}`);
  } else {
    const raw = readFileSync(hermesAbs, 'utf8');
    const ver = /^version:\s*["']?([0-9]+\.[0-9]+\.[0-9]+)["']?\s*$/m.exec(raw);
    if (!ver) problems.push(`guard5: missing version in ${hermesRel}`);
    else versions.push({ source: hermesRel, version: ver[1] });
  }

  const uniqueVersions = new Set(versions.map((v) => v.version));
  if (versions.length > 1 && uniqueVersions.size > 1) {
    problems.push(`guard5: manifest version values disagree: ${versions.map((v) => `${v.source}=${v.version}`).join(', ')}`);
  }

  const skillMap = new Map(skills.map((s) => [s.name, s]));
  let coreSum = 0;
  for (const name of CORE_SKILLS) {
    const s = skillMap.get(name);
    if (!s) {
      problems.push(`guard5: missing core skill ${name}`);
      continue;
    }
    const len = s.description.length;
    coreSum += len;
    if (len > 80) problems.push(`guard5: core skill ${name} description length ${len} exceeds 80`);
  }
  if (coreSum > 280) problems.push(`guard5: 4 core skill descriptions sum ${coreSum} exceeds 280`);

  const modeSkillAbs = path.join(root, 'skills', 'kelin-mode', 'SKILL.md');
  if (existsSync(modeSkillAbs)) {
    const raw = readFileSync(modeSkillAbs, 'utf8');
    const lines = raw.split(/\r?\n/).length;
    const bytes = Buffer.byteLength(raw, 'utf8');
    if (lines > 160) problems.push(`guard5: skills/kelin-mode/SKILL.md has ${lines} lines (max 160)`);
    if (bytes > 12288) problems.push(`guard5: skills/kelin-mode/SKILL.md has ${bytes} bytes (max 12288)`);
  }

  if (skills.length > 36) {
    problems.push(`guard5: skill count ${skills.length} exceeds hard cap 36`);
  }
  return problems;
}

export async function runDocGuards(root, { skills, groups, recipes, generatedIndex }) {
  const g1 = await checkCountsAndGroups(root, { skills, groups, recipes, generatedIndex });
  const g2 = checkHeadingAnchors(root);
  const g3 = checkBacktickPaths(root);
  const g4 = checkLegacyAndModels(root);
  const g5 = checkManifestsAndBudgets(root, { skills });
  const problems = [...g1, ...g2, ...g3, ...g4, ...g5];
  return {
    ok: problems.length === 0,
    problems,
    guards: {
      countsAndGroups: g1.length,
      headingAnchors: g2.length,
      backtickPaths: g3.length,
      legacyAndModels: g4.length,
      manifestsAndBudgets: g5.length,
    },
  };
}
