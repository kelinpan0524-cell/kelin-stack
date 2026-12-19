#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const CORE_VISIBLE_SKILLS = ['kelin-mode', 'kelin-review', 'kelin-ship', 'kelin-verify'];
export const CORE_VISIBLE_SET = new Set(CORE_VISIBLE_SKILLS);
export const CORE_MAX_DESC_CHARS = 80;
export const OPENAI_YAML_CONTENT = 'policy:\n  allow_implicit_invocation: false\n';

const BARE_TRUE_RE = /^disable-model-invocation:\s*true\s*$/;

function extractRawFrontmatter(text) {
  const lines = String(text).split(/\r?\n/);
  if (lines[0] !== '---') return null;
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i] === '---') {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  return lines.slice(1, end);
}

function parseDescription(fmLines) {
  const line = fmLines.find((entry) => /^description\s*:/.test(entry));
  if (!line) return '';
  const raw = line.replace(/^description\s*:\s*/, '').trim();
  if (((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) && raw.length >= 2) {
    return raw.slice(1, -1);
  }
  return raw;
}

export function syncOpenAiYaml(root, { check = false } = {}) {
  const skillsDir = path.join(root, 'skills');
  const problems = [];
  const written = [];
  const removed = [];
  const visible = [];
  const silent = [];

  if (!existsSync(skillsDir)) {
    return {
      ok: false,
      root,
      mode: check ? 'check' : 'sync',
      visible,
      silent: 0,
      written,
      removed,
      problems: ['missing skills directory'],
    };
  }

  const names = readdirSync(skillsDir)
    .filter((name) => {
      const dir = path.join(skillsDir, name);
      return statSync(dir).isDirectory() && existsSync(path.join(dir, 'SKILL.md'));
    })
    .sort();

  const nameSet = new Set(names);
  for (const core of CORE_VISIBLE_SKILLS) {
    if (!nameSet.has(core)) problems.push(`missing core skill: ${core}`);
  }

  for (const name of names) {
    const skillDir = path.join(skillsDir, name);
    const skillFile = path.join(skillDir, 'SKILL.md');
    const raw = readFileSync(skillFile, 'utf8');
    const fmLines = extractRawFrontmatter(raw);
    const yamlPath = path.join(skillDir, 'agents', 'openai.yaml');

    if (!fmLines) {
      problems.push(`${name}: missing frontmatter`);
      continue;
    }

    const description = parseDescription(fmLines);
    const dmiLines = fmLines.filter((line) => /^disable-model-invocation\s*:/.test(line));

    if (CORE_VISIBLE_SET.has(name)) {
      visible.push(name);
      if (!description) problems.push(`${name}: missing description`);
      else if (description.length > CORE_MAX_DESC_CHARS) {
        problems.push(`${name}: core description length ${description.length} exceeds ${CORE_MAX_DESC_CHARS}`);
      }
      if (dmiLines.length > 0) {
        problems.push(`${name}: core skill must not set disable-model-invocation`);
      }
      if (existsSync(yamlPath)) {
        if (check) {
          problems.push(`${name}: core skill must not have agents/openai.yaml`);
        } else {
          rmSync(yamlPath, { force: true });
          const agentsSubdir = path.dirname(yamlPath);
          if (existsSync(agentsSubdir) && readdirSync(agentsSubdir).length === 0) {
            rmSync(agentsSubdir, { recursive: true, force: true });
          }
          removed.push(`skills/${name}/agents/openai.yaml`);
        }
      }
      continue;
    }

    silent.push(name);
    if (dmiLines.length === 0) {
      problems.push(`${name}: missing bare boolean disable-model-invocation: true`);
    } else if (dmiLines.length > 1) {
      problems.push(`${name}: duplicate disable-model-invocation field`);
    } else if (!BARE_TRUE_RE.test(dmiLines[0])) {
      // WorkBuddy app.asar requires an unquoted YAML boolean, not "true" or 'true'.
      problems.push(`${name}: disable-model-invocation must be bare boolean true`);
    }

    if (check) {
      if (!existsSync(yamlPath)) {
        problems.push(`${name}: missing agents/openai.yaml`);
      } else if (readFileSync(yamlPath, 'utf8') !== OPENAI_YAML_CONTENT) {
        problems.push(`${name}: drift in agents/openai.yaml`);
      }
    } else {
      const existing = existsSync(yamlPath) ? readFileSync(yamlPath, 'utf8') : null;
      if (existing !== OPENAI_YAML_CONTENT) {
        mkdirSync(path.dirname(yamlPath), { recursive: true });
        writeFileSync(yamlPath, OPENAI_YAML_CONTENT, 'utf8');
        written.push(`skills/${name}/agents/openai.yaml`);
      }
    }
  }

  return {
    ok: problems.length === 0,
    root,
    mode: check ? 'check' : 'sync',
    visible,
    silent: silent.length,
    written,
    removed,
    problems,
  };
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const args = process.argv.slice(2);
  const rootIndex = args.indexOf('--root');
  const root = path.resolve(rootIndex >= 0 && args[rootIndex + 1] ? args[rootIndex + 1] : process.cwd());
  const check = args.includes('--check');
  const result = syncOpenAiYaml(root, { check });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}
