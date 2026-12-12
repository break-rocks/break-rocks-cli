// Shrinks schema/api-v2/, the copy of the former API contract, to what the CLI still reads (docs/former-api-layer-removal.md):
// - an operation goes when no command sends it through the translation (its name appears nowhere in src/ nor scripts/
//   but in the sources written against the served schema, SERVED_SOURCES, nor as the `api` of a command; or it is one of
//   SENT_AS_IS) and the server serves it (one it does not serve stays: `doctor` counts those);
// - a type goes when no operation left reaches it (through the fields and the arguments, the interfaces its types
//   implement included) and its name appears nowhere in src/ nor scripts/ but in SERVED_SOURCES;
// - a file left with comments only goes.
// The definitions are cut out of the files as they are written (descriptions included), nothing else is rewritten. Then
// npm run gen:schema. Usage: npx tsx scripts/prune-former-contract.ts [--write]
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, type DefinitionNode } from 'graphql';
import '../src/commands/index.js';
import { CONTRACT } from '../src/api/graphql.js';
import type { SdlField } from '../src/api/sdl.js';
import { commands } from '../src/registry.js';
import { SERVER } from '../src/sulfur/schema.generated.js';
import { ADAPTERS } from '../src/sulfur/former-api.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = join(root, 'schema', 'api-v2');

/**
 * The sources written against the served schema only (docs/former-api-layer-removal.md): their words (the operations and
 * types their documents name, their help, their own TypeScript types) keep nothing of the former contract. Checked below:
 * none imports the translated sender (`api` of src/session.ts) nor a reader of the former contract, and each of their
 * apiCommand definitions is `served`.
 */
const SERVED_SOURCES = new Set(['src/commands/memes.ts', 'src/commands/gems.ts', 'src/commands/links.ts']);
/**
 * The operations sent as they are by commands whose source still holds commands sent through the translation (their names
 * stay in it). An operation another command still sends through the translation is not listed.
 */
const SENT_AS_IS = new Set(['myLiveAllowance']);

for (const source of SERVED_SOURCES) {
  const text = readFileSync(join(root, source), 'utf8');
  const translated = /import \{[^}]*\bapi\b[^}]*\} from '\.\.\/session\.js'/.test(text) ||
    [...text.matchAll(/import \{([^}]*)\} from '\.\.\/api\/graphql\.js'/g)].some((m) => m[1].split(',').some((n) => !['SERVED', 'typeRef', 'type Contract'].includes(n.trim()))) ||
    [...text.matchAll(/\bapiCommand(?:<[^(]*>)?\(\{/g)].some((m) => !/\bserved: /.test(text.slice(m.index, text.indexOf('\n});', m.index))));
  if (translated) throw new Error(`${source} still sends a request through the translation: not a source written against the served schema`);
}

/** Every word of the hand-written sources (the generated ones and SERVED_SOURCES left out), and the operations the commands name. */
const words = new Set<string>();
const walk = (d: string) => {
  for (const f of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, f.name);
    if (f.isDirectory()) walk(p);
    else if (/\.(ts|mjs)$/.test(p) && !p.endsWith('.generated.ts') && !p.endsWith('prune-former-contract.ts') && !SERVED_SOURCES.has(relative(root, p))) for (const w of readFileSync(p, 'utf8').match(/[A-Za-z_]\w*/g) ?? []) words.add(w);
  }
};
walk(join(root, 'src'));
walk(join(root, 'scripts'));
/** The commands of SERVED_SOURCES (their `api` keeps nothing either). */
const servedCommands = new Set([...SERVED_SOURCES].flatMap((source) => [...readFileSync(join(root, source), 'utf8').matchAll(/\bname: '([a-z][a-z0-9 -]*)'/g)].map((m) => m[1])));
for (const c of commands()) if (!servedCommands.has(c.name)) for (const o of (c.api ?? '').split(/,\s*/)) if (o) words.add(o);

type Kind = 'query' | 'mutation';
const kept = (kind: Kind, op: string) => (words.has(op) && !SENT_AS_IS.has(op)) || !SERVER[kind][op] || !!ADAPTERS[op];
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
