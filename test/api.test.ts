// The GraphQL documents of the CLI against the contract: the generated schema is the one of
// schema/api-v2/*.graphql (API v2), every operation's document with its selection is valid,
// and every command sends only documents native-sulfur's schema takes (schema/sulfur/server.graphql: a fake API validates
// them with graphql-js), or answers NOT_AVAILABLE before anything is sent.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildSchema, execute as run, getNamedType, isEnumType, isListType, isNonNullType, isObjectType, isScalarType, parse, validate, type GraphQLFieldResolver, type GraphQLOutputType, type GraphQLSchema } from 'graphql';
import { describe, expect, it } from 'vitest';
import { CONTRACT as SCHEMA, documentOf, operation, selection } from '../src/api/graphql.js';
import { SCHEMA as GENERATED } from '../src/api/schema.generated.js';
import { Context, NO_FLAGS } from '../src/context.js';
import { commands, execute } from '../src/registry.js';
import type { JsonSchema } from '../src/schema.js';
import { harness, sulfurSession } from './helpers.js';

/** The SDL of the compact schema (the AWS scalars declared). */
function sdlOf(): string {
  const out: string[] = ['scalar AWSDateTime', 'scalar AWSDate', 'scalar AWSTime', 'scalar AWSURL', 'scalar AWSJSON', 'scalar AWSEmail', 'scalar AWSPhone', 'scalar AWSIPAddress', 'scalar AWSTimestamp'];
  const field = (name: string, f: [string, Record<string, string>?]) => `  ${name}${f[1] && Object.keys(f[1]).length ? `(${Object.entries(f[1]).map(([a, t]) => `${a}: ${t}`).join(', ')})` : ''}: ${f[0]}`;
  for (const [name, t] of Object.entries(SCHEMA.types)) {
    if (t.k === 'e') out.push(`enum ${name} { ${t.v!.join(' ')} }`);
    else if (t.k === 'u') out.push(`union ${name} = ${t.v!.join(' | ')}`);
    else if (t.k === 's') { if (!out.includes(`scalar ${name}`)) out.push(`scalar ${name}`); } else out.push(`${t.k === 'i' ? 'input' : 'type'} ${name} {\n${Object.entries(t.f ?? {}).map(([n, f]) => field(n, f)).join('\n')}\n}`);
  }
  out.push(`type Query {\n${Object.entries(SCHEMA.query).map(([n, f]) => field(n, f)).join('\n')}\n}`, `type Mutation {\n${Object.entries(SCHEMA.mutation).map(([n, f]) => field(n, f)).join('\n')}\n}`);
  return out.join('\n');
}
const schema: GraphQLSchema = buildSchema(sdlOf());
const problems = (doc: string) => validate(schema, parse(doc)).map((e) => e.message);
/** native-sulfur's schema, as the CLI fits its documents to it (src/sulfur/fit.ts). */
const server: GraphQLSchema = buildSchema(readFileSync(join(import.meta.dirname, '..', 'schema', 'sulfur', 'server.graphql'), 'utf8'));
const serverProblems = (doc: string) => validate(server, parse(doc)).map((e) => e.message);

/** A fake answer of the shape of the document: one item per list, the first value of an enum, no next page. */
function mock(type: GraphQLOutputType, field: string): unknown {
  if (isNonNullType(type)) return mock(type.ofType, field);
  if (isListType(type)) return [mock(type.ofType, field)];
  if (isEnumType(type)) return type.getValues()[0].value;
  if (isScalarType(type)) {
    if (field === 'next') return null;
    switch (type.name) {
      case 'Int': return 1; case 'Float': return 1.5; case 'Boolean': return true; case 'AWSJSON': return '{}';
      case 'AWSDateTime': return '2026-10-23T10:00:00.000Z'; case 'AWSDate': return '2026-10-23'; default: return field === 'id' ? 'id-1' : 'x';
    }
  }
  return {};
}
const fieldResolver: GraphQLFieldResolver<unknown, unknown> = (_source, _args, _ctx, info) => mock(info.returnType, info.fieldName);
const typeResolver = (_v: unknown, _c: unknown, info: { returnType: GraphQLOutputType; schema: GraphQLSchema }) => { const t = getNamedType(info.returnType); return isObjectType(t) ? t.name : (info.schema.getPossibleTypes(t as never)[0]?.name); };

