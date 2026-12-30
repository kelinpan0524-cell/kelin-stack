#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const stripFenced = (raw) => {
  const out = [];
  let fenceChar = '';
  let fenceLen = 0;
  let inComment = false;
  for (const rawLine of String(raw).split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!inComment) {
      const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
      if (!fenceChar && fenceMatch) {
        fenceChar = fenceMatch[1][0];
        fenceLen = fenceMatch[1].length;
        continue;
      }
      if (fenceChar) {
        const closeMatch = new RegExp(`^${fenceChar === '~' ? '~' : '`'}{${fenceLen},}\\s*$`);
        if (closeMatch.test(trimmed)) {
          fenceChar = '';
          fenceLen = 0;
        }
        continue;
      }
    }
    let line = rawLine;
    let rebuilt = '';
    while (line.length) {
      if (inComment) {
        const end = line.indexOf('-->');
        if (end < 0) {
          line = '';
          break;
        }
        inComment = false;
        line = line.slice(end + 3);
      } else {
        const start = line.indexOf('<!--');
        if (start < 0) {
          rebuilt += line;
          line = '';
          break;
        }
        rebuilt += line.slice(0, start);
        const end = line.indexOf('-->', start + 4);
        if (end < 0) {
          inComment = true;
          line = '';
          break;
        }
        line = line.slice(end + 3);
      }
    }
    if (!inComment || rebuilt.trim()) out.push(rebuilt);
  }
  return out;
};

const SECTION_MATCHERS = {
  nonGoals: (t) => /(?:本期不做|不做|非目标|范围外|\bout\s+of\s+scope\b|\bnon[- ]?goals?\b|\bexclusions?\b)/i.test(t),
  goal: (t) => !SECTION_MATCHERS.nonGoals(t) && /(?:目标|\bgoals?\b|\bobjectives?\b)/i.test(t),
  acceptance: (t) => /(?:验收标准|验收|完成条件|\bacceptance(?:\s+criteria)?\b|\bdefinition\s+of\s+done\b)/i.test(t),
  next: (t) => /(?:下一步|\bnext(?:\s+steps?)?\b|\baction\s+items?\b)/i.test(t),
  tasks: (t) => !SECTION_MATCHERS.next(t) && /(?:任务拆解|任务|拆解|实施(?:步骤|计划|任务|清单)|\btasks?\b|\bsteps?\b|\bimplementation(?:\s+plan|\s+steps?)?\b|\bwork\s+items?\b)/i.test(t),
  risks: (t) => /(?:风险|回滚|\brisks?\b|\brollback\b|\bmitigations?\b)/i.test(t),
  approach: (t) => /(?:方案|推荐|取舍|\bapproach\b|\boptions?\b|\brecommendation\b|\bproposal\b|\bdesign\b|\btrade[- ]?offs?\b|\barchitecture\b)/i.test(t),
};

const headingMeta = (line) => {
  const m = /^(#{1,3})\s+(.+?)\s*$/.exec(line);
  return m ? { level: m[1].length, title: m[2] } : null;
};

const NAMED_VERIFY_RE = /(?:验证|验收|核验|verify|verification|check)\s*[:：]\s*\S+/i;
const CMD_BACKTICK_RE = /^(?:(?:env\s+(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)*)?(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)*(?:(?:node|npm|npx|pnpm|yarn|bun|deno|python3?|uv|go|cargo|make|bash|sh|zsh|curl|playwright|mvn|gradle|dotnet|swift|xcodebuild|flutter|docker|git|gh|eslint|tsc|ruff|mypy|flake8)\s+\S|(?:pytest|vitest|jest|mocha|rspec)(?:\s|$)|\.\/[A-Za-z0-9._/-]*[A-Za-z0-9_-]\.(?:sh|bash|zsh|bat|cmd|ps1)(?:\s|$)|\.\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9_-]+\s+\S))/i;
const TASK_ID_RE = /^(?:(?:单元|任务|step|unit|pr)\s*[#-]?\s*\d+|[A-Za-z]+-\d+|T\d+|U\d+)/i;
const DEP_RE = /(?:依赖|depends(?:\s+on)?|deps?)\s*[:：]\s*((?:`[^`\n]+`|[^`/|;()（\n）\]—])+)/i;
const NO_DEP_RE = /^(?:无|none|n\/a|-|—|–)+$/i;
const EMPTY_TOKEN_RE = /^(?:无|none|n\/a|tbd|todo|-|—|–|\?)+$/i;

