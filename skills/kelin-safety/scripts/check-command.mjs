import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  extractRedirectsFromSegment,
  parseSegmentWords,
  preprocessShell,
  readShellWord,
  redirectTargets,
  splitSegments,
} from './shell-parse.mjs';

export { redirectTargets };

const rootTargets = new Set(['/', '/*', '~', '~/', '~/*', '$HOME', '$HOME/', '$HOME/*']);
const safeDeleteDirs = /(^|\/)(node_modules|\.next|dist|build|coverage|\.cache|__pycache__|\.turbo|out|tmp)(\/|$)/;
const unquote = (token) => token.replace(/^['"]+|['"]+$/g, '');
const SHELL_PREFIX_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'while', 'until', 'do', '!', 'time', 'builtin', 'command', 'exec', '{']);
const DIR_CHANGING_CMDS = new Set(['cd', 'pushd', 'popd', 'eval', 'source', '.']);

const resolvePathFrom = (baseDir, target, home) => {
  if (!target) return '';
  if (target === '~' || target.startsWith('~/')) return path.join(home, target.slice(1));
  if (path.isAbsolute(target)) return target;
  return baseDir ? path.resolve(baseDir, target) : '';
};

const segmentHasDirChange = (segment) => {
  const words = parseSegmentWords(segment);
  let idx = 0;
  while (idx < words.length) {
    const word = words[idx];
    if (word.dynamic) return true;
    const val = word.value;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(val)) {
      idx += 1;
      continue;
    }
    if (SHELL_PREFIX_KEYWORDS.has(val)) {
      idx += 1;
      if (val === 'command' || val === 'builtin' || val === 'time' || val === 'exec') {
        while (idx < words.length && !words[idx].dynamic && words[idx].value.startsWith('-')) {
          const flag = words[idx].value;
          idx += 1;
          if (flag === '--') break;
          if (val === 'command' && /[vV]/.test(flag.slice(1))) return false;
        }
      }
      continue;
    }
    return DIR_CHANGING_CMDS.has(val);
  }
  return false;
};

const extractDirChangeArg = (segment) => {
  const match = /^\s*(?:env\s+(?:[A-Za-z_][A-Za-z0-9_]*=[^\s]+\s+)*)?(cd|pushd|popd)(?:\s+(.*))?$/.exec(segment.trim());
  if (!match) return null;
  const cmd = match[1];
  const rest = (match[2] || '').trim();
  if (cmd === 'popd' || !rest) return { cmd, arg: '' };
  let pos = 0;
  let endOpts = false;
  while (pos < rest.length) {
    const word = readShellWord(rest, pos);
    pos = word.end;
    if (!word.value) break;
    if (!endOpts && word.value === '--') {
      endOpts = true;
      continue;
    }
    if (!endOpts && /^-[LP]+$/.test(word.value)) continue;
    if (word.dynamic || word.value === '-') return { cmd, dynamic: true, arg: '' };
    return { cmd, dynamic: false, arg: word.value };
  }
  return { cmd, dynamic: false, arg: '' };
};

const stepQuote = (str, i, quote) => {
  const ch = str[i];
  if (quote === "'") return { quote: ch === "'" ? '' : "'", skip: 0, handled: true };
  if (ch === '\\' && i + 1 < str.length) return { quote, skip: 1, handled: true };
  if (ch === "'" && !quote) return { quote: "'", skip: 0, handled: true };
  if (ch === '"') return { quote: quote === '"' ? '' : '"', skip: 0, handled: true };
  return { quote, skip: 0, handled: false };
};

const extractCommandSubstitutions = (segment) => {
  const bodies = [];
  let quote = '';
  for (let i = 0; i < segment.length; i += 1) {
    const step = stepQuote(segment, i, quote);
    quote = step.quote;
    if (step.handled) {
      i += step.skip;
      continue;
    }
    const ch = segment[i];
    if (ch === '$' && segment[i + 1] === '(') {
      let depth = 1;
      let innerQuote = '';
      let j = i + 2;
      for (; j < segment.length && depth > 0; j += 1) {
        const inner = stepQuote(segment, j, innerQuote);
        innerQuote = inner.quote;
        if (inner.handled) {
          j += inner.skip;
          continue;
        }
        if (!innerQuote && segment[j] === '(') depth += 1;
        else if (!innerQuote && segment[j] === ')') depth -= 1;
      }
      if (depth === 0) {
        bodies.push(segment.slice(i + 2, j - 1));
        i = j - 1;
      }
      continue;
    }
    if (ch === '`') {
      let j = i + 1;
      for (; j < segment.length; j += 1) {
        if (segment[j] === '\\' && j + 1 < segment.length) { j += 1; continue; }
        if (segment[j] === '`') break;
      }
      if (j < segment.length && segment[j] === '`') {
        bodies.push(segment.slice(i + 1, j));
        i = j;
      }
    }
  }
  return bodies;
};

