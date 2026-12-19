import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { completeEvidence } from './core.mjs';
import { parseTranscript } from './harness.mjs';
import { hashTree, nowIso, readJson, sha256, writeJson } from './io.mjs';
import { renderGate } from './report.mjs';
import { run } from './zcode.mjs';

const isIgnoredRuntimePath = (filePath) => /^\.kelin\/(?!ci\/)/.test(filePath);

export class Refused extends Error {}

export function hasNonRuntimeChanges(porcelainZStdout) {
  const tokens = String(porcelainZStdout || '').split('\0');
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry) continue;
    const xy = entry.slice(0, 2);
    const filePath = entry.slice(3);
    if (!isIgnoredRuntimePath(filePath)) return true;
    if (xy.includes('R') || xy.includes('C')) {
      const origPath = tokens[i + 1] ?? '';
      i += 1;
      if (!isIgnoredRuntimePath(origPath)) return true;
    }
  }
  return false;
}

export async function publish(options) {
  if (!options.confirm) throw new Refused('publish requires --confirm (it writes a public PR comment and commit status)');
  if (!/^[^/]+\/[^/]+$/.test(options.repo)) throw new Error('--repo must be OWNER/REPO');
  if (!Number.isInteger(options.pr) || options.pr < 1) throw new Error('--pr must be a positive integer');
  const runDir = path.resolve(options.run);
  const receipt = await readJson(path.join(runDir, 'receipt.json'));
  if (!receipt.ok) throw new Refused('Refusing to publish a failed run');
  if (receipt.plugin?.dirty) {
    throw new Refused('Refusing to publish a receipt verified on a dirty checkout; commit changes cleanly and rerun verify-stack');
  }
  if (!receipt.plugin?.treeHash || receipt.plugin.treeHash !== receipt.plugin.treeHashAfter) {
    throw new Refused('Refusing to publish: plugin tree hash is missing or inconsistent inside receipt');
  }
  try {
    completeEvidence({
      features: Array.isArray(receipt.features) ? receipt.features : [],
      expectedCases: receipt.expectedCases,
      observations: Array.isArray(receipt.observations) ? receipt.observations : [],
      failure: receipt.failure || '',
    });
  } catch (error) {
    throw new Refused(`Refusing to publish incomplete receipt: ${error.message}`);
  }
  if (options.requireLive) {
    if (receipt.verificationLevel !== 'live' || !(Number(receipt.sessionsRun) >= 1)) {
      throw new Refused(`Refusing to publish static-only receipt (--require-live requires verificationLevel=live, got ${receipt.verificationLevel || 'unknown'})`);
    }
    const liveObs = (receipt.observations || []).filter((obs) => obs.kind === 'live');
    if (!liveObs.length) {
      throw new Refused('Refusing to publish under --require-live: no live observations found');
    }
    for (const obs of liveObs) {
      if (obs.ok !== true || !obs.transcript) {
        throw new Refused(`Refusing to publish under --require-live: live case ${obs.feature || obs.case || 'unknown'} did not pass with a transcript`);
      }
      const skillName = obs.skill || (obs.feature?.startsWith('zcode:skill-invocation:') ? obs.feature.slice('zcode:skill-invocation:'.length) : '');
      const expectedSkill = skillName && receipt.plugin?.name ? `${receipt.plugin.name}:${skillName}` : '';
      const assertions = Array.isArray(obs.assertions) ? obs.assertions : [];
      const hasSkillAssertion = assertions.some(
        (a) => a.type === 'skill_called' && a.ok === true && (!expectedSkill || !a.value || a.value === expectedSkill),
      );
      if (!hasSkillAssertion) {
        throw new Refused(`Refusing to publish under --require-live: missing passing skill_called assertion for ${obs.feature || obs.case || 'live case'}`);
      }
    }
  }
  if (receipt.plugin.root && existsSync(receipt.plugin.root)) {
    const dirtyCheck = await run('git', ['-C', receipt.plugin.root, 'status', '--porcelain=v1', '-z'], { timeoutMs: 20_000 });
    if (dirtyCheck.code !== 0 || hasNonRuntimeChanges(dirtyCheck.stdout)) {
      throw new Refused('Refusing to publish: target checkout has uncommitted modifications');
    }
    const currentTree = await hashTree(receipt.plugin.root);
    if (currentTree.hash !== receipt.plugin.treeHash) {
      throw new Refused(`Plugin tree changed after verification: ${receipt.plugin.treeHash} -> ${currentTree.hash}`);
    }
  }
  for (const observation of receipt.observations) {
    for (const artifact of observation.artifacts || []) {
      const body = await readFile(path.join(runDir, artifact.path));
      if (sha256(body) !== artifact.sha256) throw new Refused(`Artifact changed after acceptance: ${artifact.path}`);
    }
    if (observation.transcript) {
      const txText = await readFile(path.join(runDir, observation.transcript), 'utf8');
      if (sha256(Buffer.from(txText, 'utf8')) !== observation.transcriptHash) throw new Refused(`Transcript changed after acceptance: ${observation.transcript}`);
      let parsedTx;
      try {
        parsedTx = parseTranscript(txText, observation.transcript);
      } catch {
        throw new Refused(`Malformed transcript line: ${observation.transcript}`);
      }
      if (options.requireLive && observation.kind === 'live') {
        const skillName = observation.skill || (observation.feature?.startsWith('zcode:skill-invocation:') ? observation.feature.slice('zcode:skill-invocation:'.length) : '');
        const expectedSkill = skillName && receipt.plugin?.name ? `${receipt.plugin.name}:${skillName}` : '';
        const matchedCall = parsedTx.rawToolCalls.some(
          (call) => String(call?.name || '').toLowerCase() === 'skill'
            && (!expectedSkill || call?.input?.skill === expectedSkill || call?.input?.name === expectedSkill),
        );
        if (!matchedCall) {
          throw new Refused(`Refusing to publish under --require-live: transcript lacks Skill tool call for ${expectedSkill || observation.feature}`);
        }
      }
    }
  }
  if (!/^[a-f0-9]{40}$/.test(receipt.plugin.gitHead || '')) {
    throw new Refused('Refusing to publish: receipt lacks a bound 40-character plugin.gitHead commit SHA');
  }
  let sha = options.sha;
  if (receipt.plugin.root && existsSync(receipt.plugin.root)) {
    const head = await run('git', ['-C', receipt.plugin.root, 'rev-parse', 'HEAD'], { timeoutMs: 20_000 });
    const actualHead = head.code === 0 ? head.stdout.trim() : '';
    if (actualHead && actualHead !== receipt.plugin.gitHead) {
      throw new Refused(`Receipt was verified at ${receipt.plugin.gitHead}, current HEAD is ${actualHead}`);
    }
    if (!sha) sha = actualHead;
  }
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('A 40-character --sha is required');
  if (sha !== receipt.plugin.gitHead) {
    throw new Refused(`Receipt was verified at ${receipt.plugin.gitHead}, refusing to publish on ${sha}`);
  }
  const body = renderGate(receipt);
  const comment = await run('gh', ['api', '-X', 'POST', `repos/${options.repo}/issues/${options.pr}/comments`, '-f', `body=${body}`], { timeoutMs: 60_000 });
  if (comment.code !== 0) throw new Error(`gh api comment failed: ${comment.stderr.trim()}`);
  const payload = JSON.parse(comment.stdout);
  const status = await run('gh', ['api', '-X', 'POST', `repos/${options.repo}/statuses/${sha}`, '-f', 'state=success', '-f', 'context=kelin-verify-stack', '-f', 'description=kelin-verify-stack passed', '-f', `target_url=${payload.html_url}`], { timeoutMs: 60_000 });
  if (status.code !== 0) throw new Error(`gh api status failed: ${status.stderr.trim()}`);
  await writeJson(path.join(runDir, 'publish.json'), { repo: options.repo, pr: options.pr, sha, comment: payload.html_url, published: nowIso() });
  return { comment: payload.html_url, sha };
}