describe('the contract of the API', () => {
  it('is generated from schema/api-v2/*.graphql (API v2), descriptions and all', async () => {
    const source = join(import.meta.dirname, '..', 'schema', 'api-v2');
    // @ts-expect-error the generator is a script without types
    const { parse: parseSdl, readContract } = await import('../scripts/gen-schema-lib.mjs');
    expect({ ...parseSdl(readContract(source)), version: readFileSync(join(source, 'VERSION'), 'utf8').trim() }).toEqual(JSON.parse(JSON.stringify(GENERATED)));
    expect(GENERATED.version).toBe('v192.15.0');
    // The descriptions ("""…""") are not fields: Query holds the 249 reads of API v2 left, Mutation its 396 writes (the
    // operations no command sends are gone, and those of the commands written against the served schema since:
    // docs/former-api-layer-removal.md).
    expect(Object.keys(GENERATED.query).length).toBe(249);
    expect(Object.keys(GENERATED.mutation).length).toBe(396);
    expect(readdirSync(source).filter((f) => f.endsWith('.graphql')).length).toBe(21);
  });
  it('takes a requestId on every mutation but the four ephemeral signals', () => {
    const without = Object.entries(GENERATED.mutation).filter(([, f]) => !f[1]?.requestId).map(([n]) => n).sort();
    expect(without).toEqual(['recordClipPlays', 'sendLivePositions', 'typing', 'watch']);
  });
  it('gives each operation a valid document and selection', () => {
    const invalid: string[] = [];
    for (const kind of ['query', 'mutation'] as const) for (const name of Object.keys(SCHEMA[kind])) {
      const op = operation(kind, name);
      const errors = problems(documentOf(op, Object.keys(op.args)));
      if (errors.length) invalid.push(`${name}: ${errors[0]}`);
    }
    expect(invalid).toEqual([]);
    expect(Object.keys(SCHEMA.query).length).toBeGreaterThan(100);
    expect(selection('Post', 1)).toContain('author {');
  });
});

/** A sample value of a JSON Schema: enough to run a command. */
function sample(s: JsonSchema, name: string): unknown {
  if (s.anyOf) return sample(s.anyOf[0], name);
  if (s.enum) return s.enum[0];
  const type = Array.isArray(s.type) ? s.type.find((t) => t !== 'null') : s.type;
  if (type === 'integer' || type === 'number') return s.minimum ?? 1;
  if (type === 'boolean') return true;
  if (type === 'array') return [sample(s.items ?? { type: 'string' }, name)];
  if (type === 'object') return Object.fromEntries(Object.entries(s.properties ?? {}).filter(([k]) => s.required?.includes(k)).map(([k, v]) => [k, sample(v, k)]));
  if (s.pattern?.startsWith('^%\\S+/')) return '%x/name';
  if (s.pattern?.startsWith('^%')) return '%x';
  if (s.pattern?.includes('[0-9a-fA-F-]{36}')) return '00000000-0000-4000-8000-000000000000';
  if (s.format === 'date-time') return '2026-10-23T10:00:00.000Z';
  if (/universe|^in$|^to$|address/i.test(name)) return '%x';
  if (/account/i.test(name)) return 'eu-1';
  return 'x';
}

