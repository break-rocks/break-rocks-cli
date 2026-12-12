#!/usr/bin/env node
// Updates schema/experiences/ from a checkout of the specifications: the registry of experience engines and the JSON Schema of the experience
// template as the specs publish them (contracts/experiences/engines.json, definition.schema.json: the files the backend
// validates with, copied with the references to the internal notes taken out of their descriptions, scripts/public-text.mjs),
// and index.json, written here: the version of the specs and, per engine, the
// first definition of its test vectors (contracts/experiences/vectors/*.json), the example of `experiences prompt`.
// schema/api-v2/, the copy of the former API contract (v192.15.0), is no longer copied: it only shrinks, as the commands
// move to the served schema (docs/former-api-layer-removal.md; npm run gen:schema regenerates src/api/schema.generated.ts
// from it).
// Usage: npm run update:schema [-- <path> [<vX.Y.Z>]]
//   <path> (default: specs/common, the submodule of the specifications pinned on a tag) is a local checkout of the
//   platform specifications. Nothing is fetched: the copy is the files given, committed with the CLI.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scrubJsonText } from './public-text.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const given = process.argv[2] ?? join(root, 'specs', 'common');
if (!existsSync(given)) { console.error(`${given}: no such folder (git submodule update --init specs/common, or npm run update:schema -- <checkout of the specifications>)`); process.exit(2); }
const path = resolve(given);
// The version of the specifications (their tag), written in schema/experiences/index.json.
let version = process.argv[3];
if (!version) { try { version = execFileSync('git', ['-C', path, 'describe', '--tags', '--exact-match'], { encoding: 'utf8' }).trim(); } catch { /* not a tagged checkout */ } }
const experiences = join(path, 'contracts', 'experiences');
if (existsSync(join(experiences, 'engines.json')) && existsSync(join(experiences, 'definition.schema.json'))) {
  const out = join(root, 'schema', 'experiences');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const copy = (f) => writeFileSync(join(out, f), scrubJsonText(readFileSync(join(experiences, f), 'utf8')));
  for (const f of ['engines.json', 'definition.schema.json']) copy(f);
  // The catalogue of the creation templates (the keys of a pre-filled link come from its choices).
  if (existsSync(join(experiences, 'creation-templates.json'))) copy('creation-templates.json');
  const registry = JSON.parse(readFileSync(join(experiences, 'engines.json'), 'utf8'));
  const examples = {};
  for (const e of registry.engines ?? []) {
    const file = e.vectors && join(experiences, e.vectors);
    if (!file || !existsSync(file)) continue;
    const [key, document] = Object.entries(JSON.parse(readFileSync(file, 'utf8')).definitions ?? {})[0] ?? [];
    if (document) examples[`${e.name}/${e.version}`] = { file: e.vectors, key, document };
  }
  const index = { $comment: 'Written by scripts/update-schema.mjs from contracts/experiences of the specs: do not edit. The version of the specs, and per engine the first definition of its test vectors (the example of experiences prompt).', version: version ?? null, examples };
  writeFileSync(join(out, 'index.json'), scrubJsonText(`${JSON.stringify(index, null, 2)}\n`));
  console.log(`schema/experiences: engines.json, definition.schema.json, creation-templates.json and ${Object.keys(examples).length} examples copied from ${experiences}`);
} else console.log(`schema/experiences: kept as it is (no contracts/experiences in ${path})`);