// Track literal cd/pushd/popd only to discover extra freeze roots, never to widen write access.
export const discoverRedirectFreezeHints = (command, initialDir, home = homedir(), depth = 0) => {
  if (depth > 4) return { enteredDirs: [], candidateTargets: [] };
  const cleaned = preprocessShell(command);
  const enteredDirs = [];
  const candidateTargets = [];
  const subshellStack = [];
  let pushdStack = [];
  let curDir = initialDir || '';
  for (const segment of splitSegments(cleaned)) {
    if (segment === '(') {
      subshellStack.push({ curDir, pushdStack: [...pushdStack] });
      continue;
    }
    if (segment === ')') {
      const snap = subshellStack.pop();
      curDir = snap ? snap.curDir : null;
      pushdStack = snap ? snap.pushdStack : [];
      continue;
    }
    for (const subBody of extractCommandSubstitutions(segment)) {
      const nested = discoverRedirectFreezeHints(subBody, curDir || initialDir || '', home, depth + 1);
      enteredDirs.push(...nested.enteredDirs);
      candidateTargets.push(...nested.candidateTargets);
    }
    const rawTargets = extractRedirectsFromSegment(segment);
    const embeddedDir = /(?:\$\(|`).*\b(?:cd|pushd|popd)\b/.test(segment);
    for (const target of rawTargets) {
      const cand = resolvePathFrom(embeddedDir ? null : curDir, target, home);
      if (cand) candidateTargets.push(cand);
    }
    const dirOp = extractDirChangeArg(segment);
    if (dirOp) {
      if (dirOp.cmd === 'popd') {
        curDir = pushdStack.length ? pushdStack.pop() : null;
      } else if (dirOp.dynamic) {
        curDir = null;
      } else {
        const nextDir = dirOp.arg ? resolvePathFrom(curDir, dirOp.arg, home) : home;
        if (dirOp.cmd === 'pushd') pushdStack.push(curDir);
        curDir = nextDir || null;
      }
      if (curDir) enteredDirs.push(curDir);
    } else if (segmentHasDirChange(segment)) {
      curDir = null;
    }
  }
  return { enteredDirs: [...new Set(enteredDirs)], candidateTargets: [...new Set(candidateTargets)] };
};

// Fail-closed under freeze: relative redirects after cd deny while absolute in-root redirects stay allowed.
export const resolveRedirectTargets = (command, initialDir, home = homedir()) => {
  const cleaned = preprocessShell(command);
  const resolved = [];
  const dirStack = [];
  let curDir = initialDir || '';
  for (const segment of splitSegments(cleaned)) {
    if (segment === '(') {
      dirStack.push(curDir);
      continue;
    }
    if (segment === ')') {
      curDir = dirStack.length ? dirStack.pop() : null;
      continue;
    }
    const rawTargets = extractRedirectsFromSegment(segment);
    const embeddedDir = /(?:\$\(|`).*\b(?:cd|pushd|popd)\b/.test(segment);
    for (const target of rawTargets) {
      resolved.push(resolvePathFrom(embeddedDir ? null : curDir, target, home));
    }
    if (segmentHasDirChange(segment)) curDir = null;
  }
  return resolved;
};

const evaluateSegment = (segment, noteAsk) => {
  const tokens = segment.trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return null;
  const args = (start) => tokens.slice(start).filter((token) => token !== '--').map(unquote);
  const bare = (token) => unquote(token.replace(/^["']|["']$/g, ''));
  if (['echo', 'printf'].includes(bare(tokens[0]))) return null;

  const rmIndex = tokens.findIndex((token) => bare(token) === 'rm' || bare(token).endsWith('/rm'));
  if (rmIndex >= 0) {
    const rmArgs = args(rmIndex + 1);
    const flags = rmArgs.filter((token) => token.startsWith('-'));
    const targets = rmArgs.filter((token) => !token.startsWith('-'));
    const recursive = flags.some((flag) => (flag.startsWith('--') ? flag === '--recursive' : /[rR]/.test(flag)));
    const force = flags.some((flag) => (flag.startsWith('--') ? flag === '--force' : /f/.test(flag)));
    if (recursive) {
      const root = targets.find((target) => rootTargets.has(target));
      if (root) return { decision: 'deny', reason: `recursive delete of ${root}; use an explicit project subdirectory` };
      if (force && !targets.some((target) => safeDeleteDirs.test(target))) {
        noteAsk(`recursive delete of ${targets.join(' ') || 'unknown target'}; confirm the path`);
      }
    }
  }

  const findIndex = tokens.findIndex((token) => bare(token) === 'find' || bare(token).endsWith('/find'));
  if (findIndex >= 0) {
    const findArgs = args(findIndex + 1);
    const destructive = findArgs.includes('-delete') || findArgs.some((token) => token === 'rm' || token.endsWith('/rm'));
    if (destructive) {
      const targets = findArgs.filter((token) => !token.startsWith('-') && token !== 'rm');
      const root = targets.find((target) => rootTargets.has(target));
      if (root) return { decision: 'deny', reason: `find deletes under ${root}; use an explicit project subdirectory` };
      noteAsk(`find -delete on ${targets.join(' ') || 'unknown path'}; confirm the scope`);
    }
  }

  const xargsIndex = tokens.findIndex((token) => bare(token) === 'xargs' || bare(token).endsWith('/xargs'));
  if (xargsIndex >= 0 && tokens.slice(xargsIndex + 1).some((token) => bare(token) === 'rm' || bare(token).endsWith('/rm'))) {
    noteAsk('xargs rm uses dynamic paths; confirm the input source');
  }

  if (/\bgit(?:\s+-C\s+\S+)?\s+push\b/i.test(segment)) {
    const defaultBranch = /(^|[\s:+])(main|master)(\s|$|:)/i.test(segment);
    const forced = /(--force\b|--force-with-lease\b|(^|\s)-f(\s|$))/i.test(segment);
    const plusRef = /(^|\s)\+(?:refs\/heads\/)?[^\s]+/i.test(segment);
    if (/--mirror\b/i.test(segment)) return { decision: 'deny', reason: 'git push --mirror can overwrite every remote ref; use a normal branch push' };
    if (/(^|\s)\+(?:refs\/heads\/)?(main|master)\b/i.test(segment)) {
      return { decision: 'deny', reason: 'force push to the default branch via +refspec; use a task branch and open a PR' };
    }
    if (forced && defaultBranch) return { decision: 'deny', reason: 'force push to the default branch; use a task branch and open a PR' };
    if (forced) noteAsk('force push rewrites remote history; confirm the branch');
    else if (plusRef) noteAsk('force refspec rewrites remote history; confirm the branch');
    else if (/--delete\b/i.test(segment)) noteAsk('git push --delete removes a remote branch; confirm the branch');
  }

  if (/\bchmod\s+-R\s+777\s+\//i.test(segment)) return { decision: 'deny', reason: 'world-writable recursive chmod on root' };
  if (/\bgit\s+reset\s+--hard\b/i.test(segment)) noteAsk('git reset --hard discards uncommitted work; confirm');
  if (/\bgit\s+clean\s+-[a-z]*[fd]/i.test(segment)) noteAsk('git clean removes untracked files; confirm');
  if (/\b(docker\s+system\s+prune|kubectl\s+delete|terraform\s+destroy)\b/i.test(segment)) noteAsk('destructive infrastructure command; confirm the target');
  return null;
};

export const decide = (command) => {
  const text = preprocessShell(command).trim();
  if (!text) return { decision: 'allow', reason: '' };

  let firstAsk = null;
  const noteAsk = (reason) => {
    if (!firstAsk) firstAsk = { decision: 'ask', reason };
  };

  for (const segment of splitSegments(text)) {
    if (segment === '(' || segment === ')') continue;
    const denied = evaluateSegment(segment, noteAsk);
    if (denied) return denied;
  }

  return firstAsk || { decision: 'allow', reason: '' };
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const command = args.length ? args.join(' ') : readFileSync(0, 'utf8');
  console.log(JSON.stringify(decide(command), null, 2));
}