/** Inputs of the commands whose required properties are not enough to send a request. */
const SAMPLES: Record<string, Record<string, unknown>> = {
  'lives watch': { postId: 'p', duration: 1 }, 'me measures counter-notice': { measureId: 'm', goodFaith: true }, 'me tour set': { mode: 'BOTH', voiceLanguage: 'fr', autoAdvance: true },   'my-places playlist': { playlist: '@erin>places', inCommon: true }, 'my-places share': { name: 'Bakeries', tag: 'to-try' },
  'messages groups meeting-point': { id: 'g', clear: true }, 'governance backup-delegate': { universe: '%x', clear: true }, 'interests add': { tags: ['x'] }, 'interests forget': { all: true },
  'posts create': { text: 'x', in: '%x' }, 'messages direct send': { account: '@x', text: 'x' }, 'messages groups send': { id: 'g', text: 'x' }, 'discussions send': { channel: '%x&a', text: 'x' }, 'posts reply': { id: 'p', text: 'x' }, 'posts quote': { id: 'p', text: 'x' }, 'proposals vote': { id: 'p', choice: 'for' }, 'proposals file': { universe: '%x', kind: 'ACTION', title: 'x', tags: ['x'] }, 'look layouts check': { document: '{}', in: '%x', online: true },
  'universes territory set': { universe: '%x', circle: '48.85,2.35', radius: '500', name: 'Place' }, 'explore area': { cells: ['851fb463fffffff'] },
  'explore search': { words: 'jazz', near: 'Paris', when: 'tonight', kinds: ['posts', 'events'] }, 'explore random': { where: '%x#y', when: '7d' },
  'messages reply-thread': { messageId: 'm', text: 'x' }, 'messages react': { messageId: 'm', emoji: '👍' }, 'messages delete': { messageId: 'm', channel: '%x&general' }, 'messages unreact': { messageId: 'm', emoji: '👍' }, 'map places search': { query: 'x', bounds: '48.8,2.2,48.9,2.4' }, 'governance pin': { universe: '%x', channels: ['%x&a'] },
  'drafts schedule': { draftId: 'd', at: '2026-11-10T08:00:00Z' }, 'videos chapters set': { postId: 'p', chapters: '0=Intro' }, 'look appearance palette': { media: 'u' }, 'universes tags conventions': { universe: '%x', tags: ['x'] }, 'universes tags view': { universe: '%x#y' }, 'discussions place set': { discussion: 'd', point: '48.85,2.35', name: 'x' },
  'map presence start': { point: '48.85,2.35', duration: 'ONE_HOUR', connections: true }, 'map presence update': { point: '48.85,2.35' }, 'map presence audience': { connections: true },
  'map live-share in': { group: 'g' }, 'map live-share start': { group: 'g', minutes: 60 }, 'map live-share send': { shareId: 's', positions: '48.85,2.35' },
  'map locatable on': { universe: '%x', point: '48.85,2.35', activity: 'x', minutes: 60 }, 'map locatable move': { universe: '%x', point: '48.85,2.35' },
  'messages meetups answer': { messageId: 'm', answer: 'ACCEPTED', group: 'g' }, 'messages meetups change': { messageId: 'm', group: 'g', at: '2026-11-12T18:00:00Z', point: '48.85,2.35', placeName: 'x' }, 'messages meetups cancel': { messageId: 'm', group: 'g' },
  'posts place': { postId: 'p', point: '48.85,2.35' }, 'routes create': { name: 'x', mode: 'FOOT', points: '48.85,2.35;48.86,2.36' }, 'routes edit': { id: 'r', name: 'x', mode: 'FOOT', points: '48.85,2.35;48.86,2.36' },
  'routes privacy-zones set': { zones: '48.85,2.35,500' }, 'routes plan': { mode: 'FOOT', points: '48.85,2.35;48.86,2.36' }, 'posts subtitles correct': { postId: 'p', file: '[{"startMs":0,"endMs":1,"text":"x"}]' }, 'posts mask': { postId: 'p', imageId: 'i', area: ['0.1,0.2,0.3,0.3'] },
};

