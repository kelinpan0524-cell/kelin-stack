import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { decide, redirectTargets } from '../../kelin-safety/scripts/check-command.mjs';

const hook = path.resolve(import.meta.dirname, '..', '..', '..', 'hooks', 'pre-tool-use.mjs');
const freeze = path.resolve(import.meta.dirname, '..', '..', 'kelin-safety', 'scripts', 'freeze.mjs');

const runHook = (payload, env = {}) => spawnSync(process.execPath, [hook], {
  encoding: 'utf8',
  input: JSON.stringify(payload),
  env: { ...process.env, KELIN_SAFETY: 'strict', ...env },
});

test('decide blocks catastrophic deletes and force pushes to the default branch', () => {
  assert.equal(decide('rm -rf /').decision, 'deny');
  assert.equal(decide('sudo rm -rf -- /').decision, 'deny');
  assert.equal(decide('rm -rf ~').decision, 'deny');
  assert.equal(decide('rm -rf $HOME').decision, 'deny');
  assert.equal(decide('rm -rf "/"').decision, 'deny');
  assert.equal(decide("rm -rf '/'").decision, 'deny');
  assert.equal(decide('find / -delete').decision, 'deny');
  assert.equal(decide('git push --force origin main').decision, 'deny');
  assert.equal(decide('git push origin +main').decision, 'deny');
  assert.equal(decide('git push --mirror origin').decision, 'deny');
  assert.equal(decide('chmod -R 777 /').decision, 'deny');
});

test('decide allows safe build deletes and asks for risky ones', () => {
  assert.equal(decide('rm -rf node_modules').decision, 'allow');
  assert.equal(decide('rm -rf .next dist coverage').decision, 'allow');
  assert.equal(decide('rm -rf src/build-output').decision, 'ask');
  assert.equal(decide('find . -name "*.log" -delete').decision, 'ask');
  assert.equal(decide('echo x | xargs rm -rf').decision, 'ask');
  assert.equal(decide('git push -f origin feature/x').decision, 'ask');
  assert.equal(decide('git push origin +feature/x').decision, 'ask');
  assert.equal(decide('git reset --hard').decision, 'ask');
  assert.equal(decide('git clean -fdx').decision, 'ask');
  assert.equal(decide('echo "rm -rf /"').decision, 'allow');
});

test('hook emits a deny decision and stays silent on allow', () => {
  const denied = runHook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm -rf /' } });
  assert.equal(denied.status, 0);
  const payload = JSON.parse(denied.stdout);
  assert.equal(payload.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(payload.hookSpecificOutput.permissionDecisionReason, /recursive delete/);

  const allowed = runHook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls -la' } });
  assert.equal(allowed.status, 0);
  assert.equal(allowed.stdout, '');
});

test('freeze blocks writes outside the allowed roots and clear lifts it', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-freeze-'));
  await mkdir(path.join(dir, 'src'), { recursive: true });
  await mkdir(path.join(dir, 'docs'), { recursive: true });

  const set = spawnSync(process.execPath, [freeze, 'set', 'src', '--root', dir], { encoding: 'utf8' });
  assert.equal(set.status, 0, set.stderr);

  const inside = runHook({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(dir, 'src/a.ts') } }, { ZCODE_PROJECT_DIR: dir });
  assert.equal(inside.status, 0);
  assert.equal(inside.stdout, '');

  const outside = runHook({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(dir, 'docs/b.md') } }, { ZCODE_PROJECT_DIR: dir });
  assert.equal(outside.status, 0);
  assert.equal(JSON.parse(outside.stdout).hookSpecificOutput.permissionDecision, 'deny');

  const clear = spawnSync(process.execPath, [freeze, 'clear', '--root', dir], { encoding: 'utf8' });
  assert.equal(clear.status, 0, clear.stderr);
  const after = runHook({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(dir, 'docs/b.md') } }, { ZCODE_PROJECT_DIR: dir });
  assert.equal(after.stdout, '');
});

