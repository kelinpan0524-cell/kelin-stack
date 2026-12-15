import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootTargets = new Set(['/', '/*', '~', '~/', '~/*', '$HOME', '$HOME/', '$HOME/*']);
const safeDeleteDirs = /(^|\/)(node_modules|\.next|dist|build|coverage|\.cache|__pycache__|\.turbo|out|tmp)(\/|$)/;
const unquote = (token) => token.replace(/^['"]+|['"]+$/g, '');
const isBlank = (ch) => ch === ' ' || ch === '\t';
const isShellSep = (ch) => isBlank(ch) || ch === ';' || ch === '&' || ch === '|' || ch === '\n' || ch === '\r' || ch === '<' || ch === '>' || ch === '(' || ch === ')';

const readShellWord = (text, start) => {
  let i = start;
  while (i < text.length) {
    if (isBlank(text[i])) {
      i += 1;
      continue;
    }
    if (text[i] === '\\' && text[i + 1] === '\n') {
      i += 2;
      continue;
    }
    break;
  }
  if (i >= text.length || isShellSep(text[i])) return { value: '', end: i, dynamic: true, quoted: false };
  let value = '';
  let quote = '';
  let dynamic = false;
  let quoted = false;
  while (i < text.length) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && text[i + 1] === '\n') {
        i += 2;
        continue;
      }
      if (ch === '\\' && quote === '"' && i + 1 < text.length && '$`"\\'.includes(text[i + 1])) {
        value += text[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = '';
        i += 1;
        continue;
      }
      if (quote === '"' && (ch === '$' || ch === '`')) dynamic = true;
      value += ch;
      i += 1;
      continue;
    }
    if (ch === '\\' && text[i + 1] === '\n') {
      i += 2;
      continue;
    }
    if (isShellSep(ch)) break;
    if (ch === '\\' && i + 1 < text.length) {
      quoted = true;
      value += text[i + 1];
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quoted = true;
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === '$' || ch === '`' || ch === '*' || ch === '?') dynamic = true;
    value += ch;
    i += 1;
  }
  if (quote) return { value: '', end: i, dynamic: true, quoted };
  return { value, end: i, dynamic, quoted };
};

// Single-pass POSIX-aware preprocessor: removes line continuations (\+newline),
// strips unquoted word-start # comments, and skips << / <<- heredoc bodies.
const preprocessShell = (input) => {
  const text = String(input || '').replace(/\r\n/g, '\n');
  let out = '';
  let quote = '';
  let atWordStart = true;
  const pending = [];
  let i = 0;

  const hasOddTrailingBackslash = (str) => {
    let count = 0;
    for (let k = str.length - 1; k >= 0 && str[k] === '\\'; k -= 1) count += 1;
    return count % 2 === 1;
  };

  const consumeHeredocs = () => {
    while (pending.length && i < text.length) {
      const current = pending[0];
      const nl = text.indexOf('\n', i);
      let line = nl < 0 ? text.slice(i) : text.slice(i, nl);
      i = nl < 0 ? text.length : nl + 1;
      if (!current.quoted) {
        while (hasOddTrailingBackslash(line) && i < text.length) {
          const nextNl = text.indexOf('\n', i);
          const nextPart = nextNl < 0 ? text.slice(i) : text.slice(i, nextNl);
          i = nextNl < 0 ? text.length : nextNl + 1;
          line = line.slice(0, -1) + nextPart;
        }
      }
      const check = current.stripTabs ? line.replace(/^\t+/, '') : line;
      if (check === current.delim) pending.shift();
    }
  };

  while (i < text.length) {
    const ch = text[i];
    if (quote === "'") {
      out += ch;
      if (ch === "'") quote = '';
      i += 1;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && text[i + 1] === '\n') {
        i += 2;
        continue;
      }
      if (ch === '\\' && i + 1 < text.length) {
        out += ch + text[i + 1];
        i += 2;
        continue;
      }
      out += ch;
      if (ch === '"') quote = '';
      i += 1;
      continue;
    }
    if (ch === '\\' && text[i + 1] === '\n') {
      i += 2;
      continue;
    }
    if (ch === '\\' && i + 1 < text.length) {
      out += ch + text[i + 1];
      i += 2;
      atWordStart = false;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
      atWordStart = false;
      i += 1;
      continue;
    }
    if (ch === '#' && atWordStart) {
      const nl = text.indexOf('\n', i);
      i = nl < 0 ? text.length : nl;
      continue;
    }
    if (ch === '\n') {
      out += '\n';
      atWordStart = true;
      i += 1;
      if (pending.length) consumeHeredocs();
      continue;
    }
    if (ch === '<' && text[i + 1] === '<' && text[i + 2] === '<') {
      out += '<<<';
      atWordStart = true;
      i += 3;
      continue;
    }
    if (ch === '<' && text[i + 1] === '<') {
      let pos = i + 2;
      const stripTabs = text[pos] === '-';
      if (stripTabs) pos += 1;
      const word = readShellWord(text, pos);
      if (word.value) {
        pending.push({ delim: word.value, stripTabs, quoted: word.quoted });
        out += ' ';
        atWordStart = true;
        i = word.end;
        continue;
      }
    }
    out += ch;
    atWordStart = isShellSep(ch);
    i += 1;
  }
  return out;
};

