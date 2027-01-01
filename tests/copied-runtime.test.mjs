import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cli, root, file } from './factory-cli.mjs';
import { contest } from './contest-data.mjs';
import { landing } from './landing-data.mjs';
import { spec } from './export-spec.mjs';
import { digest } from '../skills/kelin-mode/scripts/work-order.mjs';
import { computeWorktreeFingerprint } from '../skills/kelin-review/scripts/fingerprint.mjs';

function subset(name,script) {
  const dir = mkdtempSync(join(root,'subset-'));
  execFileSync('bash',['install.sh','--host','hermes','--scope','project','--path',dir,'--subset',name],{env:{...process.env,HOME:dir,HERMES_HOME:dir}});
  return realpathSync(join(dir,'.hermes','skills',name,'scripts',script+'.mjs'));
}
test('copied delegate runs board, competition and ordinary dry run', () => {
  const script = subset('kelin-delegate','delegate');
  const args = ['run','--host','hermes'];
  const env = {HOME:root,HERMES_HOME:root};
  const order = JSON.parse(readFileSync('docs/examples/study.json'));
  const records = [{order,workspace:root,state:'ready',writer:'builder',candidate:'a'.repeat(40),paths:[order.output],actions:['edit'],
    usage:{attempts:0,wallSec:0,diffAddDel:0,reviewCap:0}}];
  const board = {version:1,revision:'sample',capturedAt:new Date().toISOString(),agents:0,records};
  assert.equal(cli(script,[...args,'--workspace',root,'--board',file(board)],true,env).action,'admit');
  const data = contest();
  assert.equal(cli(script,[...args,'--compete',file(data)],true,{...env,KELIN_RULES:digest(data.rules)}).ok,true);
  assert.equal(cli(script,[...args,'--workspace',root,'--role','diagnose','--runner','codex','--prompt','inspect','--dry-run'],true,env).status,'DRY_RUN');
});
test('copied watch polls locally and evaluates landing', async () => {
  const script = subset('kelin-watch','watch');
  const { pollChecks } = await import(pathToFileURL(script));
  const result = await pollChecks({fetchOnce:()=>({conclusion:'pass'})});
  assert.equal(result.conclusion,'pass');
  assert.equal(cli(script,['--landing',file(landing())]).action,'batch');
});
for (const generated of [false,true]) test(generated?'generated local runner':'copied verify', () => {
  const dir = mkdtempSync(join(root,'repo-'));
  execFileSync('git',['init','-q'],{cwd:dir});
  if (generated) cli('skills/kelin-ci/scripts/install-ci.mjs',[dir]);
  const script = generated ? join(dir,'.kelin/ci/run-acceptance.mjs') : subset('kelin-verify','run-acceptance');
  copyFileSync('tests/fixtures/paginated-export/export.mjs',join(dir,'export.mjs'));
  const run = (check,env,ok=true) => cli(script,[file({checks:[check]}),'--root',dir,'--json'],ok,env);
  assert.equal(run({id:'plain',cmd:'node -v'},{}).verdict,'VERIFIED');
  const {check,env} = spec();
  check.cmd = 'node export.mjs';
  env.KELIN_CANDIDATE = computeWorktreeFingerprint(dir).fingerprint;
  env.KELIN_ASSERTION = digest(check);
  assert.equal(run(check,env).verdict,'VERIFIED');
  run(check,{...env,KELIN_ASSERTION:''},false);
});