const stripInlineWrap = (s) => String(s || '').trim().replace(/^(?:[*_`]+)|(?:[*_`]+)$/g, '').trim();
const normalizeId = (token) => stripInlineWrap(token).replace(/[.,;:。，；：]+$/, '').replace(/\s+/g, '').toLowerCase();

const hasConcreteBacktickCmd = (text) => {
  for (const m of String(text || '').matchAll(/`([^`\n]+)`/g)) {
    if (CMD_BACKTICK_RE.test(m[1].trim())) return true;
  }
  return false;
};

const hasVerificationMethod = (text) => NAMED_VERIFY_RE.test(text) || hasConcreteBacktickCmd(text);
const hasExplicitTaskId = (text) => TASK_ID_RE.test(stripInlineWrap(text));

const splitTableRow = (line) => {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, '|').trim());
};

const isTableSeparator = (line) => {
  if (!line || !line.includes('|')) return false;
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
};

const indentWidth = (ws) => ws.replace(/\t/g, '    ').length;

const META_BULLET_RE = /^(?:依赖|depends?(?:\s+on)?|deps?|验证|验收|核验|verify|verification|check)\s*[:：]/i;
const isIndependentTask = (entry) => entry.isCheckbox
  || hasExplicitTaskId(entry.text)
  || (!META_BULLET_RE.test(entry.text) && (hasVerificationMethod(entry.text) || DEP_RE.test(entry.text)));

const splitTopGroups = (entries) => {
  const groups = [];
  for (let i = 0; i < entries.length; i += 1) {
    const root = entries[i];
    const group = [root];
    let j = i + 1;
    while (j < entries.length && entries[j].indent > root.indent) {
      group.push(entries[j]);
      j += 1;
    }
    groups.push(group);
    i = j - 1;
  }
  return groups;
};

const collapseListEntries = (entries) => {
  const out = [];
  for (const group of splitTopGroups(entries)) {
    const [entry, ...children] = group;
    if (!children.length) {
      out.push(entry);
      continue;
    }
    const childGroups = splitTopGroups(children);
    const isTaskSubgroup = (sub) => sub.some(isIndependentTask)
      || (sub.length > 1 && sub.slice(1).some((c) => META_BULLET_RE.test(c.text)));
    const hasIndependentChild = childGroups.some(isTaskSubgroup);
    const isGroupHeader = !isIndependentTask(entry)
      && !hasVerificationMethod(entry.text)
      && !DEP_RE.test(entry.text)
      && (hasIndependentChild || (/[:：]\s*$/.test(entry.text) && !children.every((c) => META_BULLET_RE.test(c.text))));
    if (isGroupHeader) {
      out.push(...collapseListEntries(children));
      continue;
    }
    if (!hasIndependentChild) {
      const merged = [entry.text, ...children.map((c) => c.text).filter(Boolean)].filter(Boolean).join(' / ');
      out.push({ ...entry, text: merged });
      continue;
    }
    const metaTexts = [];
    const childEntries = [];
    for (const childGroup of childGroups) {
      if (isTaskSubgroup(childGroup)) childEntries.push(...childGroup);
      else metaTexts.push(...childGroup.map((c) => c.text).filter(Boolean));
    }
    const selfText = [entry.text, ...metaTexts].filter(Boolean).join(' / ');
    out.push({ ...entry, text: selfText }, ...collapseListEntries(childEntries));
  }
  return out;
};

const extractSectionItems = (secLines) => {
  const items = [];
  let listBuf = [];
  let listActive = false;

  const flushList = () => {
    if (!listBuf.length) return;
    items.push(...collapseListEntries(listBuf));
    listBuf = [];
  };

  for (let i = 0; i < secLines.length; i += 1) {
    const line = secLines[i];
    if (line.includes('|') && i + 1 < secLines.length && isTableSeparator(secLines[i + 1])) {
      flushList();
      listActive = false;
      const headers = splitTableRow(line);
      i += 2;
      while (i < secLines.length && secLines[i].includes('|') && secLines[i].trim()) {
        const cells = splitTableRow(secLines[i]);
        items.push({ kind: 'table', headers, cells, text: cells.filter(Boolean).join(' / ') });
        i += 1;
      }
      i -= 1;
      continue;
    }

    const topMatch = /^( {0,3})(?:[-*+]|\d+\.)(?:\s+(.*)|\s*)$/.exec(line);
    const nestedMatch = !topMatch && listActive ? /^((?: {4,}|\t)\s*)(?:[-*+]|\d+\.)(?:\s+(.*)|\s*)$/.exec(line) : null;
    const match = topMatch || nestedMatch;
    if (match) {
      listActive = true;
      const rawBody = (match[2] || '').trim();
      const box = /^\[([ xX])\](?:\s+(.*)|\s*)$/.exec(rawBody);
      listBuf.push({
        kind: 'list',
        indent: indentWidth(match[1]),
        isCheckbox: Boolean(box),
        text: box ? (box[2] || '').trim() : rawBody,
      });
      continue;
    }

    if (line.trim()) {
      if (listActive && /^(?: {2,}|\t)\S/.test(line) && listBuf.length && listBuf[listBuf.length - 1].text) {
        listBuf[listBuf.length - 1].text = `${listBuf[listBuf.length - 1].text} ${line.trim()}`;
      } else {
        flushList();
        listActive = false;
      }
    }
  }
  flushList();
  return items;
};

const tableColumnIndex = (headers, re) => headers.findIndex((h) => re.test(h));

const tableItemText = (item) => {
  const idCol = tableColumnIndex(item.headers, /^(?:id|#|编号|序号)$/i);
  if (idCol >= 0 && item.headers.length > 1) {
    return item.cells.filter((_, idx) => idx !== idCol && item.cells[idx]).join(' / ').trim();
  }
  return item.cells.filter(Boolean).join(' / ').trim();
};

const extractDeps = (rawDep, { fromCell = false } = {}) => {
  let text = String(rawDep || '');
  if (!fromCell) {
    text = text.split(/(?:[,，、\s]+(?:验证|验收|核验|verify|verification|check)\s*[:：])/i)[0];
    for (const m of text.matchAll(/`([^`\n]+)`/g)) {
      if (CMD_BACKTICK_RE.test(m[1].trim())) {
        text = text.slice(0, m.index);
        break;
      }
    }
    text = text.replace(/[\s,，、;；—–-]+$/, '');
  }
  return text
    .split(/[,，、;；]/)
    .map(normalizeId)
    .filter((d) => d && !NO_DEP_RE.test(d));
};