const splitSegments = (text) => {
  const segments = [];
  let cur = '';
  let quote = '';
  const parenStack = [];
  const flush = () => {
    if (cur.trim()) {
      segments.push(cur.trim());
      cur = '';
    }
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && quote === '"' && i + 1 < text.length) {
        cur += text[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = '';
      }
      continue;
    }
    if (ch === '\\' && i + 1 < text.length) {
      cur += ch + text[i + 1];
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '(') {
      if (text[i - 1] === '$') {
        parenStack.push('cmdsub');
        cur += ch;
        continue;
      }
      if (!parenStack.includes('cmdsub') && !cur.trim()) {
        parenStack.push('subshell');
        segments.push('(');
        continue;
      }
      parenStack.push('other');
      cur += ch;
      continue;
    }
    if (ch === ')') {
      const kind = parenStack.pop();
      if (kind === 'subshell') {
        flush();
        segments.push(')');
        continue;
      }
      cur += ch;
      continue;
    }
    if (ch === '&' && (text[i - 1] === '>' || text[i - 1] === '<' || text[i + 1] === '>')) {
      cur += ch;
      continue;
    }
    if (ch === '|' && text[i - 1] === '>') {
      cur += ch;
      continue;
    }
    if (!parenStack.includes('cmdsub') && (ch === ';' || ch === '&' || ch === '|' || ch === '\n' || ch === '\r')) {
      flush();
      continue;
    }
    cur += ch;
  }
  flush();
  return segments;
};

const extractRedirectsFromSegment = (text) => {
  const targets = [];
  let quote = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < text.length) i += 1;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '\\' && i + 1 < text.length) {
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '>') {
      let pos = i + 1;
      if (text[pos] === '>' || text[pos] === '|') pos += 1;
      if (text[pos] === '&') {
        const rest = readShellWord(text, pos + 1);
        if (/^(?:\d+|-)$/.test(rest.value)) {
          i = Math.max(i, rest.end - 1);
          continue;
        }
        pos += 1;
      }
      const word = readShellWord(text, pos);
      i = Math.max(i, word.end - 1);
      if (!word.dynamic && /^\/dev\/(null|stdout|stderr|tty)$/.test(word.value)) continue;
      targets.push(word.dynamic || !word.value ? '' : word.value);
      continue;
    }
    if (
      ch === 't' &&
      text.slice(i, i + 3) === 'tee' &&
      (i === 0 || isShellSep(text[i - 1])) &&
      (i + 3 === text.length || isBlank(text[i + 3]))
    ) {
      let pos = i + 3;
      while (pos < text.length) {
        while (pos < text.length && isBlank(text[pos])) pos += 1;
        if (pos >= text.length || isShellSep(text[pos])) break;
        const word = readShellWord(text, pos);
        if (word.end <= pos) break;
        pos = word.end;
        if (!word.dynamic && word.value.startsWith('-')) continue;
        if (!word.dynamic && /^\/dev\/(null|stdout|stderr|tty)$/.test(word.value)) continue;
        targets.push(word.dynamic || !word.value ? '' : word.value);
      }
      i = Math.max(i, pos - 1);
    }
  }
  return targets;
};

