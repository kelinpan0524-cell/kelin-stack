import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sha256 } from './io.mjs';
import { run } from './zcode.mjs';

export const detail = (value, limit = 400) => String(value ?? '').replace(/\s+/g, ' ').slice(0, limit);
export const assertion = (id, ok, value) => ({ id, ok: Boolean(ok), detail: detail(value) });

export async function checkTools(ctx) {
  const assertions = [];
  const rows = [];
  const logScript = path.join(ctx.pluginRoot, 'skills/show-me-your-work/scripts/log.sh');
  if (existsSync(logScript)) {
    const file = path.join(ctx.tempDir, 'log.tsv');
    const first = await run('bash', [logScript, file, 'phase-1', 'decision-1', 'why-1', 'evidence-1', 'pass'], { timeoutMs: 30_000 });
    const body = existsSync(file) ? await readFile(file, 'utf8') : '';
    assertions.push(assertion('log-sh:exit', first.code === 0, `exit ${first.code} ${first.stderr}`));
    assertions.push(assertion('log-sh:header', body.startsWith('ts\tphase\tdecision\twhy\tevidence\tresult'), body.split('\n')[0] || '(empty)'));
    assertions.push(assertion('log-sh:row', body.includes('\tphase-1\tdecision-1\twhy-1\tevidence-1\tpass'), body.split('\n')[1] || '(no row)'));
    const inject = await run('bash', [logScript, file, '=cmd()', 'x', 'y', 'z', 'w'], { timeoutMs: 30_000 });
    const injected = existsSync(file) ? await readFile(file, 'utf8') : '';
    assertions.push(assertion('log-sh:formula-escape', inject.code === 0 && injected.includes("\t'=cmd()"), inject.code === 0 ? 'escaped or not' : `exit ${inject.code}`));
    rows.push({ tool: 'show-me-your-work/scripts/log.sh', exit: first.code });
  }
  const planScript = path.join(ctx.pluginRoot, 'skills/poteto-mode/scripts/check-plan.mjs');
  if (existsSync(planScript)) {
    const usage = await run(process.execPath, [planScript], { timeoutMs: 30_000 });
    assertions.push(assertion('check-plan:usage', usage.code === 2 && /Usage/.test(usage.stderr), `exit ${usage.code}`));
    const bad = path.join(ctx.tempDir, 'bad-plan.md');
    await writeFile(bad, '# Plan\n\nThis line has an em dash — which must fail.\n');
    const rejected = await run(process.execPath, [planScript, bad], { timeoutMs: 30_000 });
    assertions.push(assertion('check-plan:rejects-long-dash', rejected.code !== 0 && /long dash/.test(`${rejected.stdout}${rejected.stderr}`), `exit ${rejected.code} ${detail(`${rejected.stdout}${rejected.stderr}`, 120)}`));
    rows.push({ tool: 'poteto-mode/scripts/check-plan.mjs', usageExit: usage.code, rejectExit: rejected.code });
  }
  const selfVerifier = path.join(ctx.pluginRoot, 'dev/verify-stack/scripts/verify-stack.mjs');
  if (existsSync(selfVerifier)) {
    const listed = await run(process.execPath, [selfVerifier, 'features', '--plugin', ctx.pluginRoot], { timeoutMs: 60_000 });
    assertions.push(assertion('kelin-verify-stack:features', listed.code === 0 && listed.stdout.includes('zcode:catalog'), `exit ${listed.code}`));
    rows.push({ tool: 'dev/verify-stack/scripts/verify-stack.mjs', exit: listed.code });
  }
  const kelinPlan = path.join(ctx.pluginRoot, 'skills/kelin-plan/scripts/check-plan.mjs');
  if (existsSync(kelinPlan)) {
    const usage = await run(process.execPath, [kelinPlan], { timeoutMs: 30_000 });
    assertions.push(assertion('kelin-plan:usage', usage.code === 2 && /Usage/.test(usage.stderr), `exit ${usage.code}`));
    const good = path.join(ctx.tempDir, 'good-plan.md');
    await writeFile(good, '# 目标\n做一件事\n\n# 验收标准\n- [ ] `npm test` 退出 0\n\n# 方案与取舍\n推荐 A\n\n# 任务拆解\n- [ ] 单元 1：实现 / 验证：`npm test`\n\n# 风险与回滚\n回滚：revert\n\n# 本期不做\n- 不改无关模块\n');
    const accepted = await run(process.execPath, [kelinPlan, good], { timeoutMs: 30_000 });
    assertions.push(assertion('kelin-plan:accepts-complete', accepted.code === 0, `exit ${accepted.code}`));
    const bad = path.join(ctx.tempDir, 'bad-plan.md');
    await writeFile(bad, '# 目标\n做一件事\n');
    const rejected = await run(process.execPath, [kelinPlan, bad], { timeoutMs: 30_000 });
    assertions.push(assertion('kelin-plan:rejects-incomplete', rejected.code === 1 && /验收标准/.test(rejected.stdout), `exit ${rejected.code}`));
    const light = path.join(ctx.tempDir, 'light-plan.md');
    await writeFile(light, '# 目标\n改一句文案\n\n# 验收标准\n- [ ] 页面显示新文案\n\n# 下一步\n- 改 `src/copy.ts`\n');
    const lightAccepted = await run(process.execPath, [kelinPlan, light, '--level', 'light'], { timeoutMs: 30_000 });
    assertions.push(assertion('kelin-plan:light', lightAccepted.code === 0, `exit ${lightAccepted.code}`));
    rows.push({ tool: 'kelin-plan/scripts/check-plan.mjs', usageExit: usage.code, acceptExit: accepted.code, rejectExit: rejected.code, lightExit: lightAccepted.code });
  }
  const kelinVerify = path.join(ctx.pluginRoot, 'skills/kelin-verify/scripts/run-acceptance.mjs');
  if (existsSync(kelinVerify)) {
    const spec = path.join(ctx.tempDir, 'verify.json');
    await writeFile(spec, JSON.stringify({ checks: [{ id: 'pass', cmd: 'node -e "process.exit(0)"' }, { id: 'fail', cmd: 'node -e "process.exit(1)"' }] }));
    const result = await run(process.execPath, [kelinVerify, spec], { timeoutMs: 60_000 });
    assertions.push(assertion('kelin-verify:runs-checks', result.code === 1 && /"failed": 1/.test(result.stdout), `exit ${result.code}`));
    assertions.push(assertion('kelin-verify:reports-both', result.stdout.includes('PASS pass') && result.stdout.includes('FAIL fail'), 'rows'));
    rows.push({ tool: 'kelin-verify/scripts/run-acceptance.mjs', exit: result.code });
  }
  const kelinShip = path.join(ctx.pluginRoot, 'skills/kelin-ship/scripts/preflight.mjs');
  if (existsSync(kelinShip)) {
    const repo = path.join(ctx.tempDir, 'ship-repo');
    await mkdir(repo, { recursive: true });
    const sh = (args) => run('git', ['-C', repo, ...args], { timeoutMs: 30_000 });
    await sh(['init', '-q']);
    await sh(['config', 'user.email', 'verify@example.invalid']);
    await sh(['config', 'user.name', 'verify']);
    await writeFile(path.join(repo, 'README.md'), 'baseline\n');
    await sh(['add', 'README.md']);
    await sh(['commit', '-qm', 'baseline']);
    await sh(['checkout', '-qb', 'feat/x']);
    const dirty = await run(process.execPath, [kelinShip], { cwd: repo, timeoutMs: 30_000 });
    assertions.push(assertion('kelin-ship:clean-pass', dirty.code === 0, `exit ${dirty.code}`));
    await writeFile(path.join(repo, 'data.xlsx'), 'not really a workbook\n');
    await writeFile(path.join(repo, 'config.txt'), `api_key = "${'test-only'.padEnd(16, 'x')}"\n`);
    await sh(['add', '-A']);
    const blocked = await run(process.execPath, [kelinShip], { cwd: repo, timeoutMs: 30_000 });
    assertions.push(assertion('kelin-ship:blocks-real-data', blocked.code === 1 && blocked.stdout.includes('real-data'), `exit ${blocked.code}`));
    assertions.push(assertion('kelin-ship:blocks-secret', blocked.stdout.includes('secret-pattern'), blocked.code === 1 ? 'checked' : `exit ${blocked.code}`));
    rows.push({ tool: 'kelin-ship/scripts/preflight.mjs', cleanExit: dirty.code, dirtyExit: blocked.code });
  }
  const kelinMap = path.join(ctx.pluginRoot, 'skills/kelin-map/scripts/map-check.mjs');
  if (existsSync(kelinMap)) {
    const repo = path.join(ctx.tempDir, 'map-repo');
    await mkdir(path.join(repo, 'src'), { recursive: true });
    await mkdir(path.join(repo, 'docs'), { recursive: true });
    await mkdir(path.join(repo, 'misc'), { recursive: true });
    await writeFile(path.join(repo, 'src/a.ts'), 'export const a = 1;\n');
    await writeFile(path.join(repo, 'docs/x.md'), 'doc\n');
    const spec = path.join(repo, 'feature-map.json');
    await writeFile(spec, JSON.stringify({ roots: ['src', 'docs'], owners: [{ pattern: 'src/**', feature: 'unit', verify: 'node --test' }], nonRuntime: ['docs/**'] }));
    const covered = await run(process.execPath, [kelinMap, spec], { timeoutMs: 30_000 });
    await writeFile(path.join(repo, 'misc/unknown.txt'), 'x\n');
    await writeFile(spec, JSON.stringify({ roots: ['src', 'docs', 'misc'], owners: [{ pattern: 'src/**', feature: 'unit', verify: 'node --test' }], nonRuntime: ['docs/**'] }));
    const blocked = await run(process.execPath, [kelinMap, spec], { timeoutMs: 30_000 });
    assertions.push(assertion('kelin-map:covered', covered.code === 0, `exit ${covered.code}`));
    assertions.push(assertion('kelin-map:blocks-unmapped', blocked.code === 1 && blocked.stdout.includes('misc/unknown.txt'), `exit ${blocked.code}`));
    rows.push({ tool: 'kelin-map/scripts/map-check.mjs', coveredExit: covered.code, blockedExit: blocked.code });
  }
  const kelinRelease = path.join(ctx.pluginRoot, 'skills/kelin-release/scripts/release.mjs');
  if (existsSync(kelinRelease)) {
    const repo = path.join(ctx.tempDir, 'release-repo');
    await mkdir(path.join(repo, '.zcode-plugin'), { recursive: true });
    const manifest = path.join(repo, '.zcode-plugin/plugin.json');
    await writeFile(manifest, `${JSON.stringify({ name: 'demo', version: '1.2.3' }, null, 2)}\n`);
    const sh = (args) => run('git', ['-C', repo, ...args], { timeoutMs: 30_000 });
    await sh(['init', '-q']);
    await sh(['config', 'user.email', 'verify@example.invalid']);
    await sh(['config', 'user.name', 'verify']);
    await sh(['add', '-A']);
    await sh(['commit', '-qm', 'baseline']);
    const plan = await run(process.execPath, [kelinRelease, '--root', repo, '--bump', 'minor'], { timeoutMs: 30_000 });
    const unchanged = JSON.parse(await readFile(manifest, 'utf8')).version === '1.2.3';
    assertions.push(assertion('kelin-release:dry-run', plan.code === 0 && plan.stdout.includes('1.3.0') && plan.stdout.includes('dry-run'), `exit ${plan.code}`));
    assertions.push(assertion('kelin-release:no-write', unchanged, unchanged ? 'unchanged' : 'manifest was modified'));
    const noConfirm = await run(process.execPath, [kelinRelease, '--root', repo, '--publish'], { timeoutMs: 30_000 });
    assertions.push(assertion('kelin-release:needs-confirm', noConfirm.code === 2, `exit ${noConfirm.code}`));
    rows.push({ tool: 'kelin-release/scripts/release.mjs', dryRunExit: plan.code, publishExit: noConfirm.code });
  }
  const kelinWatch = path.join(ctx.pluginRoot, 'skills/kelin-watch/scripts/watch.mjs');
  if (existsSync(kelinWatch)) {
    const bin = path.join(ctx.tempDir, 'fake-bin');
    await mkdir(bin, { recursive: true });
    const fake = path.join(bin, 'gh');
    await writeFile(fake, '#!/bin/sh\nif [ "$1" = "pr" ] && [ "$2" = "checks" ]; then\ncat <<\'JSON\'\n[{"name":"test","state":"FAILURE","bucket":"fail","link":"http://example.invalid/1"},{"name":"deploy","state":"IN_PROGRESS","bucket":"pending","link":""}]\nJSON\nexit 0\nfi\nexit 1\n');
    await chmod(fake, 0o755);
    const result = await run(process.execPath, [kelinWatch, '--pr', '7'], { timeoutMs: 30_000, env: { PATH: `${bin}:${process.env.PATH}` } });
    assertions.push(assertion('kelin-watch:reports-failure', result.code === 1 && result.stdout.includes('"conclusion": "fail"'), `exit ${result.code}`));
    assertions.push(assertion('kelin-watch:classifies', result.stdout.includes('"class": "code"') && result.stdout.includes('"pending": 1'), 'rows'));
    rows.push({ tool: 'kelin-watch/scripts/watch.mjs', exit: result.code });
  }
  const kelinReflectDir = path.join(ctx.pluginRoot, 'skills/kelin-reflect');
  const kelinLog = path.join(kelinReflectDir, 'scripts/log.mjs');
  if (existsSync(kelinReflectDir) || existsSync(kelinLog)) {
    if (!existsSync(kelinLog)) {
      assertions.push(assertion('kelin-log:header-once', false, 'missing skills/kelin-reflect/scripts/log.mjs'));
      assertions.push(assertion('kelin-log:escapes-formula', false, 'missing skills/kelin-reflect/scripts/log.mjs'));
      rows.push({ tool: 'kelin-reflect/scripts/log.mjs', missing: true });
    } else {
      const logFile = path.join(ctx.tempDir, 'decisions.tsv');
      await run(process.execPath, [kelinLog, logFile, '设计', '选 A', 'B 更贵', 'bench', '有效'], { timeoutMs: 30_000 });
      await run(process.execPath, [kelinLog, logFile, '设计', '=cmd()', '为什么', '证据', '结果'], { timeoutMs: 30_000 });
      const body = await readFile(logFile, 'utf8');
      assertions.push(assertion('kelin-log:header-once', body.split('ts\tphase').length === 2, `${body.split('\n').length - 1} rows`));
      assertions.push(assertion('kelin-log:escapes-formula', body.includes("\t'=cmd()"), 'escaped'));
      rows.push({ tool: 'kelin-reflect/scripts/log.mjs', rows: body.trim().split('\n').length - 1 });
    }
  }
  const kelinMine = path.join(kelinReflectDir, 'scripts/mine-history.mjs');
  if (existsSync(kelinMine)) {
    const mDir = path.join(ctx.tempDir, 'mine-history');
    const mLogs = path.join(mDir, 'logs');
    const mOut = path.join(mDir, 'out');
    const mWs = path.join(mDir, 'ws-a');
    await mkdir(mLogs, { recursive: true });
    await mkdir(mWs, { recursive: true });
    const fKey = ['sk', '-', 'smoke1234567890abcdef12345'].join('');
    await writeFile(path.join(mLogs, 'a.jsonl'), `${JSON.stringify({ type: 'USER_INPUT', cwd: mWs, content: `请记住这个脱敏示例 ${fKey} 避免重复错误` })}\n`);
    await writeFile(path.join(mLogs, 'b.jsonl'), `${JSON.stringify({ type: 'USER_INPUT', cwd: path.join(mDir, 'ws-b'), content: 'other project should stay skipped' })}\n`);
    const mined = await run(process.execPath, [kelinMine, '--dir', mLogs, '--workspace', mWs, '--out', mOut, '--min-size', '10'], { timeoutMs: 30_000 });
    const mText = existsSync(path.join(mOut, '000_a.txt')) ? await readFile(path.join(mOut, '000_a.txt'), 'utf8') : '';
    assertions.push(assertion('kelin-mine-history:filters-and-redacts', mined.code === 0 && mined.stdout.includes('"exported": 1') && !mText.includes(fKey) && mText.includes('[REDACTED_SECRET]'), `exit ${mined.code}`));
    rows.push({ tool: 'kelin-reflect/scripts/mine-history.mjs', exit: mined.code });
  }
  const kelinMode = path.join(ctx.pluginRoot, 'skills/kelin-mode/scripts/mode.mjs');
  if (existsSync(kelinMode)) {
    const repo = path.join(ctx.tempDir, 'mode-repo');
    await mkdir(repo, { recursive: true });
    const init = await run(process.execPath, [kelinMode, 'init', '--mode', 'feature', '--root', repo], { timeoutMs: 30_000 });
    const enterDesign = await run(process.execPath, [kelinMode, 'advance', '--to', 'design', '--root', repo], { timeoutMs: 30_000 });
    const blockedDesign = await run(process.execPath, [kelinMode, 'advance', '--root', repo], { timeoutMs: 30_000 });
    const status = await run(process.execPath, [kelinMode, 'status', '--root', repo], { timeoutMs: 30_000 });
    const legacyRepo = path.join(ctx.tempDir, 'mode-legacy-repo');
    await mkdir(path.join(legacyRepo, 'src'), { recursive: true });
    await writeFile(path.join(legacyRepo, 'src/a.ts'), 'export const a = 1;\n');
    await run(process.execPath, [kelinMode, 'init', '--mode', 'legacy', '--root', legacyRepo], { timeoutMs: 30_000 });
    const enterLegacyMap = await run(process.execPath, [kelinMode, 'advance', '--root', legacyRepo], { timeoutMs: 30_000 });
    const blocked = await run(process.execPath, [kelinMode, 'advance', '--root', legacyRepo], { timeoutMs: 30_000 });
    await writeFile(path.join(legacyRepo, '.kelin', 'feature-map.json'), JSON.stringify({ roots: ['src'], owners: [{ pattern: 'src/**', feature: 'unit', verify: 'node --test' }], nonRuntime: [] }));
    const unblocked = await run(process.execPath, [kelinMode, 'advance', '--root', legacyRepo], { timeoutMs: 30_000 });
    assertions.push(assertion('kelin-mode:init', init.code === 0 && init.stdout.includes('"phase": "intake"'), `exit ${init.code}`));
    assertions.push(assertion('kelin-mode:advance-to-design', enterDesign.code === 0 && enterDesign.stdout.includes('"phase": "design"'), `exit ${enterDesign.code}`));
    assertions.push(assertion('kelin-mode:blocks-missing-design', blockedDesign.code === 1 && blockedDesign.stdout.includes('plan.md') && blockedDesign.stdout.includes('plan-gate.json'), `exit ${blockedDesign.code}`));
    assertions.push(assertion('kelin-mode:blocks-missing', enterLegacyMap.code === 0 && blocked.code === 1 && blocked.stdout.includes('feature-map.json'), `exit ${blocked.code}`));
    assertions.push(assertion('kelin-mode:unblocks', unblocked.code === 0 && unblocked.stdout.includes('"phase": "design"'), `exit ${unblocked.code}`));
    assertions.push(assertion('kelin-mode:status', status.code === 0 && status.stdout.includes('"phase": "design"'), `exit ${status.code}`));
    rows.push({ tool: 'kelin-mode/scripts/mode.mjs', initExit: init.code, blockedDesignExit: blockedDesign.code, blockedExit: blocked.code, unblockedExit: unblocked.code });
  }
  const kelinBudget = path.join(ctx.pluginRoot, 'skills/kelin-mode/scripts/budget.mjs');
  if (existsSync(kelinBudget)) {
    const result = await run(process.execPath, [kelinBudget], { timeoutMs: 30_000 });
    let payload = null;
    try {
      payload = JSON.parse(result.stdout);
    } catch {
      payload = null;
    }
    assertions.push(assertion('kelin-budget:runs', result.code === 0 && Boolean(payload), `exit ${result.code}`));
    assertions.push(assertion('kelin-budget:range', payload && payload.maxAgents >= 0 && payload.maxAgents <= 2 && Number.isInteger(payload.maxSearchAgents) && payload.maxSearchAgents >= 0 && payload.maxSearchAgents <= 8 && typeof payload.allowHeavy === 'boolean', payload ? `maxAgents=${payload.maxAgents}, maxSearchAgents=${payload.maxSearchAgents}` : 'no json'));
    rows.push({ tool: 'kelin-mode/scripts/budget.mjs', maxAgents: payload?.maxAgents ?? null, maxSearchAgents: payload?.maxSearchAgents ?? null });
  }
  const kelinAgents = path.join(ctx.pluginRoot, 'skills/kelin-agents/scripts/agents-check.mjs');
  if (existsSync(kelinAgents)) {
    const dir = path.join(ctx.tempDir, 'agents-repo');
    await mkdir(path.join(dir, 'docs'), { recursive: true });
    await writeFile(path.join(dir, 'docs/deploy.md'), 'deploy\n');
    const good = path.join(dir, 'AGENTS.md');
    await writeFile(good, '# AGENTS.md\n\n## 怎么跑\n- 测试：`npm test`\n\n## 硬约束\n- 用 uv，不用 pip\n\n## 更多\n- [deploy](docs/deploy.md)\n');
    const accepted = await run(process.execPath, [kelinAgents, good], { timeoutMs: 30_000 });
    const bad = path.join(dir, 'AGENTS.bad.md');
    const filler = Array.from({ length: 205 }, (_, index) => `- rule ${index} keeps the file long enough to fail the budget`);
    const fakeCredential = `api_key = "${['runtime', 'secret', '1234'].join('-')}"`;
    await writeFile(bad, ['# AGENTS.md', '## 怎么跑', '- 测试：`npm test`', ...filler, '- rule 1 keeps the file long enough to fail the budget', '- [missing](docs/nope.md)', fakeCredential].join('\n'));
    const rejected = await run(process.execPath, [kelinAgents, bad], { timeoutMs: 30_000 });
    assertions.push(assertion('kelin-agents:accepts', accepted.code === 0, `exit ${accepted.code}`));
    assertions.push(assertion('kelin-agents:blocks-long', rejected.code === 1 && rejected.stdout.includes('too-long'), `exit ${rejected.code}`));
    assertions.push(assertion('kelin-agents:blocks-broken-link', rejected.stdout.includes('broken-link'), 'links'));
    assertions.push(assertion('kelin-agents:blocks-secret', rejected.stdout.includes('secret'), 'secrets'));
    rows.push({ tool: 'kelin-agents/scripts/agents-check.mjs', acceptExit: accepted.code, rejectExit: rejected.code });
  }
  const kelinEnsureWorkflow = path.join(ctx.pluginRoot, 'skills/kelin-agents/scripts/ensure-workflow.mjs');
  if (existsSync(kelinEnsureWorkflow)) {
    const dir = path.join(ctx.tempDir, 'ensure-workflow');
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, 'AGENTS.md');
    await writeFile(file, '# AGENTS.md\n\n## 怎么跑\n- 测试：`npm test`\n');
    const first = await run(process.execPath, [kelinEnsureWorkflow, file], { timeoutMs: 30_000 });
    const second = await run(process.execPath, [kelinEnsureWorkflow, file], { timeoutMs: 30_000 });
    const body = await readFile(file, 'utf8');
    assertions.push(assertion('kelin-agents:ensure-workflow', first.code === 0 && body.includes('kelin:workflow:start'), `exit ${first.code}`));
    assertions.push(assertion('kelin-agents:ensure-idempotent', second.code === 0 && body.split('kelin:workflow:start').length === 2, `exit ${second.code}`));
    rows.push({ tool: 'kelin-agents/scripts/ensure-workflow.mjs', firstExit: first.code, secondExit: second.code });
  }
  const kelinGuard = path.join(ctx.pluginRoot, 'skills/kelin-guard/scripts/guard-check.mjs');
  if (existsSync(kelinGuard)) {
    const dir = path.join(ctx.tempDir, 'guard-repo');
    await mkdir(path.join(dir, 'test'), { recursive: true });
    await mkdir(path.join(dir, '.github', 'workflows'), { recursive: true });
    await writeFile(path.join(dir, 'test/quote.test.js'), 'export {};\n');
    await writeFile(path.join(dir, '.github', 'workflows', 'ci.yml'), 'jobs:\n  test:\n    steps:\n      - run: node --test test/quote.test.js\n');
    const file = path.join(dir, 'guards.json');
    const entry = {
      id: 'q0',
      bug: 'qty 0 divides by zero',
      rootCause: 'no qty>0 check',
      guard: { type: 'test', location: 'test/quote.test.js', command: 'node --test test/quote.test.js' },
      enforcedIn: ['.github/workflows/ci.yml'],
      proof: { command: 'revert then node --test test/quote.test.js', expected: 'fail-on-old' },
    };
    await writeFile(file, JSON.stringify({ guards: [entry] }));
    const accepted = await run(process.execPath, [kelinGuard, file], { timeoutMs: 30_000 });
    await writeFile(file, JSON.stringify({ guards: [{ ...entry, proof: undefined }] }));
    const rejected = await run(process.execPath, [kelinGuard, file], { timeoutMs: 30_000 });
    assertions.push(assertion('kelin-guard:accepts', accepted.code === 0, `exit ${accepted.code}`));
    assertions.push(assertion('kelin-guard:requires-proof', rejected.code === 1 && rejected.stdout.includes('proof.expected'), `exit ${rejected.code}`));
    rows.push({ tool: 'kelin-guard/scripts/guard-check.mjs', acceptExit: accepted.code, rejectExit: rejected.code });
  }
  const kelinCi = path.join(ctx.pluginRoot, 'skills/kelin-ci/scripts/install-ci.mjs');
  if (existsSync(kelinCi)) {
    const repo = path.join(ctx.tempDir, 'ci-repo');
    await mkdir(repo, { recursive: true });
    const first = await run(process.execPath, [kelinCi, repo, '--test', 'node --test'], { timeoutMs: 30_000 });
    const workflow = path.join(repo, '.github', 'workflows', 'kelin-gate.yml');
    const body = existsSync(workflow) ? await readFile(workflow, 'utf8') : '';
    const second = await run(process.execPath, [kelinCi, repo, '--test', 'node --test'], { timeoutMs: 30_000 });
    const forced = await run(process.execPath, [kelinCi, repo, '--test', 'node --test', '--force'], { timeoutMs: 30_000 });
    assertions.push(assertion('kelin-ci:installs', first.code === 0 && body.includes('node --test') && body.includes('agents-check') && body.includes('guard-check'), `exit ${first.code}`));
    assertions.push(assertion('kelin-ci:pr-template', existsSync(path.join(repo, '.github', 'pull_request_template.md')), 'template'));
    assertions.push(assertion('kelin-ci:no-overwrite', second.code === 0 && second.stdout.includes('skipped'), `exit ${second.code}`));
    assertions.push(assertion('kelin-ci:force-overwrites', forced.code === 0 && forced.stdout.includes('kelin-gate.yml'), `exit ${forced.code}`));
    rows.push({ tool: 'kelin-ci/scripts/install-ci.mjs', installExit: first.code, skipExit: second.code });
  }
  const kelinPrecommit = path.join(ctx.pluginRoot, 'skills/kelin-ci/scripts/install-precommit.mjs');
  if (existsSync(kelinPrecommit)) {
    const hooks = path.join(ctx.tempDir, 'precommit-hooks');
    const install = await run(process.execPath, [kelinPrecommit, '--hooks-dir', hooks], { timeoutMs: 30_000 });
    const check = await run(process.execPath, [kelinPrecommit, '--hooks-dir', hooks, '--check'], { timeoutMs: 30_000 });
    assertions.push(assertion('kelin-ci:precommit-install', install.code === 0 && existsSync(path.join(hooks, 'pre-commit')) && existsSync(path.join(hooks, 'kelin-precommit.mjs')), `exit ${install.code}`));
    assertions.push(assertion('kelin-ci:precommit-check', check.code === 0 && check.stdout.includes('installed'), `exit ${check.code}`));
    rows.push({ tool: 'kelin-ci/scripts/install-precommit.mjs', installExit: install.code, checkExit: check.code });
  }
  const kelinNeat = path.join(ctx.pluginRoot, 'skills/kelin-neat/scripts/neat-check.mjs');
  if (existsSync(kelinNeat)) {
    const dir = path.join(ctx.tempDir, 'neat-repo');
    await mkdir(path.join(dir, 'docs'), { recursive: true });
    await writeFile(path.join(dir, 'docs/a.md'), 'web: 3000\n');
    await writeFile(path.join(dir, 'README.md'), 'web: 3000\n\n[doc](docs/a.md)\n');
    const clean = await run(process.execPath, [kelinNeat, '--root', dir], { timeoutMs: 30_000 });
    await writeFile(path.join(dir, 'docs/b.md'), 'web: 4000\n\n[missing](docs/nope.md)\n\nthis sentence is long enough to count as a duplicate across two docs\n');
    await writeFile(path.join(dir, 'README.md'), 'web: 3000\n\n[doc](docs/a.md)\n\nthis sentence is long enough to count as a duplicate across two docs\n');
    await writeFile(path.join(dir, 'PLAN.md'), '# plan\n');
    const dirty = await run(process.execPath, [kelinNeat, '--root', dir], { timeoutMs: 30_000 });
    assertions.push(assertion('kelin-neat:clean', clean.code === 0, `exit ${clean.code}`));
    assertions.push(assertion('kelin-neat:port-conflict', dirty.code === 1 && dirty.stdout.includes('port-conflict'), `exit ${dirty.code}`));
    assertions.push(assertion('kelin-neat:broken-link', dirty.stdout.includes('broken-link'), 'links'));
    assertions.push(assertion('kelin-neat:residue-warn', dirty.stdout.includes('plan-residue') && dirty.stdout.includes('duplicate'), 'warnings'));
    rows.push({ tool: 'kelin-neat/scripts/neat-check.mjs', cleanExit: clean.code, dirtyExit: dirty.code });
  }
  const kelinSkillAudit = path.join(ctx.pluginRoot, 'skills/kelin-neat/scripts/skill-audit.mjs');
  if (existsSync(kelinSkillAudit)) {
    const sDir = path.join(ctx.tempDir, 'skill-audit');
    const sOk = path.join(sDir, 'ok-skills');
    const sSnap = path.join(sDir, 'snap.md');
    const fTok = ['ghp', '_', 'SmokeToken123456789012345'].join('');
    await mkdir(path.join(sOk, 'demo'), { recursive: true });
    await writeFile(path.join(sOk, 'demo/SKILL.md'), '---\nname: demo\ndescription: Short valid skill.\n---\n\n# Demo\n');
    const sClean = await run(process.execPath, [kelinSkillAudit, '--skills', sOk, '--snapshot', sSnap], { timeoutMs: 30_000 });
    const sBad = path.join(sDir, 'bad-skills');
    const sBadSnap = path.join(sDir, 'bad-snap.md');
    await mkdir(path.join(sBad, 'oops'), { recursive: true });
    await writeFile(path.join(sBad, 'oops/SKILL.md'), `---\nname: wrong\ndescription: x\n---\n\n${fTok}\n`);
    const sDirty = await run(process.execPath, [kelinSkillAudit, '--skills', sBad, '--snapshot', sBadSnap], { timeoutMs: 30_000 });
    const snapBody = existsSync(sBadSnap) ? await readFile(sBadSnap, 'utf8') : '';
    assertions.push(assertion('kelin-skill-audit:clean-and-snapshot', sClean.code === 0 && sClean.stdout.includes('"earlyExitRecommended": true') && existsSync(sSnap), `exit ${sClean.code}`));
    assertions.push(assertion('kelin-skill-audit:dirty-and-redacts', sDirty.code === 1 && sDirty.stdout.includes('secret-hit') && snapBody.includes('=== ') && !snapBody.includes(fTok), `exit ${sDirty.code}`));
    rows.push({ tool: 'kelin-neat/scripts/skill-audit.mjs', cleanExit: sClean.code, dirtyExit: sDirty.code });
  }
  const kelinProduct = path.join(ctx.pluginRoot, 'skills/kelin-product/scripts/prd-check.mjs');
  if (existsSync(kelinProduct)) {
    const good = path.join(ctx.tempDir, 'prd-good.md');
    await writeFile(good, [
      '# PRD', '## 目标用户与环境', '- 岗位：报价员；设备：老笔记本；网络：内网',
      '## 核心流程', '1. 上传 → 预览 → 确认', '## 权限与审批', '- 角色：报价员、主管；审批：主管复核；申请人不能自批',
      '## 数据入口（上传/导入）', '- 先解析预览，人工确认后入库', '## 数据出口（导出）', '- xlsx，列顺序与页面一致',
      '## 异常与防错', '- 行号 + 列名 + 原因', '## 性能预算', '- 首屏 < 3 秒；常驻内存 < 200MB；列表分页',
      '## 验收标准', '- [ ] `npm test` 退出 0', '## 技术栈与理由', '- 选轻量方案，匹配老设备', '## 不做的事', '- 不做移动端',
    ].join('\n'));
    const accepted = await run(process.execPath, [kelinProduct, good], { timeoutMs: 30_000 });
    const bad = path.join(ctx.tempDir, 'prd-bad.md');
    await writeFile(bad, '# PRD\n## 目标用户与环境\n- 所有人\n');
    const rejected = await run(process.execPath, [kelinProduct, bad], { timeoutMs: 30_000 });
    assertions.push(assertion('kelin-product:accepts', accepted.code === 0, `exit ${accepted.code}`));
    assertions.push(assertion('kelin-product:rejects', rejected.code === 1 && rejected.stdout.includes('权限与审批'), `exit ${rejected.code}`));
    const batch = path.join(ctx.tempDir, 'prd-batch.md');
    await writeFile(batch, `${await readFile(good, 'utf8')}\n数据量：10 万行\n`);
    const batchMissing = await run(process.execPath, [kelinProduct, batch], { timeoutMs: 30_000 });
    await writeFile(batch, `${await readFile(good, 'utf8')}\n数据量：10 万行\n\n## 批量修改\n- 先预览 diff，确认后提交，可按批次撤销\n`);
    const batchOk = await run(process.execPath, [kelinProduct, batch], { timeoutMs: 30_000 });
    assertions.push(assertion('kelin-product:batch-required', batchMissing.code === 1 && batchMissing.stdout.includes('批量修改'), `exit ${batchMissing.code}`));
    assertions.push(assertion('kelin-product:batch-accepts', batchOk.code === 0, `exit ${batchOk.code}`));
    const clarify = path.join(ctx.tempDir, 'prd-clarify.md');
    await writeFile(clarify, `${await readFile(good, 'utf8')}\n[待确认] a\n[待确认] b\n[待确认] c\n[待确认] d\n`);
    const clarifyResult = await run(process.execPath, [kelinProduct, clarify], { timeoutMs: 30_000 });
    assertions.push(assertion('kelin-product:clarify-cap', clarifyResult.code === 1 && clarifyResult.stdout.includes('待确认'), `exit ${clarifyResult.code}`));
    const vague = path.join(ctx.tempDir, 'prd-vague.md');
    await writeFile(vague, (await readFile(good, 'utf8')).replace('- [ ] `npm test` 退出 0', '- [ ] 界面美观，功能正常'));
    const vagueResult = await run(process.execPath, [kelinProduct, vague], { timeoutMs: 30_000 });
    assertions.push(assertion('kelin-product:measurable', vagueResult.code === 1 && vagueResult.stdout.includes('可验证'), `exit ${vagueResult.code}`));
    rows.push({ tool: 'kelin-product/scripts/prd-check.mjs', acceptExit: accepted.code, rejectExit: rejected.code });
  }
  const kelinUnslop = path.join(ctx.pluginRoot, 'skills/kelin-unslop/scripts/slop-check.mjs');
  if (existsSync(kelinUnslop)) {
    const clean = path.join(ctx.tempDir, 'clean-copy.md');
    await writeFile(clean, '# 标题\n\n这个接口返回 3 个字段。测试命令是 `npm test`。\n');
    const cleanResult = await run(process.execPath, [kelinUnslop, clean, '--strict'], { timeoutMs: 30_000 });
    const sloppy = path.join(ctx.tempDir, 'sloppy-copy.md');
    await writeFile(sloppy, '# 标题\n\n综上所述，这个方案极大地赋能了业务闭环。\n');
    const sloppyResult = await run(process.execPath, [kelinUnslop, sloppy, '--strict'], { timeoutMs: 30_000 });
    assertions.push(assertion('kelin-unslop:clean', cleanResult.code === 0, `exit ${cleanResult.code}`));
    assertions.push(assertion('kelin-unslop:flags', sloppyResult.code === 1 && sloppyResult.stdout.includes('empty-summary') && sloppyResult.stdout.includes('buzzword'), `exit ${sloppyResult.code}`));
    rows.push({ tool: 'kelin-unslop/scripts/slop-check.mjs', cleanExit: cleanResult.code, sloppyExit: sloppyResult.code });
  }
  const kelinMultirepo = path.join(ctx.pluginRoot, 'skills/kelin-multirepo/scripts/repo-check.mjs');
  if (existsSync(kelinMultirepo)) {
    const file = path.join(ctx.tempDir, 'repo-map.json');
    await writeFile(file, JSON.stringify({ repos: [
      { name: 'a', owner: 'team-a', purpose: 'a', dependsOn: [], ownsData: ['orders'] },
      { name: 'b', owner: 'team-b', purpose: 'b', dependsOn: ['a'], ownsData: ['users'] },
    ] }));
    const good = await run(process.execPath, [kelinMultirepo, file], { timeoutMs: 30_000 });
    await writeFile(file, JSON.stringify({ repos: [
      { name: 'a', owner: 'team-a', purpose: 'a', dependsOn: ['b'], ownsData: ['orders'] },
      { name: 'b', owner: 'team-b', purpose: 'b', dependsOn: ['a'], ownsData: ['orders'] },
      { name: 'a', owner: 'team-c', purpose: 'dup', dependsOn: ['missing'] },
    ] }));
    const bad = await run(process.execPath, [kelinMultirepo, file], { timeoutMs: 30_000 });
    assertions.push(assertion('kelin-multirepo:accepts', good.code === 0, `exit ${good.code}`));
    assertions.push(assertion('kelin-multirepo:blocks', bad.code === 1 && bad.stdout.includes('data-owner-conflict') && bad.stdout.includes('cycle') && bad.stdout.includes('duplicate-name'), `exit ${bad.code}`));
    rows.push({ tool: 'kelin-multirepo/scripts/repo-check.mjs', goodExit: good.code, badExit: bad.code });
  }
  const kelinEvals = path.join(ctx.pluginRoot, 'dev/evals/scripts/skill-eval.mjs');
  if (existsSync(kelinEvals)) {
    const selfCheck = await run(process.execPath, [kelinEvals, '--root', ctx.pluginRoot], { timeoutMs: 60_000 });
    const badRoot = path.join(ctx.tempDir, 'eval-repo');
    await mkdir(path.join(badRoot, 'skills', 'bad'), { recursive: true });
    await writeFile(path.join(badRoot, 'skills', 'bad', 'SKILL.md'), '---\nname: other\ndescription: short\n---\n\n[missing](nope.md)\n');
    const badCheck = await run(process.execPath, [kelinEvals, '--root', badRoot], { timeoutMs: 30_000 });
    assertions.push(assertion('kelin-evals:self', selfCheck.code === 0, `exit ${selfCheck.code}`));
    assertions.push(assertion('kelin-evals:blocks-bad', badCheck.code === 1 && badCheck.stdout.includes('name-mismatch') && badCheck.stdout.includes('broken-link'), `exit ${badCheck.code}`));
    rows.push({ tool: 'dev/evals/scripts/skill-eval.mjs', selfExit: selfCheck.code, badExit: badCheck.code });
  }
  const kelinDocs = path.join(ctx.pluginRoot, 'dev/docs/gen-docs.mjs');
  if (existsSync(kelinDocs)) {
    const docsCheck = await run(process.execPath, [kelinDocs, '--root', ctx.pluginRoot, '--check'], { timeoutMs: 60_000 });
    assertions.push(assertion('kelin-docs:no-drift', docsCheck.code === 0, `exit ${docsCheck.code}`));
    rows.push({ tool: 'dev/docs/gen-docs.mjs', exit: docsCheck.code });
  }
  const kelinPlanGate = path.join(ctx.pluginRoot, 'skills/kelin-plan/scripts/plan-gate.mjs');
  if (existsSync(kelinPlanGate)) {
    const planFile = path.join(ctx.tempDir, 'gate-plan.md');
    const planBody = '# 目标\n验证 gate\n\n# 验收标准\n- [ ] `node -v` 退出 0\n';
    await writeFile(planFile, planBody);
    const planHash = sha256(planBody);
    const gateFile = path.join(ctx.tempDir, 'plan-gate.json');
    const base = {
      plan: 'gate-plan.md',
      planHash,
      lenses: [
        { name: 'product', reviewer: 'codex', verdict: 'approved', summary: 'scope ok', findings: [] },
        { name: 'engineering', reviewer: 'codex', verdict: 'approved', summary: 'types ok', findings: [{ severity: 'P2', summary: 'minor' }] },
      ],
      decisions: [{ id: 'D1', question: 'scope?', recommendation: 'keep', status: 'approved' }],
    };
    await writeFile(gateFile, JSON.stringify(base));
    const resolved = await run(process.execPath, [kelinPlanGate, gateFile, '--require-resolved'], { timeoutMs: 30_000 });
    await writeFile(gateFile, JSON.stringify({ ...base, decisions: [{ ...base.decisions[0], status: 'pending' }] }));
    const pending = await run(process.execPath, [kelinPlanGate, gateFile, '--require-resolved'], { timeoutMs: 30_000 });
    assertions.push(assertion('kelin-plan:gate-resolved', resolved.code === 0, `exit ${resolved.code}`));
    assertions.push(assertion('kelin-plan:gate-pending', pending.code === 1 && pending.stdout.includes('unresolved'), `exit ${pending.code}`));
    rows.push({ tool: 'kelin-plan/scripts/plan-gate.mjs', resolvedExit: resolved.code, pendingExit: pending.code });
  }
  const kelinReviewGate = path.join(ctx.pluginRoot, 'skills/kelin-review/scripts/review-gate.mjs');
  if (existsSync(kelinReviewGate)) {
    const gateFile = path.join(ctx.tempDir, 'review-gate.json');
    const base = {
      verdict: 'findings',
      intent: 'verify review gate',
      reviewers: [{ name: 'codex', status: 'ok', model: null }],
      findings: [{ id: 'F1', severity: 'P2', file: 'a.mjs', line: 1, summary: 'minor', trigger: null, impact: null, suggestion: null, status: 'open', resolution: null }],
      checked: ['tests'],
      report: null,
    };
    await writeFile(gateFile, JSON.stringify(base));
    const clean = await run(process.execPath, [kelinReviewGate, gateFile], { timeoutMs: 30_000 });
    await writeFile(gateFile, JSON.stringify({ ...base, findings: [{ ...base.findings[0], severity: 'P1' }] }));
    const blocked = await run(process.execPath, [kelinReviewGate, gateFile], { timeoutMs: 30_000 });
    assertions.push(assertion('kelin-review:gate-clean', clean.code === 0, `exit ${clean.code}`));
    assertions.push(assertion('kelin-review:gate-blocked', blocked.code === 1 && blocked.stdout.includes('blocking-finding'), `exit ${blocked.code}`));
    rows.push({ tool: 'kelin-review/scripts/review-gate.mjs', cleanExit: clean.code, blockedExit: blocked.code });
  }
  const kelinPolicy = path.join(ctx.pluginRoot, 'skills/kelin-mode/scripts/policy-check.mjs');
  const policyFile = path.join(ctx.pluginRoot, 'kelin-policy.json');
  if (existsSync(kelinPolicy) && existsSync(policyFile)) {
    const goodPolicy = await run(process.execPath, [kelinPolicy, policyFile], { timeoutMs: 30_000 });
    const badFile = path.join(ctx.tempDir, 'bad-policy.json');
    await writeFile(badFile, JSON.stringify({ version: 1, autonomy: { allow: ['read'], ask: ['deploy'] }, paths: { writable: ['src/'], forbidden: ['.env'] }, checks: { required: ['tests'] }, release: { bump: 'nope', require: ['ci'] }, budget: { maxAgents: 9, maxLiveEvals: 1 } }));
    const badPolicy = await run(process.execPath, [kelinPolicy, badFile], { timeoutMs: 30_000 });
    assertions.push(assertion('kelin-policy:accepts', goodPolicy.code === 0, `exit ${goodPolicy.code}`));
    assertions.push(assertion('kelin-policy:rejects', badPolicy.code === 1 && badPolicy.stdout.includes('release-bump') && badPolicy.stdout.includes('budget-agents'), `exit ${badPolicy.code}`));
    rows.push({ tool: 'kelin-mode/scripts/policy-check.mjs', goodExit: goodPolicy.code, badExit: badPolicy.code });
  }
  const hasAgyManifest = existsSync(path.join(ctx.pluginRoot, '.antigravity-plugin/plugin.json'));
  const rulesAgents = path.join(ctx.pluginRoot, 'rules/AGENTS.md');
  if (hasAgyManifest || existsSync(rulesAgents)) {
    const body = existsSync(rulesAgents) ? (await readFile(rulesAgents, 'utf8')).trim() : '';
    assertions.push(assertion('agy-rules:non-empty', body.length > 0 && !body.startsWith('---'), body ? `${body.length} chars` : 'missing'));
    rows.push({ tool: 'rules/AGENTS.md', bytes: Buffer.byteLength(body) });
  }
  const installScript = path.join(ctx.pluginRoot, 'install.sh');
  if (existsSync(installScript)) {
    const isolatedEnv = { ...process.env, HOME: ctx.tempDir };
    const dry = await run('bash', [installScript, '--host', 'antigravity', '--scope', 'user', '--dry-run'], { timeoutMs: 30_000, env: isolatedEnv });
    assertions.push(assertion('install-sh:agy-dry-run', dry.code === 0 && dry.stdout.includes('kelin-stack'), `exit ${dry.code}`));
    const wbDry = await run('bash', [installScript, '--host', 'workbuddy', '--scope', 'user', '--dry-run'], { timeoutMs: 30_000, env: isolatedEnv });
    assertions.push(assertion('install-sh:wb-dry-run', wbDry.code === 0 && wbDry.stdout.includes('kelin-stack'), `exit ${wbDry.code}`));
    rows.push({ tool: 'install.sh', dryRunExit: dry.code, wbDryRunExit: wbDry.code });
  }
  if (!rows.length) {
    return { feature: `${ctx.harness}:tools`, kind: 'static', ok: true, applicable: false, assertions: [assertion('tools-shipped', true, 'no known shipped tool found')], details: {} };
  }
  return { feature: `${ctx.harness}:tools`, kind: 'static', ok: assertions.every((entry) => entry.ok), assertions, details: { tools: rows } };
}
