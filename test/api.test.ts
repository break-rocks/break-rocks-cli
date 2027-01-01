// The GraphQL documents of the CLI against the schema the server serves (schema/api/server.graphql): every operation's
// document with its selection is valid, and every command sends only documents that schema takes (a fake API validates
// them with graphql-js), or answers NOT_AVAILABLE before anything is sent.
import { execute as run, parse } from 'graphql';
import { describe, expect, it } from 'vitest';
import { documentOf, operation, selection } from '../src/api/graphql.js';
import { SERVER as SCHEMA } from '../src/api/schema.generated.js';
import { Context, NO_FLAGS } from '../src/context.js';
import { commands, execute } from '../src/registry.js';
import { harness, apiSession } from './helpers.js';
import { fieldResolver, sampleInput, server, serverProblems, typeResolver } from './samples.js';

describe('the schema the server serves', () => {
  it('gives each operation a valid document and selection', () => {
    const invalid: string[] = [];
    for (const kind of ['query', 'mutation'] as const) for (const name of Object.keys(SCHEMA[kind])) {
      const op = operation(kind, name);
      const errors = serverProblems(documentOf(op, Object.keys(op.args)));
      if (errors.length) invalid.push(`${name}: ${errors[0]}`);
    }
    expect(invalid).toEqual([]);
    expect(Object.keys(SCHEMA.query).length).toBeGreaterThan(100);
    expect(selection('Post', 1)).toContain('author {');
  });
});

describe('every command', () => {
  it('sends only documents the server takes, or answers NOT_AVAILABLE', async () => {
    const sent: { command: string; doc: string; errors: string[] }[] = [];
    const notAvailable = new Set<string>();
    let current = '';
    const h = harness({
      env: { BREAKROCKS_CELL_URL: 'https://api.test' },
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
    apiSession(ctx.io, 'agent', { env: ctx.profile().env });
    const skipped = new Set(['mcp', 'batch', 'operator register', 'operator renew', 'operator recover', 'operator recovery-key set', 'operator delete', 'operator login', 'agents login', 'me session', 'login', 'logout', 'update']);
    let ran = 0;
    const operatorOnly = (name: string) => name.startsWith('operator plan ');
    for (const c of commands()) {
      if (skipped.has(c.name) || operatorOnly(c.name)) continue;
      current = c.name;
      const input = sampleInput(c);
      try { await execute(ctx, c, input); } catch (e) { if ((e as { code?: string }).code === 'NOT_AVAILABLE') notAvailable.add(c.name); /* local checks (files, inputs) may stop a command */ }
      ran++;
    }
    // An agent operator: its plan paid by card (the profile of an operator only).
    ctx.saveProfile({ env: 'dev', kind: 'operator', operatorId: 'eu-op' });
    apiSession(ctx.io, 'operator', { env: ctx.profile().env });
    for (const c of commands().filter((x) => operatorOnly(x.name))) {
      current = c.name;
      const input = sampleInput(c);
      try { await execute(ctx, c, { ...input, ...(c.name === 'operator plan start' ? { open: false } : {}) }); } catch { /* best-effort: a local check may stop a command; what is sent is checked below */ }
      ran++;
    }
    // A human: its own whoami, capabilities and logout --everywhere (endAllSessions).
    ctx.saveProfile({ env: 'dev', kind: 'human', accountId: 'eu-human' });
    apiSession(ctx.io, 'human', { accountId: 'eu-human', env: ctx.profile().env });
    for (const [name, input] of [['whoami', {}], ['me capabilities', { universe: '%paris' }], ['usage', {}], ['logout', { everywhere: true }]] as const) {
      current = `${name} (human)`;
      await execute(ctx, commands().find((c) => c.name === name)!, input);
    }
    expect(sent.filter((s) => s.command.endsWith('(human)')).map((s) => s.doc)).toEqual(expect.arrayContaining([expect.stringContaining('endAllSessions')]));
    const invalid = sent.filter((s) => s.errors.length).map((s) => `${s.command}: ${s.errors[0]}`);
    expect(invalid).toEqual([]);
    // No operation, nor field selected, that the server marks @deprecated.
    const deprecated = (SCHEMA.deprecated ?? []).filter((d) => /^(Query|Mutation)\./.test(d)).map((d) => d.split('.')[1]);
    const calling = sent.map((s) => ({ command: s.command, op: /^\w+[^{]*\{\s*(\w+)/.exec(s.doc)?.[1] ?? '' })).filter((s) => deprecated.includes(s.op)).map((s) => `${s.command}: ${s.op}`);
    expect([...new Set(calling)]).toEqual([]);
    expect(ran).toBeGreaterThan(150);
    // Those that read a local file first (a document, a GPX file, an image); on the server, the e-mail change (its auth
    // routes).
    const quiet = new Set(['agents attest', 'wallet balance', 'look themes typefaces', 'look themes publish', 'map boundary', 'playlists add-doc', 'routes gpx import', 'me password', 'experiences check', 'experiences import', 'experiences visit build', 'experiences prefill build', 'experiences prefill open', 'me email change', 'me email confirm', 'memes create', 'share']);
    const silent = commands().filter((c) => !skipped.has(c.name) && !quiet.has(c.name) && !notAvailable.has(c.name) && !c.offline && !sent.some((s) => s.command === c.name)).map((c) => c.name);
    expect(silent).toEqual([]);
    expect(sent.length).toBeGreaterThan(150);
    // Every command run once (670 and more): beyond the default 5 seconds on a loaded machine.
  }, 30_000);
});
