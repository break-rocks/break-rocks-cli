// Shrinks schema/api-v2/, the copy of the former API contract, to what the CLI still reads (docs/former-api-layer-removal.md):
// - an operation goes when no command sends it (its name appears nowhere in src/ nor scripts/, nor as the `api` of a
//   command) and the server serves it (one it does not serve stays: `doctor` counts those);
// - a type goes when no operation left reaches it (through the fields and the arguments, the interfaces its types
//   implement included) and its name appears nowhere in src/ nor scripts/;
// - a file left with comments only goes.
// The definitions are cut out of the files as they are written (descriptions included), nothing else is rewritten. Then
// npm run gen:schema. Usage: npx tsx scripts/prune-former-contract.ts [--write]
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, type DefinitionNode } from 'graphql';
import '../src/commands/index.js';
import { CONTRACT } from '../src/api/graphql.js';
import type { SdlField } from '../src/api/sdl.js';
import { commands } from '../src/registry.js';
import { SERVER } from '../src/sulfur/schema.generated.js';
import { ADAPTERS } from '../src/sulfur/talc.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = join(root, 'schema', 'api-v2');

/** Every word of the hand-written sources (the generated ones left out), and the operations the commands name. */
const words = new Set<string>();
const walk = (d: string) => {
  for (const f of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, f.name);
    if (f.isDirectory()) walk(p);
    else if (/\.(ts|mjs)$/.test(p) && !p.endsWith('.generated.ts') && !p.endsWith('prune-former-contract.ts')) for (const w of readFileSync(p, 'utf8').match(/[A-Za-z_]\w*/g) ?? []) words.add(w);
  }
};
walk(join(root, 'src'));
walk(join(root, 'scripts'));
for (const c of commands()) for (const o of (c.api ?? '').split(/,\s*/)) if (o) words.add(o);

type Kind = 'query' | 'mutation';
const kept = (kind: Kind, op: string) => words.has(op) || !SERVER[kind][op] || !!ADAPTERS[op];
const dropOps = new Set<string>();
for (const kind of ['query', 'mutation'] as const) for (const op of Object.keys(CONTRACT[kind])) if (!kept(kind, op)) dropOps.add(op);

const files = readdirSync(dir).filter((f) => f.endsWith('.graphql')).sort();
const documents = new Map(files.map((f) => [f, { text: readFileSync(join(dir, f), 'utf8'), doc: parse(readFileSync(join(dir, f), 'utf8')) }]));
const nameOf = (d: DefinitionNode) => ('name' in d && d.name ? d.name.value : undefined);
const interfacesOf = (d: DefinitionNode) => ('interfaces' in d && d.interfaces ? d.interfaces.map((i) => i.name.value) : []);

/** The types reached from the operations left and the names in the sources. */
const reached = new Set<string>();
const base = (t: string) => t.replace(/[[\]!]/g, '');
const reach = (t: string) => {
  const type = CONTRACT.types[t];
  if (reached.has(t) || !type) return;
  reached.add(t);
  for (const f of Object.values(type.f ?? {}) as SdlField[]) { reach(base(f[0])); for (const a of Object.values(f[1] ?? {})) reach(base(a)); }
  if (type.k === 'u') for (const v of type.v ?? []) reach(v);
};
for (const kind of ['query', 'mutation'] as const) {
  for (const [op, f] of Object.entries(CONTRACT[kind]) as [string, SdlField][]) if (!dropOps.has(op)) { reach(base(f[0])); for (const a of Object.values(f[1] ?? {})) reach(base(a)); }
}
for (const t of Object.keys(CONTRACT.types)) if (words.has(t)) reach(t);
const implementing: [string, string][] = [...documents.values()].flatMap(({ doc }) => doc.definitions.flatMap((d) => interfacesOf(d).map((i): [string, string] => [nameOf(d)!, i])));
for (let changed = true; changed;) {
  changed = false;
  for (const [t, i] of implementing) if (reached.has(t) && !reached.has(i)) { reach(i); changed = true; }
}
const dropTypes = new Set(Object.keys(CONTRACT.types).filter((t) => !reached.has(t) && CONTRACT.types[t].k !== 's'));

process.stdout.write(`${dropOps.size} operations and ${dropTypes.size} types to remove${dropOps.size ? `: ${[...dropOps].sort().join(', ')}` : ''}\n`);
if (process.argv.includes('--write')) {
  for (const [file, { text, doc }] of documents) {
    const lineStart = (i: number) => text.lastIndexOf('\n', i - 1) + 1;
    const lineEnd = (i: number) => { const n = text.indexOf('\n', i); return n === -1 ? text.length : n + 1; };
    const cuts: [number, number][] = [];
    for (const d of doc.definitions) {
      const name = nameOf(d);
      if (!d.loc) continue;
      if ((name === 'Query' || name === 'Mutation') && 'fields' in d && d.fields) {
        const fields = d.fields.filter((f) => f.loc);
        if (fields.every((f) => dropOps.has(f.name.value))) cuts.push([lineStart(d.loc.start), lineEnd(d.loc.end - 1)]);
        else for (const f of fields) if (dropOps.has(f.name.value)) cuts.push([lineStart(f.loc!.start), lineEnd(f.loc!.end - 1)]);
      } else if (name && dropTypes.has(name)) cuts.push([lineStart(d.loc.start), lineEnd(d.loc.end - 1)]);
    }
    let out = text;
    for (const [a, b] of cuts.sort((x, y) => y[0] - x[0])) {
      // The blank line that separated the definition cut goes with it.
      const end = out[b] === '\n' && a >= 2 && out[a - 1] === '\n' && out[a - 2] === '\n' ? b + 1 : b;
      out = out.slice(0, a) + out.slice(end);
    }
    if (out === text) continue;
    if (!out.split('\n').some((l) => l.trim() && !l.trim().startsWith('#'))) { rmSync(join(dir, file)); process.stdout.write(`${file}: removed (nothing left)\n`); } else writeFileSync(join(dir, file), out);
  }
  process.stdout.write('Now: npm run gen:schema\n');
}