test('a corrupt freeze file fails closed', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-freeze-broken-'));
  await mkdir(path.join(dir, '.kelin'), { recursive: true });
  await writeFile(path.join(dir, '.kelin', 'freeze.json'), '{broken');
  const result = runHook({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(dir, 'a.ts') } }, { ZCODE_PROJECT_DIR: dir });
  assert.equal(result.status, 0);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(payload.hookSpecificOutput.permissionDecisionReason, /unreadable/);
});

test('freeze blocks bash redirection outside the allowed roots', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-freeze-bash-'));
  await mkdir(path.join(dir, 'src'), { recursive: true });
  await mkdir(path.join(dir, 'docs'), { recursive: true });
  spawnSync(process.execPath, [freeze, 'set', 'src', '--root', dir], { encoding: 'utf8' });

  const blocked = runHook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'echo x > docs/b.md' } }, { ZCODE_PROJECT_DIR: dir });
  assert.equal(JSON.parse(blocked.stdout).hookSpecificOutput.permissionDecision, 'deny');

  const allowed = runHook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'echo x > src/a.ts' } }, { ZCODE_PROJECT_DIR: dir });
  assert.equal(allowed.stdout, '');

  const devnull = runHook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'echo x > /dev/null' } }, { ZCODE_PROJECT_DIR: dir });
  assert.equal(devnull.stdout, '');
});

test('wrappers do not bypass safety decisions', () => {
  assert.equal(decide('sh -c "rm -rf /"').decision, 'deny');
  assert.equal(decide('git -C /some/dir push --force origin main').decision, 'deny');
  assert.equal(decide('rm -rf /tmp/build-cache').decision, 'allow');
});

test('deny always takes precedence over an earlier ask in compound commands', () => {
  assert.equal(decide('rm -rf src/build-output && rm -rf /').decision, 'deny');
  assert.equal(decide('git reset --hard && chmod -R 777 /').decision, 'deny');
  assert.equal(decide('rm -rf src/build-output && git push --force origin main').decision, 'deny');
  assert.equal(decide('echo ok\nrm -rf /').decision, 'deny');
  assert.equal(decide('printf ok\ngit push --force origin main').decision, 'deny');
  assert.equal(decide('echo ok\ngit reset --hard\nchmod -R 777 /').decision, 'deny');
  assert.equal(decide('cat <<< hi\nrm -rf /').decision, 'deny');
  assert.equal(decide('# cat <<EOF\nrm -rf /').decision, 'deny');
});

const runAgyHook = (payload, env = {}) => {
  const clean = { ...process.env, ...env };
  delete clean.ZCODE_PLUGIN_ROOT;
  delete clean.ZCODE_PROJECT_DIR;
  return spawnSync(process.execPath, [hook, '--host', 'antigravity'], {
    encoding: 'utf8',
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    env: clean,
  });
};

