// The sweep of every command through its command line (test/command-sweep.test.ts): each one run in a fresh
// configuration folder, signed in on dev, against a fake API: one that answers every document with data of its shape
// (success), one that refuses every request (a refusal of the server), and none (bad usage). What a command does
// otherwise is written in test/sweep-exceptions.ts, with the reason, and listed in docs/coverage.md.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execute as runGraphql, parse } from 'graphql';
import { Context, NO_FLAGS } from '../src/context.js';
import type { ProfileKind } from '../src/config.js';
import type { AnyCommand } from '../src/registry.js';
import { kebab, mainType } from '../src/schema.js';
import { apiSession, harness } from './helpers.js';
import { fieldResolver, SAMPLE_FILES, sampleInput, server, typeResolver } from './samples.js';

export { NOT_SWEPT } from './sweep-exceptions.js';

/** The code of the refusal the fake API answers to every request. */
export const TEST_REFUSAL = 'TEST_REFUSED';

/** Who is signed in for [c]: nobody to make an operator's keys, the agent operator for its own commands, a person otherwise. */
export function actorOf(c: AnyCommand): ProfileKind | 'nobody' {
  if (c.name === 'operator keygen') return 'nobody';
  if (c.name.startsWith('operator ')) return 'operator';
  if (c.name.startsWith('agents ') && !['agents local', 'agents import', 'agents forget', 'agents login', 'agents attest'].includes(c.name)) return 'operator';
  return 'human';
}

/**
 * The command line of [c] with [input]: the positionals in order while each one is given, every other property as its
 * option (true: --flag, false: --no-flag, an object or a list: its JSON).
 */
export function argvOf(c: AnyCommand, input: Record<string, unknown>): string[] {
  const argv = [...c.name.split(' ')];
  const left = { ...input };
  for (const name of c.args?.positionals ?? []) {
    if (!(name in left)) break;
    const v = left[name];
    delete left[name];
    if (Array.isArray(v) && mainType(c.input.properties[name]) === 'array') argv.push(...v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))));
    else argv.push(typeof v === 'object' ? JSON.stringify(v) : String(v));
  }
  for (const [k, v] of Object.entries(left)) {
    const flag = `--${kebab(k)}`;
    if (v === true) argv.push(flag);
    else if (v === false) argv.push(`--no-${kebab(k)}`);
    else argv.push(flag, typeof v === 'object' ? JSON.stringify(v) : String(v));
  }
  return argv;
}

export type Outcome = { exit: number; requests: number; error?: { code?: string; source?: string }; answer?: unknown; lines: string[] };
type Answer = (url: string, body: string | undefined) => Promise<Response>;

/** Runs [argv] (with --env dev --json --yes) for [c] signed in as its actor, each request answered by [answer]; [text]: in a terminal with colours instead of --json. */
export async function sweep(c: AnyCommand, argv: string[], answer?: Answer, text = false): Promise<Outcome> {
  let requests = 0;
  const h = harness({
    env: { BREAKROCKS_CELL_URL: 'https://api.test' },
    ...(answer ? { fetch: (async (url: unknown, init?: RequestInit) => { requests++; return answer(String(url), typeof init?.body === 'string' ? init.body : undefined); }) as typeof fetch } : {}),
  });
  h.io.openUrl = async () => false;
  const ctx = new Context(h.io, { ...NO_FLAGS, env: 'dev' });
  for (const [name, content] of Object.entries(SAMPLE_FILES[c.name] ?? {})) writeFileSync(join(h.dir, name), content);
  const kind = actorOf(c);
  if (kind === 'nobody') ctx.saveProfile({ env: 'dev' });
  else {
    ctx.saveProfile(kind === 'operator' ? { env: 'dev', kind: 'operator', operatorId: 'eu-op' } : { env: 'dev', kind: 'human', accountId: 'eu-human' });
    apiSession(h.io, kind, { env: 'dev', ...(kind === 'human' ? { accountId: 'eu-human' } : {}) });
  }
  if (text) h.io.tty = { out: true, err: true };
  const exit = await h.run('--env', 'dev', ...argv, ...(text ? [] : ['--json']), '--yes');
  const last = h.values[h.values.length - 1] as { error?: { code?: string; source?: string } } | undefined;
  return { exit, requests, ...(last && typeof last === 'object' && last.error ? { error: last.error } : {}), answer: last, lines: h.lines };
}

/** The fake API that answers every GraphQL document with data of its shape; any other route: 404. */
export const answering: Answer = (url, body) => answerWith(fieldResolver, url, body);

/** What a stranger writes to act on a terminal: a colour of the CLI itself, the screen erased, a C1 sequence, the direction reversed, the line overwritten. */
export const HOSTILE = 'x\u001b[31m\u001b[2J\u009b1A\u202e\r';
/** The fake API of `answering`, every free text of its answers written by a stranger (the ids, dates and enumerations stay). */
export const hostile: Answer = (url, body) => answerWith((source, args, ctx, info) => {
  const v = fieldResolver(source, args, ctx, info) as unknown;
  const poisoned = (x: unknown): unknown => (x === 'x' ? HOSTILE : Array.isArray(x) ? x.map(poisoned) : x);
  return poisoned(v);
}, url, body);

const answerWith = async (resolver: typeof fieldResolver, url: string, body: string | undefined): Promise<Response> => {
  if (!url.endsWith('/graphql') || !body) return new Response('{}', { status: 404 });
  const { query, variables } = JSON.parse(body) as { query: string; variables?: Record<string, unknown> };
  const result = await runGraphql({ schema: server, document: parse(query), variableValues: variables, fieldResolver: resolver, typeResolver: typeResolver as never });
  return Response.json(result);
};

/** The fake API that refuses every request: a GraphQL error, or a 400 with the reason for the other routes. */
export const refusing: Answer = async (url) => (url.endsWith('/graphql')
  ? Response.json({ errors: [{ message: 'Refused in the test', extensions: { code: 'FORBIDDEN', reason: TEST_REFUSAL } }] })
  : Response.json({ reason: TEST_REFUSAL, message: 'Refused in the test' }, { status: 400 }));

/** The sample command line of [c] (test/samples.ts). */
export const sampleArgv = (c: AnyCommand) => argvOf(c, sampleInput(c));
