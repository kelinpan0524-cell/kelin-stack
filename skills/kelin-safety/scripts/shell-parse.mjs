export const isBlank = (ch) => ch === ' ' || ch === '\t';
export const isShellSep = (ch) => isBlank(ch) || ch === ';' || ch === '&' || ch === '|' || ch === '\n' || ch === '\r' || ch === '<' || ch === '>' || ch === '(' || ch === ')';

export const readShellWord = (text, start) => {
  let i = start;
  while (i < text.length) {
    if (isBlank(text[i])) { i += 1; continue; }
    if (text[i] === '\\' && text[i + 1] === '\n') { i += 2; continue; }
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
      if (ch === '\\' && quote === '"' && text[i + 1] === '\n') { i += 2; continue; }
      if (ch === '\\' && quote === '"' && i + 1 < text.length && '$`"\\'.includes(text[i + 1])) {
        value += text[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) { quote = ''; i += 1; continue; }
      if (quote === '"' && (ch === '$' || ch === '`')) dynamic = true;
      value += ch;
      i += 1;
      continue;
    }
    if (ch === '\\' && text[i + 1] === '\n') { i += 2; continue; }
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

// Removes line continuations, strips unquoted word-start # comments, and skips << / <<- heredoc bodies.
export const preprocessShell = (input) => {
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
      if (ch === '\\' && text[i + 1] === '\n') { i += 2; continue; }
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
    if (ch === '\\' && text[i + 1] === '\n') { i += 2; continue; }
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

export const splitSegments = (text) => {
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
      } else if (ch === quote) quote = '';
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

export const extractRedirectsFromSegment = (text) => {
  const targets = [];
  let quote = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < text.length) i += 1;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '\\' && i + 1 < text.length) { i += 1; continue; }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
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

export const parseSegmentWords = (segment) => {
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

export const redirectTargets = (command) => {
  const cleaned = preprocessShell(command);
  const targets = [];
  for (const segment of splitSegments(cleaned)) {
    if (segment === '(' || segment === ')') continue;
    targets.push(...extractRedirectsFromSegment(segment));
  }
  return targets;
};