test('antigravity PreToolUse maps off/allow to ask (defer), risky to force_ask, catastrophic to deny', () => {
  const off = runAgyHook(
    { hookEventName: 'PreToolUse', toolCall: { name: 'run_command', args: { CommandLine: 'rm -rf /' } } },
    { KELIN_SAFETY: 'off' },
  );
  assert.equal(off.status, 0);
  assert.deepEqual(JSON.parse(off.stdout), { decision: 'ask' });

  const safe = runAgyHook(
    { hookEventName: 'PreToolUse', toolCall: { name: 'run_command', args: { CommandLine: 'ls -la' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(safe.status, 0);
  assert.deepEqual(JSON.parse(safe.stdout), { decision: 'ask' });

  const riskyStrict = runAgyHook(
    { hookEventName: 'PreToolUse', toolCall: { name: 'run_command', args: { CommandLine: 'git reset --hard' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(riskyStrict.status, 0);
  assert.equal(JSON.parse(riskyStrict.stdout).decision, 'force_ask');

  const riskyRelaxed = runAgyHook(
    { hookEventName: 'PreToolUse', toolCall: { name: 'run_command', args: { CommandLine: 'git reset --hard' } } },
    { KELIN_SAFETY: 'relaxed' },
  );
  assert.equal(riskyRelaxed.status, 0);
  assert.deepEqual(JSON.parse(riskyRelaxed.stdout), { decision: 'ask' });

  const catastrophic = runAgyHook(
    { hookEventName: 'PreToolUse', toolCall: { name: 'run_command', args: { CommandLine: 'rm -rf /' } } },
    { KELIN_SAFETY: 'relaxed' },
  );
  assert.equal(catastrophic.status, 0);
  assert.equal(JSON.parse(catastrophic.stdout).decision, 'deny');

  const invalid = runAgyHook('not json', { KELIN_SAFETY: 'strict' });
  assert.equal(invalid.status, 0);
  assert.deepEqual(JSON.parse(invalid.stdout), { decision: 'ask' });

  const jsonNull = runAgyHook('null', { KELIN_SAFETY: 'strict' });
  assert.equal(jsonNull.status, 0);
  assert.deepEqual(JSON.parse(jsonNull.stdout), { decision: 'ask' });

  const zcodeNull = runHook('null');
  assert.equal(zcodeNull.status, 0);
  assert.equal(zcodeNull.stdout, '');

  const invalidMode = runAgyHook(
    { hookEventName: 'PreToolUse', toolCall: { name: 'run_command', args: { CommandLine: 'rm -rf /' } } },
    { KELIN_SAFETY: 'typo-mode' },
  );
  assert.equal(invalidMode.status, 0);
  assert.equal(JSON.parse(invalidMode.stdout).decision, 'deny');
  assert.match(invalidMode.stderr, /invalid KELIN_SAFETY/);
});

test('antigravity PreToolUse enforces edit freeze on write_file, edit_file and run_command redirection', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-freeze-agy-'));
  await mkdir(path.join(dir, 'src'), { recursive: true });
  await mkdir(path.join(dir, 'docs'), { recursive: true });
  assert.equal(spawnSync(process.execPath, [freeze, 'set', 'src', '--root', dir], { encoding: 'utf8' }).status, 0);

  const inside = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'write_file', args: { Path: path.join(dir, 'src/ok.js') } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.deepEqual(JSON.parse(inside.stdout), { decision: 'ask' });

  const outsideWrite = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'write_file', args: { Path: path.join(dir, 'docs/nope.md') } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(outsideWrite.stdout).decision, 'deny');

  const outsideEdit = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'edit_file', args: { Path: path.join(dir, 'docs/nope.md') } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(outsideEdit.stdout).decision, 'deny');

  const outsideRedirect = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'echo hi > docs/nope.md' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(outsideRedirect.stdout).decision, 'deny');

  const explicitCwdOutside = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'echo hi > nope.md', Cwd: path.join(dir, 'docs') } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(explicitCwdOutside.stdout).decision, 'deny');

  const explicitCwdInside = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'echo hi > ok.js', Cwd: path.join(dir, 'src') } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.deepEqual(JSON.parse(explicitCwdInside.stdout), { decision: 'ask' });

  const askPlusFreezeStrict = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'git reset --hard && echo hi > docs/nope.md' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(askPlusFreezeStrict.stdout).decision, 'deny');

  const askPlusFreezeRelaxed = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'git reset --hard && echo hi > docs/nope.md' } } },
    { KELIN_SAFETY: 'relaxed' },
  );
  assert.equal(JSON.parse(askPlusFreezeRelaxed.stdout).decision, 'deny');

  // Tight redirect, quoted path with spaces, dynamic redirect, and quoted non-redirect
  const tightRedirect = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'echo hi>docs/nope.md' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(tightRedirect.stdout).decision, 'deny');

  const quotedSpaces = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'echo hi > "docs/my file.md"' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(quotedSpaces.stdout).decision, 'deny');

  const dynamicRedirect = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'echo hi > $OUT' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(dynamicRedirect.stdout).decision, 'deny');

  const quotedLiteral = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'echo "hi > docs/nope.md"' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.deepEqual(JSON.parse(quotedLiteral.stdout), { decision: 'ask' });

  // Event cwd is a subdirectory under workspacePaths root where .kelin/freeze.json lives
  const subCwdWrite = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: path.join(dir, 'docs'), workspacePaths: [dir], toolCall: { name: 'write_file', args: { Path: 'sub.md' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(subCwdWrite.stdout).decision, 'deny');

  const subCwdRedirect = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: path.join(dir, 'docs'), workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'echo x > sub.md' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(subCwdRedirect.stdout).decision, 'deny');

  // cd changes directory mid-command before relative redirect
  const cdOutside = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: path.join(dir, 'src'), workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'cd ../docs && echo x > nope.md' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(cdOutside.stdout).decision, 'deny');

  const subshellCdOutside = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: path.join(dir, 'src'), workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: '(cd ../docs && echo x > nope.md)' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(subshellCdOutside.stdout).decision, 'deny');

  const cdDynamic = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: path.join(dir, 'src'), workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'cd "$TARGET" && echo x > out.md' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(cdDynamic.stdout).decision, 'deny');

  // Under freeze, relative redirects after cd fail closed; absolute paths inside frozen root stay allowed
  const cdRelativeDenied = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'cd src && echo x > ok.js' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(cdRelativeDenied.stdout).decision, 'deny');

  const cdPhysicalDenied = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'cd -P src/.. && echo x > ok.js' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(cdPhysicalDenied.stdout).decision, 'deny');

  const cdAbsoluteInside = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: `cd src && echo x > "${path.join(dir, 'src', 'ok.js')}"` } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.deepEqual(JSON.parse(cdAbsoluteInside.stdout), { decision: 'ask' });

  // Heredoc body containing > does not trigger false freeze deny, while redirect on heredoc command line still does
  const heredocSafe = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: "cat <<'EOF'\na > docs/notes.txt\nEOF" } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.deepEqual(JSON.parse(heredocSafe.stdout), { decision: 'ask' });

  const heredocOutside = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: "cat <<'EOF' > docs/out.txt\nhello\nEOF" } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(heredocOutside.stdout).decision, 'deny');

  // Non-breaking space after tee terminates cleanly without hanging
  assert.deepEqual(redirectTargets('echo hi | tee \u00a0out.txt'), ['\u00a0out.txt']);

  // Here-string <<< must not eat subsequent lines
  const hereStringFollowup = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'cat <<< hi\necho x > docs/nope.md' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(hereStringFollowup.stdout).decision, 'deny');

  // Subshell cd does not leak into parent shell relative redirect after )
  const subshellRestore = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: path.join(dir, 'docs'), workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: '(cd ../src && echo a > ok.js) && echo b > nope.md' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(subshellRestore.stdout).decision, 'deny');

  // File descriptor duplication 2>&1 does not false-deny under freeze; &> and >| still deny outside freeze
  const fdDup = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'ls 2>&1' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.deepEqual(JSON.parse(fdDup.stdout), { decision: 'ask' });

  const ampRedirect = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'echo hi &>docs/out.log' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(ampRedirect.stdout).decision, 'deny');

  const clobberRedirect = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'echo hi >| docs/out.log' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(clobberRedirect.stdout).decision, 'deny');

  // Shell comment containing << must not swallow subsequent lines
  const commentHeredoc = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'echo ok # <<EOF\necho hi > docs/nope.md' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(commentHeredoc.stdout).decision, 'deny');

  // cd in pipeline, conditional branch, or command substitution never falsely moves parent shell into allowed root
  for (const cmd of [
    'cd ../src | cat; echo x > nope.md',
    'false && cd ../src; echo x > nope.md',
    'true || cd ../src; echo x > nope.md',
    'echo $(cd ../src); echo x > nope.md',
    'cd ../src; echo x > nope.md',
  ]) {
    const res = runAgyHook(
      { hookEventName: 'PreToolUse', cwd: path.join(dir, 'docs'), workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: cmd } } },
      { KELIN_SAFETY: 'strict' },
    );
    assert.equal(JSON.parse(res.stdout).decision, 'deny', `expected deny for: ${cmd}`);
  }

  const cmdSubCd = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: path.join(dir, 'src'), workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'echo $(cd ../docs && echo x > nope.md)' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(cmdSubCd.stdout).decision, 'deny');

  // Escaped space or backslash-newline continuation before # is part of the word, NOT a comment
  const escapedSpaceHash = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'echo a\\ #b > docs/nope.md' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(escapedSpaceHash.stdout).decision, 'deny');

  const lineContinuationHash = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'echo a\\\n#b > docs/nope.md' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(lineContinuationHash.stdout).decision, 'deny');

  const multilineQuoteHash = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'echo "a\n#b" > docs/nope.md' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(multilineQuoteHash.stdout).decision, 'deny');

  // Predicted cd directory does not leak past && into a subsequent ; or || branch
  for (const cmd of [
    'cd ../src && echo a; echo b > nope.md',
    'cd ../src && echo a || echo b > nope.md',
    'command cd ../docs && echo x > nope.md',
    'command -p -- cd ../docs && echo x > nope.md',
    'if cd ../docs; then echo x > nope.md; fi',
    'FOO=1 cd ../docs && echo x > nope.md',
    'eval "cd ../docs" && echo x > nope.md',
  ]) {
    const res = runAgyHook(
      { hookEventName: 'PreToolUse', cwd: path.join(dir, 'src'), workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: cmd } } },
      { KELIN_SAFETY: 'strict' },
    );
    assert.equal(JSON.parse(res.stdout).decision, 'deny', `expected deny for: ${cmd}`);
  }

  // Heredoc delimiter split across backslash-newline still terminates cleanly and scans following commands
  const heredocLineContDelim = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: "cat <<EO\\\nF\nhi\nEOF\necho x > docs/nope.md" } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(heredocLineContDelim.stdout).decision, 'deny');

  // Unquoted heredoc body terminator split by backslash-newline terminates in bash; quoted heredoc does not
  const heredocUnquotedBodyCont = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: "cat <<EOF\nhi\nEO\\\nF\necho x > docs/nope.md" } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(heredocUnquotedBodyCont.stdout).decision, 'deny');

  // Double-quoted heredoc delimiter preserves literal backslash before non-special chars (POSIX 2.2.3)
  const heredocDquoteBackslash = runAgyHook(
    { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: 'cat <<"\\EOF"\nhi\n\\EOF\necho x > docs/nope.md' } } },
    { KELIN_SAFETY: 'strict' },
  );
  assert.equal(JSON.parse(heredocDquoteBackslash.stdout).decision, 'deny');

  // Leading redirection before cd still invalidates cwd under freeze
  for (const cmd of [
    '2>/dev/null cd ../docs && echo x > nope.md',
    '</dev/null cd ../docs && echo x > nope.md',
  ]) {
    const res = runAgyHook(
      { hookEventName: 'PreToolUse', cwd: path.join(dir, 'src'), workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: cmd } } },
      { KELIN_SAFETY: 'strict' },
    );
    assert.equal(JSON.parse(res.stdout).decision, 'deny', `expected deny for: ${cmd}`);
  }

  // command -v / -V only inspects cd without changing directory
  for (const cmd of [
    'command -v cd >/dev/null && echo x > ok.js',
    'command -V cd >/dev/null && echo x > ok.js',
  ]) {
    const res = runAgyHook(
      { hookEventName: 'PreToolUse', cwd: path.join(dir, 'src'), workspacePaths: [dir], toolCall: { name: 'run_command', args: { CommandLine: cmd } } },
      { KELIN_SAFETY: 'strict' },
    );
    assert.deepEqual(JSON.parse(res.stdout), { decision: 'ask' }, `expected defer for: ${cmd}`);
  }
});

