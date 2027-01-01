#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDocGuards } from './doc-guards.mjs';

export const GROUPS = [
  { title: '规划', names: ['kelin-mode', 'kelin-product', 'kelin-grill', 'kelin-reframe', 'kelin-plan', 'kelin-deepsearch', 'kelin-map', 'kelin-legacy', 'kelin-multirepo', 'kelin-ci'] },
  { title: '执行', names: ['kelin-correctness', 'kelin-verify', 'kelin-refine', 'kelin-guard', 'kelin-safety'] },
  { title: '交付', names: ['kelin-review', 'kelin-delegate', 'kelin-arena', 'kelin-audit', 'kelin-100x', 'kelin-complexity', 'kelin-ui', 'kelin-unslop', 'kelin-brief', 'kelin-ship', 'kelin-release', 'kelin-watch'] },
  { title: '上下文', names: ['kelin-recall', 'kelin-teach', 'kelin-branches', 'kelin-agents', 'kelin-neat', 'kelin-reflect', 'kelin-principles'] },
  { title: '验证', names: ['kelin-verify-app', 'kelin-benchmark'] },
];

const parseFrontmatter = (text) => {
  const lines = text.split(/\r?\n/);
  if (lines[0] !== '---') return {};
  const data = {};
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index] === '---') break;
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(lines[index]);
    if (match) data[match[1]] = match[2].trim().replace(/^["']|["']$/g, '');
  }
  return data;
};

const firstClause = (text) => {
  const clause = String(text || '').split(/[。；;]/)[0].trim();
  return clause.length > 46 ? `${clause.slice(0, 46)}…` : clause;
};

const loadRecipes = (root, problems) => {
  const file = path.join(root, 'dev', 'verify-stack', 'features', 'recipes.json');
  if (!existsSync(file)) {
    problems.push('missing dev/verify-stack/features/recipes.json');
    return new Set();
  }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      problems.push('dev/verify-stack/features/recipes.json must be a JSON object');
      return new Set();
    }
    const names = Object.keys(parsed).map((key) => key.replace(/^zcode:skill-invocation:/, ''));
    if (!names.length) problems.push('dev/verify-stack/features/recipes.json is empty');
    return new Set(names);
  } catch (error) {
    problems.push(`dev/verify-stack/features/recipes.json unreadable: ${error.message}`);
    return new Set();
  }
};

export async function generateDocs({ root, check = false, groups = GROUPS } = {}) {
  const resolvedRoot = path.resolve(root || process.cwd());
  const skillsDir = path.join(resolvedRoot, 'skills');
  const problems = [];
  const recipes = loadRecipes(resolvedRoot, problems);

  const skills = existsSync(skillsDir)
    ? readdirSync(skillsDir)
      .filter((name) => existsSync(path.join(skillsDir, name, 'SKILL.md')))
      .sort()
      .map((name) => {
        const data = parseFrontmatter(readFileSync(path.join(skillsDir, name, 'SKILL.md'), 'utf8'));
        return {
          name,
          description: data.description || '',
          clause: firstClause(data.description),
          scripts: existsSync(path.join(skillsDir, name, 'scripts')),
          recipe: recipes.has(name),
        };
      })
    : [];

  const indexLines = [
    '# Skill 索引',
    '',
    '> 生成文件，勿手改。更新：`node dev/docs/gen-docs.mjs`',
    '',
    `共 ${skills.length} 个 skill。`,
    '',
    '| 命令 | 用途 | 脚本 | live recipe |',
    '| --- | --- | --- | --- |',
    ...skills.map((skill) => `| \`/${skill.name}\` | ${skill.clause.replace(/\|/g, '\\|')} | ${skill.scripts ? '有' : '无'} | ${skill.recipe ? '有' : '无'} |`),
    '',
  ];
  const index = indexLines.join('\n');

  const grouped = new Map(groups.map((group) => [group.title, []]));
  for (const skill of skills) {
    const group = groups.find((entry) => entry.names.includes(skill.name));
    if (!group) continue;
    grouped.get(group.title).push(skill);
  }

  const digestLines = [
    '# Kelin Stack 速查',
    '',
    '开工：跨文件、多步、产品类任务先 `kelin-mode`；单文件小修直接改 + `kelin-verify`。',
    '收尾：`kelin-neat` 对齐文档，`kelin-reflect` 沉淀。',
    '',
    ...[...grouped.entries()].filter(([, list]) => list.length).map(([title, list]) => `**${title}**：${list.map((skill) => `\`${skill.name}\``).join('、')}`),
    '',
    '**硬规则**：先证明再说完成；部署要人点头；真实数据不入库；秘密不落盘；一任务一分支。',
    '',
  ];
  const digest = digestLines.join('\n');

  const outputs = [
    { file: path.join(resolvedRoot, 'docs', 'skills.md'), body: index },
    { file: path.join(resolvedRoot, 'agents-digest', 'kelin-AGENTS.md'), body: digest },
  ];

  for (const output of outputs) {
    const relative = path.relative(resolvedRoot, output.file);
    const existing = existsSync(output.file) ? readFileSync(output.file, 'utf8') : '';
    if (check) {
      if (existing !== output.body) problems.push(`drift: ${relative}`);
    } else {
      mkdirSync(path.dirname(output.file), { recursive: true });
      writeFileSync(output.file, output.body);
    }
  }

  const digestBytes = Buffer.byteLength(digest);
  if (digestBytes > 2400) problems.push(`digest too large: ${digestBytes} bytes`);

  const guardReport = await runDocGuards(resolvedRoot, { skills, groups, recipes, generatedIndex: index });
  problems.push(...guardReport.problems);

  return {
    ok: problems.length === 0,
    skills: skills.length,
    recipes: recipes.size,
    digestBytes,
    guards: guardReport.guards,
    problems,
  };
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(path.resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const rootIndex = args.indexOf('--root');
  const root = path.resolve(rootIndex >= 0 && args[rootIndex + 1] ? args[rootIndex + 1] : process.cwd());
  const check = args.includes('--check');
  const result = await generateDocs({ root, check });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}
