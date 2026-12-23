#!/usr/bin/env node
// Fails on code that drops a failure in silence: an empty `catch`, one that only gives an empty value, a `.catch` that answers nothing, a shell
// command whose exit code is thrown away, a CI step that may fail…
// A failure that may be dropped says so on its line or on the line above: `best-effort: <why, and where it is still seen>`.
// Run by `npm run lint`. Usage: node scripts/check-swallowed-failures.mjs
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOTS = ['src', 'bin', 'scripts', 'test', '.github'];
/** The test of this check holds the patterns it looks for. */
const EXCEPT = 'swallowed-failures.test.ts';

const COMMENTS = String.raw`(?:\s|//[^\n]*|/\*[\s\S]*?\*/)*`;
/** A value that tells nothing: a catch whose only statement returns or assigns one hides what failed. */
const NOTHING = String.raw`(?:undefined|null|false|0|''|""|\[\s*\]|\{\s*\}|\(\s*\{\s*\}\s*\))`;
const SCRIPT = [
  new RegExp(String.raw`\bcatch\s*(?:\([^)]*\))?\s*\{${COMMENTS}\}`, 'g'),
  new RegExp(String.raw`\.catch\(\s*(?:async\s*)?\(?\w*\)?\s*=>\s*(?:\{${COMMENTS}\}|undefined\b|null\b|\[\s*\]|\(\s*\{\s*\}\s*\)|false\b|''|""|0\b)\s*,?\s*\)`, 'g'),
  new RegExp(String.raw`\bcatch\s*(?:\([^)]*\))?\s*\{${COMMENTS}(?:return(?:\s+${NOTHING})?|[\w.]+\s*=\s*${NOTHING})\s*;?${COMMENTS}\}`, 'g'),
];
const SHELL = [/\|\|\s*(?:true|:|echo|exit 0)(?=$|[\s;)"'`])/gm, /\bset \+e\b/g];
const PATTERNS = {
  ts: SCRIPT, js: SCRIPT, mjs: SCRIPT,
  sh: SHELL, yml: [...SHELL, /\bcontinue-on-error:\s*(?!false\b)\S+/g],
  ps1: [/\bcatch\s*\{(?:\s|#[^\n]*)*\}/g, /-ErrorAction\s+(?:SilentlyContinue|Ignore)\b/gi],
};

/** The lines (from 1) of [text], a file of [extension], that drop a failure without saying why they may. */
export function swallowedIn(text, extension) {
  const lines = text.split('\n');
  const lineAt = (index) => text.slice(0, index).split('\n').length;
  const found = (PATTERNS[extension] ?? []).flatMap((pattern) => [...text.matchAll(pattern)].filter((m) => {
    const said = lines.slice(Math.max(0, lineAt(m.index) - 2), lineAt(m.index + m[0].length)).join('\n');
    return !/best-effort: \S+/.test(said);
  }).map((m) => lineAt(m.index)));
  return [...new Set(found)].sort((a, b) => a - b);
}

/** The files of [root] looked at, and the lines found (`path:line: the line`). */
export function sweep(root) {
  const files = ROOTS.map((r) => join(root, r)).filter((r) => existsSync(r))
    .flatMap((r) => readdirSync(r, { recursive: true }).map((f) => join(r, String(f))))
    .filter((f) => statSync(f).isFile() && f.split('.').pop() in PATTERNS && !f.endsWith(EXCEPT));
  const found = files.flatMap((f) => {
    const text = readFileSync(f, 'utf8');
    return swallowedIn(text, f.split('.').pop()).map((n) => `${relative(root, f)}:${n}: ${text.split('\n')[n - 1].trim()}`);
  });
  return { files, found };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { files, found } = sweep(fileURLToPath(new URL('..', import.meta.url)));
  if (!files.length) throw new Error('No file was looked at');
  for (const line of found) console.error(line);
  if (found.length) {
    console.error(`${found.length} failure(s) dropped in silence: handle, report or propagate each, or write "best-effort: <why, and where it is seen>" on its line or above`);
    process.exitCode = 1;
  } else console.log(`No failure dropped in silence (${files.length} files)`);
}
