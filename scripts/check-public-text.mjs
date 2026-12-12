#!/usr/bin/env node
// Fails when a tracked file carries a reference that stays out of this public repository (scripts/public-text.mjs
// PATTERNS: the ids of internal notes, the code names of the former backend and of the server, private checkout paths,
// AWS account ids). Run by npm run lint, so in CI. A justified exception goes in scripts/public-text-allowlist.txt, one per
// line: `<path> :: <text matched, or * for the whole file> :: <reason>`.
// Usage: node scripts/check-public-text.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PATTERNS } from './public-text.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const ALLOWLIST = 'scripts/public-text-allowlist.txt';

const allowed = readFileSync(join(root, ALLOWLIST), 'utf8').split('\n')
  .map((line, i) => ({ line: line.trim(), number: i + 1 }))
  .filter(({ line }) => line && !line.startsWith('#'))
  .map(({ line, number }) => {
    const [path, text, reason] = line.split(' :: ').map((p) => p?.trim());
    if (!path || !text || !reason) throw new Error(`${ALLOWLIST}:${number}: expected "<path> :: <text or *> :: <reason>"`);
    return { path, text, used: false };
  });

const files = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const problems = [];
for (const file of files) {
  const path = join(root, file);
  let text;
  try {
    if (!statSync(path).isFile()) continue; // a submodule
    const bytes = readFileSync(path);
    if (bytes.includes(0)) continue; // a binary file
    text = bytes.toString('utf8');
  } catch { continue; }
  // The file name too: a file named after an internal note is a reference as well.
  for (const [where, content] of [[file, file], ...text.split('\n').map((l, i) => [`${file}:${i + 1}`, l])]) {
    for (const { name, re } of PATTERNS) {
      for (const m of content.matchAll(new RegExp(re.source, re.flags))) {
        const exception = allowed.find((a) => a.path === file && (a.text === '*' || a.text === m[0]));
        if (exception) { exception.used = true; continue; }
        problems.push(`${where}: ${name} "${m[0]}"`);
      }
    }
  }
}
for (const a of allowed) if (!a.used) problems.push(`${ALLOWLIST}: "${a.path} :: ${a.text}" matches nothing: remove it`);
if (problems.length) {
  console.error(`${problems.length} internal reference(s) in tracked files (scripts/public-text.mjs; exceptions: ${ALLOWLIST}):`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`No internal reference in ${files.length} tracked files`);
