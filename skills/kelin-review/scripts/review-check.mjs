#!/usr/bin/env node
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeWorktreeFingerprint } from './fingerprint.mjs';
import { judgeContest, renderReviewMarkdown, validateReviewGate } from './review-gate.mjs';
import { evaluateReviewReport, extractTrailingVerdict, hasUnresolvedHighSeverity, hasVerdictRecord } from './review-legacy.mjs';

export { evaluateReviewReport, extractTrailingVerdict, hasUnresolvedHighSeverity, hasVerdictRecord, renderReviewMarkdown, validateReviewGate };

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const isInside = (baseReal, p) => p === baseReal || p.startsWith(`${baseReal}${path.sep}`);
const toPosixRel = (base, target) => path.relative(base, target).split(path.sep).join('/');
const canonicalizeParent = (p) => { try { return path.join(realpathSync(path.dirname(p)), path.basename(p)); } catch { return path.resolve(p); } };
const die = (msg, code = 2) => { console.error(msg); process.exit(code); };
const emit = (payload, code = 0) => { console.log(JSON.stringify(payload, null, 2)); process.exit(code); };

const parseFlagValue = (args, name, fallback = '') => {
  const idx = args.indexOf(name);
  if (idx < 0) return fallback;
  const next = args[idx + 1];
  if (!next || next.startsWith('-')) die(`${name} requires a value`);
  return next;
};