const parseTaskItem = (item, index) => {
  if (item.kind === 'table') {
    const idCol = tableColumnIndex(item.headers, /^(?:id|#|编号|序号|单元|任务\s*id|task\s*id|step)$/i);
    const depCol = tableColumnIndex(item.headers, /(?:依赖|depends?(?:\s+on)?|deps?|前置)/i);
    const verifyCol = tableColumnIndex(item.headers, /(?:验证|验收|核验|测试|verify|verification|test|check)/i);
    const metaCols = new Set([idCol, depCol, verifyCol].filter((i) => i >= 0));
    const descCol = item.headers.findIndex(
      (h, idx) => !metaCols.has(idx) && /(?:^(?:任务|步骤|内容|事项|说明|描述|改动|工作项|task|tasks?|step|steps?|work(?:\s+item)?|item|description|summary|action|change|deliverable)$|任务(?:内容|描述|说明)|(?:实现|改动)(?:内容|步骤))/i.test(h),
    );
    const hasOtherCols = item.headers.some((_, idx) => !metaCols.has(idx));
    const contentCells = descCol >= 0
      ? [(item.cells[descCol] || '').trim()].filter(Boolean)
      : hasOtherCols
        ? item.cells.filter((_, idx) => !metaCols.has(idx) && item.cells[idx])
        : item.cells.filter((_, idx) => idx !== depCol && idx !== verifyCol && item.cells[idx]);
    const isEmpty = !contentCells.length;
    const rawId = idCol >= 0 && item.cells[idCol] ? item.cells[idCol] : '';
    const firstNonEmpty = item.cells.find((c) => c) || '';
    const labelMatch = TASK_ID_RE.exec(stripInlineWrap(rawId || firstNonEmpty));
    const id = rawId ? normalizeId(rawId) : (labelMatch ? normalizeId(labelMatch[0]) : `t${index + 1}`);
    const verifyCell = verifyCol >= 0 ? (item.cells[verifyCol] || '').trim() : '';
    const verified = (verifyCell.length > 0 && !EMPTY_TOKEN_RE.test(verifyCell)) || hasVerificationMethod(item.text);
    const depRaw = depCol >= 0 ? (item.cells[depCol] || '') : ((DEP_RE.exec(item.text) || [])[1] || '');
    return { id, isEmpty, verified, deps: extractDeps(depRaw, { fromCell: depCol >= 0 }) };
  }
  const body = item.text.trim();
  const labelMatch = TASK_ID_RE.exec(stripInlineWrap(body));
  const id = labelMatch ? normalizeId(labelMatch[0]) : `t${index + 1}`;
  const depMatch = DEP_RE.exec(body);
  return { id, isEmpty: !body, verified: hasVerificationMethod(body), deps: extractDeps(depMatch ? depMatch[1] : '') };
};

export function validatePlanMarkdown(raw, level = 'standard') {
  const text = String(raw);
  const lines = stripFenced(text);
  const problems = [];
  const activeMatchers = level === 'light'
    ? [SECTION_MATCHERS.goal, SECTION_MATCHERS.acceptance, SECTION_MATCHERS.next, SECTION_MATCHERS.nonGoals]
    : [SECTION_MATCHERS.goal, SECTION_MATCHERS.acceptance, SECTION_MATCHERS.tasks, SECTION_MATCHERS.risks, SECTION_MATCHERS.nonGoals, SECTION_MATCHERS.approach];
  const isActiveSection = (title) => activeMatchers.some((fn) => fn(title));

  const h1Idxs = [];
  const h2Idxs = [];
  for (let i = 0; i < lines.length; i += 1) {
    const meta = headingMeta(lines[i]);
    if (!meta) continue;
    if (meta.level === 1) h1Idxs.push(i);
    else if (meta.level === 2) h2Idxs.push(i);
  }
  const docTitleIdx = h1Idxs.length === 1 && h2Idxs.length >= 2 && h1Idxs[0] < h2Idxs[0] ? h1Idxs[0] : -1;

  const findHeadings = (matcher) => {
    const out = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (i === docTitleIdx) continue;
      const meta = headingMeta(lines[i]);
      if (meta && matcher(meta.title)) out.push(i);
    }
    return out;
  };

  const sectionLines = (from) => {
    if (from < 0) return [];
    const base = headingMeta(lines[from]);
    const baseLevel = base ? base.level : 1;
    let end = lines.length;
    for (let i = from + 1; i < lines.length; i += 1) {
      const meta = headingMeta(lines[i]);
      if (!meta) continue;
      if (meta.level <= baseLevel || isActiveSection(meta.title)) {
        end = i;
        break;
      }
    }
    return lines.slice(from + 1, end);
  };

  const nonEmptyBody = (from) => sectionLines(from).filter(
    (line) => line.trim() && !/^\s*<!--.*-->\s*$/.test(line) && !/^#{1,6}\s+/.test(line),
  );

  const checkSection = (matcher, label) => {
    const idxs = findHeadings(matcher);
    if (!idxs.length) {
      problems.push(`missing section: ${label}`);
      return [];
    }
    if (!idxs.some((idx) => nonEmptyBody(idx).length > 0)) {
      problems.push(`empty section: ${label}`);
    }
    return idxs;
  };

  checkSection(SECTION_MATCHERS.goal, '目标');

  const accIdxs = findHeadings(SECTION_MATCHERS.acceptance);
  const acceptanceRaw = accIdxs.flatMap((idx) => extractSectionItems(sectionLines(idx)));
  const acceptance = acceptanceRaw.filter((item) => (item.kind === 'table' ? tableItemText(item) : item.text).length > 0);
  if (!acceptanceRaw.length) problems.push('验收标准 has no checkbox or list/table item');
  else if (acceptance.length < acceptanceRaw.length) problems.push('验收标准 has empty checkbox/item');

  let taskItems = 0;
  if (level === 'light') {
    const nextIdxs = findHeadings(SECTION_MATCHERS.next);
    if (!nextIdxs.length || !nextIdxs.some((idx) => nonEmptyBody(idx).length > 0)) {
      problems.push('missing section: 下一步');
    }
  } else {
    const taskIdxs = checkSection(SECTION_MATCHERS.tasks, '任务拆解');
    checkSection(SECTION_MATCHERS.risks, '风险');
    checkSection(SECTION_MATCHERS.nonGoals, '本期不做');
    checkSection(SECTION_MATCHERS.approach, '方案与取舍 / 推荐');

    const tasks = taskIdxs.flatMap((idx) => extractSectionItems(sectionLines(idx)));
    taskItems = tasks.length;
    if (!tasks.length) {
      problems.push('任务拆解 has no checkbox or list/table item');
    } else {
      const taskNodes = new Map();
      tasks.forEach((item, index) => {
        const parsed = parseTaskItem(item, index);
        if (parsed.isEmpty) {
          problems.push(`task ${index + 1} is empty`);
          return;
        }
        if (!parsed.verified) {
          problems.push(`task ${index + 1} has no verification method`);
        }
        if (taskNodes.has(parsed.id)) {
          problems.push(`duplicate task id: ${parsed.id}`);
          return;
        }
        taskNodes.set(parsed.id, parsed.deps);
      });

      for (const [id, deps] of taskNodes) {
        for (const dep of deps) {
          if (!taskNodes.has(dep)) {
            problems.push(`unknown dependency ${dep} referenced by ${id}`);
          }
        }
      }

      const state = new Map();
      const dfs = (node, trail) => {
        const current = state.get(node);
        if (current === 1) return [...trail, node];
        if (current === 2) return null;
        state.set(node, 1);
        for (const dep of taskNodes.get(node) || []) {
          if (!taskNodes.has(dep)) continue;
          const cyc = dfs(dep, [...trail, node]);
          if (cyc) return cyc;
        }
        state.set(node, 2);
        return null;
      };
      for (const id of taskNodes.keys()) {
        if (state.get(id)) continue;
        const cyc = dfs(id, []);
        if (cyc) {
          problems.push(`dependency cycle: ${cyc.join(' -> ')}`);
          break;
        }
      }
    }
  }

  return {
    level,
    ok: problems.length === 0,
    planHash: createHash('sha256').update(text).digest('hex'),
    acceptanceItems: acceptance.length,
    taskItems,
    problems,
  };
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(path.resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const file = args[0];
  const levelIndex = args.indexOf('--level');
  const level = levelIndex >= 0 ? args[levelIndex + 1] : 'standard';
  if (!file || !['light', 'standard'].includes(level)) {
    console.error('Usage: node check-plan.mjs <plan.md> [--level light|standard]');
    process.exit(2);
  }

  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    console.error(`${file}: ${error.message}`);
    process.exit(2);
  }

  const checked = validatePlanMarkdown(raw, level);
  const result = { file, ...checked };
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}