test('KELIN_SAFETY and KELIN_WORKFLOW_GATE are decoupled across targeted and empty-target writes without weakening freeze or read-only modes', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'kelin-dual-switch-'));
  await mkdir(path.join(dir, '.kelin'), { recursive: true });
  await mkdir(path.join(dir, 'src'), { recursive: true });
  await mkdir(path.join(dir, 'docs'), { recursive: true });
  await writeFile(path.join(dir, '.kelin', 'state.json'), JSON.stringify({ mode: 'feature', phase: 'intake', history: [] }));

  const targetWrite = { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(dir, 'src', 'a.ts') }, cwd: dir };
  const emptyTargetWrite = { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: {}, cwd: dir };

  // Default: KELIN_SAFETY=off, KELIN_WORKFLOW_GATE=on -> blocks unplanned coding writes on BOTH branches
  const envDefault = { ZCODE_PROJECT_DIR: dir, KELIN_SAFETY: 'off', KELIN_WORKFLOW_GATE: '' };
  assert.equal(JSON.parse(runHook(targetWrite, envDefault).stdout).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(JSON.parse(runHook(emptyTargetWrite, envDefault).stdout).hookSpecificOutput.permissionDecision, 'deny');

  // Invalid KELIN_WORKFLOW_GATE fails closed to on on BOTH branches with stderr warning
  for (const bad of ['false', '0', 'disabled', 'typo']) {
    const tRes = runHook(targetWrite, { ZCODE_PROJECT_DIR: dir, KELIN_SAFETY: 'off', KELIN_WORKFLOW_GATE: bad });
    assert.equal(JSON.parse(tRes.stdout).hookSpecificOutput.permissionDecision, 'deny', `target bad=${bad}`);
    assert.match(tRes.stderr, /invalid KELIN_WORKFLOW_GATE/);
    const eRes = runHook(emptyTargetWrite, { ZCODE_PROJECT_DIR: dir, KELIN_SAFETY: 'off', KELIN_WORKFLOW_GATE: bad });
    assert.equal(JSON.parse(eRes.stdout).hookSpecificOutput.permissionDecision, 'deny', `empty bad=${bad}`);
  }

  // Explicit KELIN_WORKFLOW_GATE=off skips coding workflow write-gate on BOTH branches
  const envOff = { ZCODE_PROJECT_DIR: dir, KELIN_SAFETY: 'off', KELIN_WORKFLOW_GATE: 'off' };
  assert.equal(runHook(targetWrite, envOff).stdout, '');
  assert.equal(runHook(emptyTargetWrite, envOff).stdout, '');

  // Antigravity also respects KELIN_WORKFLOW_GATE=off on both branches
  const agyTarget = { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'write_file', args: { Path: path.join(dir, 'src', 'a.ts') } } };
  const agyEmpty = { hookEventName: 'PreToolUse', cwd: dir, workspacePaths: [dir], toolCall: { name: 'write_file', args: {} } };
  assert.equal(JSON.parse(runAgyHook(agyTarget, { KELIN_SAFETY: 'off', KELIN_WORKFLOW_GATE: 'on' }).stdout).decision, 'deny');
  assert.equal(JSON.parse(runAgyHook(agyEmpty, { KELIN_SAFETY: 'off', KELIN_WORKFLOW_GATE: 'on' }).stdout).decision, 'deny');
  assert.deepEqual(JSON.parse(runAgyHook(agyTarget, { KELIN_SAFETY: 'off', KELIN_WORKFLOW_GATE: 'off' }).stdout), { decision: 'ask' });
  assert.deepEqual(JSON.parse(runAgyHook(agyEmpty, { KELIN_SAFETY: 'off', KELIN_WORKFLOW_GATE: 'off' }).stdout), { decision: 'ask' });

  // KELIN_WORKFLOW_GATE=off does NOT weaken edit freeze when KELIN_SAFETY=strict (both branches!)
  assert.equal(spawnSync(process.execPath, [freeze, 'set', 'src', '--root', dir], { encoding: 'utf8' }).status, 0);
  const envStrictGateOff = { ZCODE_PROJECT_DIR: dir, KELIN_SAFETY: 'strict', KELIN_WORKFLOW_GATE: 'off' };
  assert.equal(runHook(targetWrite, envStrictGateOff).stdout, '', 'inside freeze allowed when workflow gate off');
  const outsideWrite = { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(dir, 'docs', 'b.md') }, cwd: dir };
  assert.equal(JSON.parse(runHook(outsideWrite, envStrictGateOff).stdout).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(JSON.parse(runHook(emptyTargetWrite, envStrictGateOff).stdout).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(spawnSync(process.execPath, [freeze, 'clear', '--root', dir], { encoding: 'utf8' }).status, 0);

  // KELIN_WORKFLOW_GATE=off does NOT weaken read-only audit/investigate modes
  await writeFile(path.join(dir, '.kelin', 'state.json'), JSON.stringify({ mode: 'audit', phase: 'audit', history: [] }));
  assert.equal(JSON.parse(runHook(targetWrite, envOff).stdout).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(JSON.parse(runHook(emptyTargetWrite, envOff).stdout).hookSpecificOutput.permissionDecision, 'deny');
});