describe('every command', () => {
  it('sends only documents native-sulfur takes, or answers NOT_AVAILABLE', async () => {
    const sent: { command: string; doc: string; errors: string[] }[] = [];
    const notAvailable = new Set<string>();
    let current = '';
    const h = harness({
      env: { BREAKROCKS_SULFUR_URL: 'https://api.test' },
      fetch: async (url, init) => {
        if (String(url) !== 'https://api.test/graphql') return new Response('{}', { status: 404 });
        const { query, variables } = JSON.parse(String(init!.body));
        const errors = serverProblems(query);
        sent.push({ command: current, doc: query, errors });
        if (errors.length) return new Response(JSON.stringify({ data: null, errors: [{ message: errors[0], extensions: { code: 'BAD_REQUEST', reason: 'INVALID' } }] }), { status: 200 });
        const answer = await run({ schema: server, document: parse(query), variableValues: variables, fieldResolver, typeResolver: typeResolver as never });
        return new Response(JSON.stringify(answer), { status: 200 });
      },
    });
    const ctx = new Context(h.io, { ...NO_FLAGS, yes: true, env: 'dev' });
    sulfurSession(ctx.io, 'agent', { env: ctx.profile().env });
    const skipped = new Set(['mcp', 'batch', 'operator register', 'operator renew', 'operator recover', 'operator recovery-key set', 'operator delete', 'operator login', 'agents login', 'me session', 'login', 'logout', 'update']);
    let ran = 0;
    const operatorOnly = (name: string) => name.startsWith('operator plan ');
    for (const c of commands()) {
      if (skipped.has(c.name) || operatorOnly(c.name)) continue;
      current = c.name;
      const input = SAMPLES[c.name] ?? Object.fromEntries(Object.entries(c.input.properties).filter(([k]) => (c.input.required ?? []).includes(k)).map(([k, v]) => [k, sample(v, k)]));
      // A discussion named by one of --channel, --group or --with (DiscussionRefInput).
      if (!SAMPLES[c.name] && ['channel', 'group', 'with'].every((k) => k in c.input.properties) && !['channel', 'group', 'with'].some((k) => k in input)) input.channel = '%x&general';
      try { await execute(ctx, c, input); } catch (e) { if ((e as { code?: string }).code === 'NOT_AVAILABLE') notAvailable.add(c.name); /* local checks (files, inputs) may stop a command */ }
      ran++;
    }
    // An agent operator: its plan paid by card (the profile of an operator only).
    ctx.saveProfile({ env: 'dev', kind: 'operator', operatorId: 'eu-op' });
    sulfurSession(ctx.io, 'operator', { env: ctx.profile().env });
    for (const c of commands().filter((x) => operatorOnly(x.name))) {
      current = c.name;
      const input = Object.fromEntries(Object.entries(c.input.properties).filter(([k]) => (c.input.required ?? []).includes(k)).map(([k, v]) => [k, sample(v, k)]));
      try { await execute(ctx, c, { ...input, ...(c.name === 'operator plan start' ? { open: false } : {}) }); } catch { /* local checks may stop a command */ }
      ran++;
    }
    // A human: its own whoami, capabilities and logout --everywhere (endAllSessions).
    ctx.saveProfile({ env: 'dev', kind: 'human', accountId: 'eu-human' });
    sulfurSession(ctx.io, 'human', { accountId: 'eu-human', env: ctx.profile().env });
    for (const [name, input] of [['whoami', {}], ['me capabilities', { universe: '%paris' }], ['usage', {}], ['logout', { everywhere: true }]] as const) {
      current = `${name} (human)`;
      await execute(ctx, commands().find((c) => c.name === name)!, input);
    }
    expect(sent.filter((s) => s.command.endsWith('(human)')).map((s) => s.doc)).toEqual(expect.arrayContaining([expect.stringContaining('endAllSessions')]));
    const invalid = sent.filter((s) => s.errors.length).map((s) => `${s.command}: ${s.errors[0]}`);
    expect(invalid).toEqual([]);
    // No operation, nor field selected, that the contract marks @deprecated (migration.md: the clients move first).
    const deprecated = (GENERATED.deprecated ?? []).filter((d) => /^(Query|Mutation)\./.test(d)).map((d) => d.split('.')[1]);
    const calling = sent.map((s) => ({ command: s.command, op: /^\w+[^{]*\{\s*(\w+)/.exec(s.doc)?.[1] ?? '' })).filter((s) => deprecated.includes(s.op)).map((s) => `${s.command}: ${s.op}`);
    expect([...new Set(calling)]).toEqual([]);
    expect(ran).toBeGreaterThan(150);
    // Those that read a local file first (a document, a GPX file, an image); on native-sulfur, the e-mail change (its auth
    // routes) and the messages named with their discussion (--discussion).
    const quiet = new Set(['agents attest', 'wallet balance', 'look themes typefaces', 'look themes publish', 'map boundary', 'playlists add-doc', 'routes gpx import', 'me password', 'experiences check', 'experiences import', 'experiences prefill build', 'experiences prefill open', 'me email change', 'me email confirm', 'messages vote', 'messages unvote', 'messages react', 'messages unreact', 'messages thread', 'messages reply-thread', 'memes create', 'share']);
    const silent = commands().filter((c) => !skipped.has(c.name) && !quiet.has(c.name) && !notAvailable.has(c.name) && !c.offline && !sent.some((s) => s.command === c.name)).map((c) => c.name);
    expect(silent).toEqual([]);
    expect(sent.length).toBeGreaterThan(150);
    // Every command run once (670 and more): beyond the default 5 seconds on a loaded machine.
  }, 30_000);
});