const skipRedirectOp = (segment, pos) => {
  let i = pos;
  while (i < segment.length && segment[i] >= '0' && segment[i] <= '9') i += 1;
  if (segment[i] === '&' && segment[i + 1] === '>') {
    i += segment[i + 2] === '>' ? 3 : 2;
    return readShellWord(segment, i).end;
  }
  if (segment[i] !== '<' && segment[i] !== '>') return -1;
  if (segment[i] === '<' && segment[i + 1] === '<' && segment[i + 2] === '<') i += 3;
  else if (segment[i] === '<' && segment[i + 1] === '<') i += segment[i + 2] === '-' ? 3 : 2;
  else if ((segment[i] === '>' && (segment[i + 1] === '>' || segment[i + 1] === '|' || segment[i + 1] === '&')) || (segment[i] === '<' && (segment[i + 1] === '&' || segment[i + 1] === '>'))) i += 2;
  else i += 1;
  return readShellWord(segment, i).end;
};

const parseSegmentWords = (segment) => {
  const words = [];
  let pos = 0;
  while (pos < segment.length && (isBlank(segment[pos]) || segment[pos] === '(' || segment[pos] === '{')) pos += 1;
  while (pos < segment.length) {
    while (pos < segment.length && isBlank(segment[pos])) pos += 1;
    if (pos >= segment.length) break;
    const afterRedir = skipRedirectOp(segment, pos);
    if (afterRedir > pos) {
      pos = afterRedir;
      continue;
    }
    if (isShellSep(segment[pos])) break;
    const word = readShellWord(segment, pos);
    if (word.end <= pos) break;
    words.push(word);
    pos = word.end;
  }
  return words;
};

const resolvePathFrom = (baseDir, target, home) => {
  if (!target) return '';
  if (target === '~' || target.startsWith('~/')) return path.join(home, target.slice(1));
  if (path.isAbsolute(target)) return target;
  return baseDir ? path.resolve(baseDir, target) : '';
};

const SHELL_PREFIX_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'while', 'until', 'do', '!', 'time', 'builtin', 'command', 'exec', '{']);
const DIR_CHANGING_CMDS = new Set(['cd', 'pushd', 'popd', 'eval', 'source', '.']);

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

export const redirectTargets = (command) => {
  const cleaned = preprocessShell(command);
  const targets = [];
  for (const segment of splitSegments(cleaned)) {
    if (segment === '(' || segment === ')') continue;
    targets.push(...extractRedirectsFromSegment(segment));
  }
  return targets;
};

const extractDirChangeArg = (segment) => {
  const match = /^\s*(?:env\s+(?:[A-Za-z_][A-Za-z0-9_]*=[^\s]+\s+)*)?(cd|pushd|popd)(?:\s+(.*))?$/.exec(segment.trim());
  if (!match) return null;
  const cmd = match[1];
  const rest = (match[2] || '').trim();
  if (cmd === 'popd') return { cmd, arg: '' };
  if (!rest) return { cmd, arg: '' };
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

const extractCommandSubstitutions = (segment) => {
  const bodies = [];
  let quote = '';
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (quote === "'") {
      if (ch === "'") quote = '';
      continue;
    }
    if (ch === '\\' && i + 1 < segment.length) {
      i += 1;
      continue;
    }
    if (ch === "'" && !quote) {
      quote = "'";
      continue;
    }
    if (ch === '"') {
      quote = quote === '"' ? '' : '"';
      continue;
    }
    if (ch === '$' && segment[i + 1] === '(') {
      let depth = 1;
      let innerQuote = '';
      let j = i + 2;
      for (; j < segment.length && depth > 0; j += 1) {
        const c = segment[j];
        if (innerQuote === "'") {
          if (c === "'") innerQuote = '';
          continue;
        }
        if (c === '\\' && j + 1 < segment.length) {
          j += 1;
          continue;
        }
        if (c === "'" && !innerQuote) {
          innerQuote = "'";
          continue;
        }
        if (c === '"') {
          innerQuote = innerQuote === '"' ? '' : '"';
          continue;
        }
        if (!innerQuote && c === '(') depth += 1;
        else if (!innerQuote && c === ')') depth -= 1;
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
        if (segment[j] === '\\' && j + 1 < segment.length) {
          j += 1;
          continue;
        }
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

// Track sequential literal cd/pushd/popd (including inside $(...) and backticks) only to discover extra freeze roots.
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

// Fail-closed under freeze: never predict a cd/pushd/popd target to allow relative writes.
// Absolute redirects remain allowed if inside the frozen root; relative redirects after cd deny.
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
