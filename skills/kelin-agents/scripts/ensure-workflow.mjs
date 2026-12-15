#!/usr/bin/env node
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const globalIndex = args.indexOf('--global');
const globalHost = globalIndex >= 0 ? args[globalIndex + 1] : null;
const homeDir = path.resolve(process.env.HOME || homedir());
const hermesHome = (process.env.HERMES_HOME || '').trim()
  ? path.resolve(process.env.HERMES_HOME.trim())
  : path.join(homeDir, '.hermes');
const GLOBAL_PATHS = {
  codex: path.join(homeDir, '.codex', 'AGENTS.md'),
  antigravity: path.join(homeDir, '.gemini', 'AGENTS.md'),
  hermes: path.join(hermesHome, 'SOUL.md'),
};
if (globalHost && !GLOBAL_PATHS[globalHost]) {
  console.log(JSON.stringify({ ok: false, action: 'error', error: `unknown host: ${globalHost} (codex|antigravity|hermes)` }));
  process.exit(2);
}
const file = globalHost
  ? GLOBAL_PATHS[globalHost]
  : args.find((arg, i) => !arg.startsWith('--') && !(globalHost && i === globalIndex + 1)) || 'AGENTS.md';
const dryRun = args.includes('--dry-run');
const start = '<!-- kelin:workflow:start -->';
const end = '<!-- kelin:workflow:end -->';
const slash = globalHost === 'codex' || globalHost === 'antigravity' ? '' : '/';
const block =
  globalHost === 'hermes'
    ? [
        start,
        '## kelin-stack',
        '',
        '- 单仓开发与工程改动优先调用 `kelin_mode`（`route`/`setup`/`init`/`advance`）按剧本推进，按需用 `kelin_skill` 加载全部 41 个技能。',
        '- 交付前必跑 `kelin_verify`（留绑定工作树指纹的 `VERIFIED` 回执）与 `kelin_gate`（`gate_scan`/`review_check`/`preflight`/`neat_check`），未获明确授权不合并、不部署。',
        '- 仅在多项目 `/lead` 进度总览、多 worktree 并行写码或长跑外派断线续接时再走 `hermes-kelin-lead:kelin-lead`。',
        end,
      ].join('\n')
    : [
        start,
        '## kelin-stack',
        '',
        `- 跨文件、多步、产品类任务先用 ${slash}kelin-mode；单文件小修直接做。`,
        `- 交付前跑 ${slash}kelin-verify + ${slash}kelin-review；收尾先 ${slash}kelin-neat 对齐文档，再 ${slash}kelin-reflect。`,
        end,
      ].join('\n');
const skeleton =
  globalHost === 'hermes'
    ? `${block}\n`
    : [
        '# AGENTS.md',
        '',
        '## 怎么跑',
        '- 安装：待补',
        '- 测试：待补',
        '- 构建：待补',
        '',
        block,
        '',
      ].join('\n');

const done = (action, extra = {}) => {
  console.log(JSON.stringify({ ok: true, file, host: globalHost || 'project', action, ...extra }, null, 2));
  process.exit(0);
};
const fail = (error) => {
  console.log(JSON.stringify({ ok: false, file, action: 'error', error }, null, 2));
  process.exit(1);
};

const parentDir = path.dirname(path.resolve(file));
const parentSt = lstatSync(parentDir, { throwIfNoEntry: false });
if (parentSt && parentSt.isSymbolicLink()) fail(`refuse symlink parent directory: ${parentDir}`);
const fileSt = lstatSync(file, { throwIfNoEntry: false });
if (fileSt && fileSt.isSymbolicLink()) fail(`refuse symlink target file: ${file}`);

if (!existsSync(file)) {
  if (dryRun) done('would-create', { addedLines: skeleton.split('\n').length });
  mkdirSync(parentDir, { recursive: true });
  writeFileSync(file, skeleton);
  done('created', { addedLines: skeleton.split('\n').length });
}

const text = readFileSync(file, 'utf8');
const hasStart = text.includes(start);
const hasEnd = text.includes(end);
if (hasStart !== hasEnd) fail('workflow markers are unbalanced');
if (hasStart) done('present');

const equivalent =
  globalHost === 'hermes'
    ? /\bkelin_mode\b/.test(text) && /\bkelin_verify\b/.test(text)
    : /kelin-mode/.test(text) && /kelin-neat|kelin-verify/.test(text);
if (equivalent) done('equivalent');

const addedLines = block.split('\n').length + 1;
if (dryRun) done('would-append', { addedLines });
const next = `${text.replace(/\s*$/, '')}\n\n${block}\n`;
writeFileSync(file, next);
done('appended', { addedLines, lines: next.split('\n').length });