const checkNoSymlinkPath = (baseReal, targetPath, { requireFile = false } = {}) => {
  const abs = path.resolve(targetPath);
  const rel = path.relative(baseReal, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return { ok: false, error: `path escapes git repository: ${targetPath}` };
  let cursor = baseReal;
  for (const part of rel.split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    const st = lstatSync(cursor, { throwIfNoEntry: false });
    if (!st) break;
    if (st.isSymbolicLink()) return { ok: false, error: `refusing symlink in path: ${toPosixRel(baseReal, cursor)}` };
    if (!isInside(baseReal, realpathSync(cursor))) return { ok: false, error: `path escapes git repository: ${toPosixRel(baseReal, cursor)}` };
  }
  const finalSt = lstatSync(abs, { throwIfNoEntry: false });
  if (requireFile) {
    if (!finalSt) return { ok: false, error: `missing file: ${toPosixRel(baseReal, abs)}` };
    if (finalSt.isSymbolicLink() || !finalSt.isFile()) return { ok: false, error: `unsafe non-file target: ${toPosixRel(baseReal, abs)}` };
  } else if (finalSt && (finalSt.isSymbolicLink() || !finalSt.isFile())) {
    return { ok: false, error: `unsafe non-file target: ${toPosixRel(baseReal, abs)}` };
  }
  return { ok: true, abs, rel: toPosixRel(baseReal, abs) };
};

const atomicWriteSafe = (baseReal, targetPath, content) => {
  const chk = checkNoSymlinkPath(baseReal, targetPath);
  if (!chk.ok) throw new Error(chk.error);
  const dir = path.dirname(chk.abs);
  mkdirSync(dir, { recursive: true });
  if (!isInside(baseReal, realpathSync(dir))) throw new Error(`target directory escapes repository: ${targetPath}`);
  const tmpFile = path.join(dir, `.kelin-tmp-${process.pid}-${randomUUID()}`);
  try {
    writeFileSync(tmpFile, content, { flag: 'wx' });
    renameSync(tmpFile, chk.abs);
  } catch (err) {
    if (existsSync(tmpFile)) unlinkSync(tmpFile);
    throw err;
  }
  return chk.rel;
};

const resolveReadable = (repoReal, rawTarget, { allowInRepoSymlink = false } = {}) => {
  if (!existsSync(rawTarget)) return { ok: false, error: `${rawTarget}: not found` };
  if (!allowInRepoSymlink) return checkNoSymlinkPath(repoReal, rawTarget, { requireFile: true });
  const canonicalRaw = canonicalizeParent(rawTarget);
  const targetReal = realpathSync(rawTarget);
  if (!isInside(repoReal, canonicalRaw) || !isInside(repoReal, targetReal)) {
    return { ok: false, error: `${rawTarget}: must be inside git repository ${repoReal}` };
  }
  return { ok: true, abs: targetReal, rel: toPosixRel(repoReal, canonicalRaw) };
};

const writeStampAndExit = (rootReal, stampFile, record) => {
  try { atomicWriteSafe(rootReal, stampFile, `${JSON.stringify(record, null, 2)}\n`); }
  catch (err) { die(`--write refused: ${err.message}`); }
  const blocked = record.verdict === 'blocked';
  emit({ ok: !blocked, status: blocked ? 'BLOCKED' : 'CURRENT', ...record }, blocked ? 1 : 0);
};

const computeStatus = ({ expected, source, fingerprint, stale, blocked, verified }) => {
  if (!expected) return source ? 'UNVERIFIED' : 'MISSING';
  if (expected !== fingerprint || stale) return 'STALE';
  if (blocked) return 'BLOCKED';
  return verified ? 'CURRENT' : 'UNVERIFIED';
};

const normalizeUserPath = (rawInput, { rootUnreal, rootReal, repoUnreal, repoReal }) => {
  if (!path.isAbsolute(rawInput)) return path.resolve(rootReal, rawInput);
  const abs = path.resolve(rawInput);
  if (isInside(repoReal, abs)) return abs;
  if (isInside(repoUnreal, abs)) return path.join(repoReal, path.relative(repoUnreal, abs));
  if (isInside(rootUnreal, abs)) return path.join(rootReal, path.relative(rootUnreal, abs));
  return abs;
};

const handleJsonGate = (ctx) => {
  const { wt, repoReal, rootReal, pathCtx, stampFile, stampData, explicitGateArg, writeMode, renderMode, printMode, inspectMode } = ctx;
  const defaultGateFile = path.join(rootReal, '.kelin', 'review-gate.json');
  const defaultReportAbs = path.join(rootReal, '.kelin', 'review.md');
  let activeGatePath = '';
  let storedGateFile = '';
  let missingStampedGate = false;

  if (explicitGateArg) {
    const res = resolveReadable(repoReal, normalizeUserPath(explicitGateArg, pathCtx));
    if (!res.ok) die(`${explicitGateArg}: ${res.error}`);
    activeGatePath = res.abs;
    storedGateFile = res.rel;
  } else if (inspectMode && typeof stampData?.gateFile === 'string' && stampData.gateFile) {
    const res = resolveReadable(repoReal, path.resolve(repoReal, stampData.gateFile));
    if (!res.ok) missingStampedGate = true;
    else { activeGatePath = res.abs; storedGateFile = res.rel; }
  } else if (lstatSync(defaultGateFile, { throwIfNoEntry: false })) {
    const res = resolveReadable(repoReal, defaultGateFile);
    if (!res.ok) {
      if (writeMode || renderMode) die(`.kelin/review-gate.json: ${res.error}`);
      missingStampedGate = true;
    } else { activeGatePath = res.abs; storedGateFile = res.rel; }
  }

  let gateHash = null;
  let spec = null;
  let parseError = '';
  let gateResult = { ok: false, verdict: 'invalid', blocking: 0, openCounts: { p0: 0, p1: 0, p2: 0, p3: 0 }, totalFindings: 0, reviewers: 0, problems: [] };
  if (activeGatePath) {
    const gateRaw = readFileSync(activeGatePath, 'utf8');
    gateHash = sha256(gateRaw);
    try { spec = JSON.parse(gateRaw); }
    catch (err) { parseError = err instanceof Error ? err.message : String(err); gateResult.problems = [{ code: 'invalid-json', detail: parseError }]; }
    if (!parseError) gateResult = validateReviewGate(spec);
  }

  const nonBlocking = gateResult.problems.filter((p) => p.code !== 'blocking-finding');
  const gateValid = Boolean(activeGatePath) && !parseError && nonBlocking.length === 0;
  const namedReport = spec && typeof spec.report === 'string' && spec.report.trim() ? spec.report.trim() : '';
  const targetReportAbs = namedReport ? normalizeUserPath(namedReport, pathCtx) : defaultReportAbs;
  const selfOverwrite = Boolean(namedReport) && (targetReportAbs === activeGatePath || targetReportAbs === stampFile);

  if (renderMode) {
    if (!activeGatePath) die('--render requires a JSON review gate (.kelin/review-gate.json or --gate FILE)');
    if (!gateValid) die(`--render refused: invalid review gate (${parseError || nonBlocking.map((p) => `${p.code}: ${p.detail}`).join('; ')})`);
    if (selfOverwrite) die(`--render refused: report path cannot point to review gate or stamp file (${namedReport})`);
    const rendered = renderReviewMarkdown(spec);
    let renderedRel = '';
    try { renderedRel = atomicWriteSafe(repoReal, targetReportAbs, rendered); }
    catch (err) { die(`--render refused: ${err.message}`); }
    if (!writeMode) {
      emit({
        ok: true, sourceKind: 'json-gate', rendered: renderedRel, reportHash: sha256(rendered),
        gateFile: storedGateFile, gateHash, verdict: gateResult.verdict, blocking: gateResult.blocking, openCounts: gateResult.openCounts,
      });
    }
  }

  let reportFile = null;
  let reportHash = null;
  let reportError = selfOverwrite ? `report path cannot point to review gate or stamp file: ${namedReport}` : '';
  if (gateValid && !reportError && (namedReport || lstatSync(defaultReportAbs, { throwIfNoEntry: false }))) {
    const chk = checkNoSymlinkPath(repoReal, targetReportAbs, { requireFile: true });
    if (!chk.ok) reportError = chk.error;
    else { reportFile = chk.rel; reportHash = sha256(readFileSync(chk.abs, 'utf8')); }
  }

  const verdict = !gateValid ? 'invalid' : (gateResult.blocking > 0 ? 'blocked' : 'clean');
  const record = {
    sourceKind: 'json-gate', fingerprint: wt.fingerprint, head: wt.head, branch: wt.branch,
    statusLines: wt.statusLines, files: wt.files, verdict, gateFile: storedGateFile || null, gateHash,
    openCounts: gateResult.openCounts, ...(reportFile ? { reportFile } : {}), reportHash, createdAt: new Date().toISOString(),
  };
  if (printMode) emit(record);
  if (writeMode) {
    if (!activeGatePath) die('--write requires .kelin/review-gate.json, --gate FILE, or .kelin/review.md');
    if (!gateValid) die(`--write refused: invalid review gate (${parseError || nonBlocking.map((p) => `${p.code}: ${p.detail}`).join('; ')})`);
    if (reportError) die(`--write refused: companion report error (${reportError})`);
    writeStampAndExit(rootReal, stampFile, record);
  }

  let stale = missingStampedGate || Boolean(reportError);
  let blocked = gateResult.blocking > 0;
  let expected = '';
  let source = null;
  if (existsSync(stampFile)) {
    source = toPosixRel(repoReal, stampFile);
    expected = stampData?.fingerprint || '';
    if (stampData) {
      if (stampData.verdict === 'blocked') blocked = true;
      if (stampData.sourceKind !== 'json-gate' || (stampData.gateHash || null) !== gateHash) stale = true;
      if (explicitGateArg && stampData.gateFile && stampData.gateFile !== storedGateFile) stale = true;
      if (stampData.reportHash) {
        const stampedAbs = stampData.reportFile ? path.resolve(repoReal, stampData.reportFile) : defaultReportAbs;
        const chk = checkNoSymlinkPath(repoReal, stampedAbs, { requireFile: true });
        if (!chk.ok || sha256(readFileSync(chk.abs, 'utf8')) !== stampData.reportHash) stale = true;
      } else if (namedReport) stale = true;
    }
  }
  const status = computeStatus({ expected, source, fingerprint: wt.fingerprint, stale, blocked, verified: Boolean(stampData?.gateHash) && gateResult.ok });
  const problems = reportError ? [...gateResult.problems, { code: 'invalid-report', detail: reportError }] : gateResult.problems;
  emit({
    ok: status === 'CURRENT', status, source, sourceKind: 'json-gate', verdict, gateFile: storedGateFile || null,
    gateHash, openCounts: gateResult.openCounts, ...(reportFile ? { reportFile } : {}), reportHash,
    fingerprint: wt.fingerprint, head: wt.head, branch: wt.branch, changedFiles: record.files.length,
    ...(problems.length ? { problems } : {}),
  }, status === 'CURRENT' ? 0 : 1);
};

const main = async () => {
  const args = process.argv.slice(2);
  if (args[0] === '--compete') {
    try { emit(await judgeContest(JSON.parse(readFileSync(args[1],'utf8')))); }
    catch { emit({ ok:false, error:'Contest rejected' }, 1); }
  }
  if (args.includes('--help') || args.includes('-h')) {
    die('Usage: node review-check.mjs [--root DIR] [--write] [--render] [--print] [--gate FILE] [--review FILE]');
  }
  const root = path.resolve(parseFlagValue(args, '--root', process.cwd()));
  const gateArg = parseFlagValue(args, '--gate', '');
  const reviewArg = parseFlagValue(args, '--review', '');
  if (gateArg && reviewArg) die('cannot combine --gate and --review');

  const writeMode = args.includes('--write');
  const renderMode = args.includes('--render');
  const printMode = args.includes('--print');
  const inspectMode = !writeMode && !renderMode && !printMode;

  const wt = computeWorktreeFingerprint(root);
  if (!wt.isGit) die(`not a git repository: ${root}`);
  const repoReal = realpathSync(wt.repo);
  const rootReal = realpathSync(root);
  const pathCtx = { rootUnreal: root, rootReal, repoUnreal: path.resolve(wt.repo), repoReal };
  const stampFile = path.join(rootReal, '.kelin', 'review.json');
  const defaultGateFile = path.join(rootReal, '.kelin', 'review-gate.json');
  const defaultReviewFile = path.join(rootReal, '.kelin', 'review.md');

  let stampData = null;
  if (existsSync(stampFile)) {
    try { stampData = JSON.parse(readFileSync(stampFile, 'utf8')); } catch { stampData = null; }
  }

  const explicitGateArg = gateArg || (reviewArg.toLowerCase().endsWith('.json') ? reviewArg : '');
  const explicitMdArg = !explicitGateArg ? reviewArg : '';
  const useJsonGate = Boolean(explicitGateArg) || (!explicitMdArg && (
    Boolean(lstatSync(defaultGateFile, { throwIfNoEntry: false })) || (inspectMode && Boolean(stampData?.gateFile))
  ));
  if (useJsonGate) {
    handleJsonGate({ wt, repoReal, rootReal, pathCtx, stampFile, stampData, explicitGateArg, writeMode, renderMode, printMode, inspectMode });
    return;
  }
  if (renderMode) die('--render requires a JSON review gate (.kelin/review-gate.json or --gate FILE)');

  let activeReviewPath = '';
  let storedReportFile = '';
  let missingStampedReport = false;
  if (explicitMdArg) {
    const res = resolveReadable(repoReal, normalizeUserPath(explicitMdArg, pathCtx), { allowInRepoSymlink: true });
    if (!res.ok) die(`${explicitMdArg}: ${res.error}`);
    activeReviewPath = res.abs;
    storedReportFile = res.rel;
  } else if (inspectMode && typeof stampData?.reportFile === 'string' && stampData.reportFile) {
    const res = resolveReadable(repoReal, path.resolve(repoReal, stampData.reportFile), { allowInRepoSymlink: true });
    if (!res.ok) missingStampedReport = true;
    else { activeReviewPath = res.abs; storedReportFile = res.rel; }
  } else if (existsSync(defaultReviewFile)) {
    const res = resolveReadable(repoReal, defaultReviewFile, { allowInRepoSymlink: true });
    if (!res.ok) missingStampedReport = true;
    else { activeReviewPath = res.abs; storedReportFile = res.rel; }
  }

  let reportHash = null;
  let reportVerdict = 'stamp-only';
  let reportBody = '';
  let reportEval = { ok: false, verdict: null, source: 'none', reason: 'missing-report' };
  if (activeReviewPath) {
    reportBody = readFileSync(activeReviewPath, 'utf8');
    reportHash = sha256(reportBody);
    reportEval = evaluateReviewReport(reportBody);
    reportVerdict = hasUnresolvedHighSeverity(reportBody) ? 'blocked' : 'clean';
  }

  const record = {
    sourceKind: 'legacy-markdown', fingerprint: wt.fingerprint, head: wt.head, branch: wt.branch,
    statusLines: wt.statusLines, files: wt.files, verdict: reportVerdict, reportHash,
    ...(storedReportFile ? { reportFile: storedReportFile } : {}), createdAt: new Date().toISOString(),
  };
  if (printMode) emit(record);
  if (writeMode) {
    if (!activeReviewPath) die('--write requires a review report: write .kelin/review-gate.json, pass --gate/--review FILE, or write .kelin/review.md');
    if (!reportEval.ok) {
      die(reportEval.verdict === 'failed'
        ? `--write refused (${reportEval.reason}): report records an unresolved review failure; resolve it before stamping a valid verdict`
        : `--write requires a valid review verdict (${reportEval.reason}): add frontmatter verdict: clean|findings with notes, or end with CLEAN/FINDINGS`);
    }
    writeStampAndExit(rootReal, stampFile, record);
  }

  let expected = '';
  let source = '';
  let stale = missingStampedReport;
  let blocked = reportVerdict === 'blocked';
  if (explicitMdArg) {
    const match = /Worktree-Fingerprint:\s*([a-f0-9]{64})/i.exec(reportBody);
    expected = match ? match[1].toLowerCase() : '';
    source = explicitMdArg;
  } else if (existsSync(stampFile)) {
    expected = stampData?.fingerprint || '';
    source = toPosixRel(repoReal, stampFile);
    if (stampData) {
      if (stampData.verdict === 'blocked') blocked = true;
      if ((stampData.reportHash || null) !== reportHash) stale = true;
    }
  }
  const status = computeStatus({ expected, source, fingerprint: wt.fingerprint, stale, blocked, verified: Boolean(explicitMdArg || stampData?.reportHash) && reportEval.ok });
  emit({
    ok: status === 'CURRENT', status, source: source || null, sourceKind: 'legacy-markdown', verdict: reportVerdict,
    reportHash, fingerprint: wt.fingerprint, head: wt.head, branch: wt.branch, changedFiles: record.files.length,
  }, status === 'CURRENT' ? 0 : 1);
};

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(path.resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  main();
}
