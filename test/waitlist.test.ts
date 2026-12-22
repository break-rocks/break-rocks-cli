// The registration waiting list (specs v218.0.0, contracts/auth.md § The registration waiting list): a sign-up held by
// `/auth/complete`, the entry read in the client configuration, every answer of the entry and of the completion, in a
// script and in a terminal, against a fake platform.
import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { harness, last } from './helpers.js';
import { Context, NO_FLAGS } from '../src/context.js';

const CELL = 'https://server.test';
const CONFIG = 'https://id.dev.break.rocks/client/cells.json';
const ENTRY = 'https://list.test/entry';
const TICKET = 'admission-ticket-secret';
const GRANT = 'grant-secret';
const CODE = 'ac-1-0123456789abcdefghij';
const EMAIL = 'new@example.com';
const QUERY = 'mutation($t:String!,$p:String){admitRegistration(admissionTicket:$t,priorityInvitation:$p){grant kind}}';
const sha = (text: string, as: 'hex' | 'base64url') => createHash('sha256').update(text).digest(as);
const token = `${Buffer.from('{}').toString('base64url')}.${Buffer.from('{"sub":"eu-1","cel":"eu"}').toString('base64url')}.sig`;

type Reply = { status?: number; body: unknown } | 'lost';
const reply = (body: unknown, status = 200): Reply => ({ status, body });
const refusal = (reason: string, code = 'REFUSED', errorInfo?: unknown) => reply({ errors: [{ message: reason, extensions: { code, reason, ...(errorInfo ? { errorInfo } : {}) } }] });
const granted = (kind = 'now') => reply({ data: { admitRegistration: { grant: GRANT, kind } } });
const config = (extra: Record<string, unknown> = { waitlist: ENTRY }) => reply({ schema: 1, environment: 'dev', default: 'eu', otpRing: ['eu'], cells: {}, somethingNew: { a: [1] }, ...extra });

type Call = { url: string; method: string; raw: string; body: Record<string, unknown>; headers: Record<string, string> };

/** The platform: each list is answered in turn, its last answer again and again. */
function setup(o: { configs?: Reply[]; entry?: Reply[]; completions?: Reply[]; held?: unknown; answers?: string[]; interactive?: boolean; env?: Record<string, string> } = {}) {
  const calls: Call[] = [];
  const next = (list: Reply[]): Response => {
    const r = list.length > 1 ? list.shift()! : list[0];
    if (r === 'lost') throw new TypeError('fetch failed');
    return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), { status: r.status });
  };
  const configs = o.configs ?? [config()], entry = o.entry ?? [granted()], completions = o.completions ?? [reply({ code: CODE })];
  let challenge = '';
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input), raw = String(init?.body ?? '');
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const form = headers['content-type']?.includes('urlencoded');
    const body = (form ? Object.fromEntries(new URLSearchParams(raw)) : JSON.parse(raw || '{}')) as Record<string, unknown>;
    calls.push({ url, method: init?.method ?? 'GET', raw, body, headers });
    if (url === CONFIG || url === o.env?.BREAKROCKS_CELLS_URL) return next(configs);
    if (url === ENTRY) return next(entry);
    switch (url) {
      case `${CELL}/auth/email/start`: return Response.json({ otpCell: 'eu', flowId: 'flow-1' });
      case `${CELL}/auth/email/verify`: return Response.json({ ticket: 'pt-1', cell: 'eu' });
      case `${CELL}/auth/complete`:
        challenge = String(body.codeChallenge);
        return body.grant ? next(completions) : Response.json(o.held ?? { status: 'GRANT_REQUIRED', admissionTicket: TICKET, flowId: 'flow-1' });
      case `${CELL}/oauth/token`: return body.code === CODE && sha(String(body.code_verifier), 'base64url') === challenge ? Response.json({ access_token: token, refresh_token: 'rt-1', expires_in: 900, session_kind: 'untrusted' }) : Response.json({ error: 'invalid_grant' }, { status: 400 });
      case `${CELL}/graphql`: return Response.json({ data: { me: { id: 'eu-1', card: { handle: 'new' } } } });
      default: throw new Error(`unexpected address ${url}`);
    }
  }) as typeof globalThis.fetch;
  const interactive = o.interactive ?? !!o.answers;
  const h = harness({ fetch, env: { BREAKROCKS_CELL_URL: CELL, ...o.env }, interactive, answers: ['12345678', ...(o.answers ?? [])] });
  const legal = ['--birth-date', '1990-04-27', '--country', 'FR'];
  /** The whole sign-up: one run in a terminal, two in a script. */
  const signUp = async (...flags: string[]) => {
    const first = await h.run('--env', 'dev', 'login', '--email', EMAIL, '--sign-up', ...legal, ...flags);
    return interactive ? first : h.run('login', '--email', EMAIL, '--code', '12345678', ...legal, ...flags);
  };
  const to = (url: string) => calls.filter((c) => c.url === url);
  const signedIn = () => existsSync(join(h.dir, 'config', 'sessions', 'default.session.json'));
  return { h, calls, to, signUp, signedIn, completions: () => to(`${CELL}/auth/complete`).filter((c) => c.body.grant) };
}
type Failure = { error: { code: string; message: string; source: string; reason?: string; errorInfo?: Record<string, unknown> } };
const failure = (s: ReturnType<typeof setup>) => last<Failure>(s.h).error;
const filesOf = (dir: string) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => readFileSync(join(e.parentPath, e.name), 'utf8')).join('\n');

/** Nothing secret written nor printed, no account claimed, the list claimed only when [onList]. */
function expectHeldBack(s: ReturnType<typeof setup>, onList = false) {
  expect(s.signedIn()).toBe(false);
  expect(s.h.all()).not.toMatch(/admission-ticket-secret|grant-secret/);
  expect(filesOf(s.h.dir)).not.toMatch(/admission-ticket-secret|grant-secret/);
  const { message } = failure(s);
  expect(message).not.toMatch(/ticket|grant|\bcells?\b/i);
  expect(message.includes('you are on the waiting list') && !message.includes('Nothing confirms')).toBe(onList);
}

describe('a sign-up held, then admitted', () => {
  for (const kind of ['now', 'turn']) it(`goes on unnoticed with the grant (${kind})`, async () => {
    const s = setup({ entry: [granted(kind)] });
    expect(await s.signUp('--json')).toBe(0);
    expect(last(s.h)).toMatchObject({ accountId: 'eu-1', handle: 'new', session: { method: 'email' } });
    expect(s.h.all()).not.toMatch(/waiting list|secret/);
    expect(filesOf(s.h.dir)).not.toMatch(/admission-ticket-secret|grant-secret/);
    // The entry: the exact body and its hash, no credentials.
    const [asked] = s.to(ENTRY);
    expect(asked.raw).toBe(JSON.stringify({ query: QUERY, variables: { t: TICKET, p: null } }));
    expect(asked.headers).toMatchObject({ 'content-type': 'application/json', 'x-amz-content-sha256': sha(asked.raw, 'hex') });
    expect(asked.headers).not.toHaveProperty('x-authorization');
    expect(asked.headers).not.toHaveProperty('authorization');
    // The completion: the same flow and verifier, nothing of the first one's proof nor legal check.
    const verifier = s.to(`${CELL}/auth/email/verify`)[0].body.verifier;
    expect(s.completions()).toHaveLength(1);
    expect(s.completions()[0].body).toEqual({ flowId: 'flow-1', grant: GRANT, verifier, clientId: 'cli', codeChallenge: expect.stringMatching(/^[\w-]{43}$/), locale: 'en' });
  });

  it('never asks the list for a sign-in', async () => {
    const s = setup();
    expect(await s.h.run('--env', 'dev', 'login', '--email', EMAIL, '--json')).toBe(0);
    expect(await s.h.run('login', '--email', EMAIL, '--code', '12345678', '--json')).toBe(3);
    expect(failure(s).code).toBe('SIGN_IN_FAILED');
    expect(s.to(CONFIG)).toEqual([]);
    expect(s.to(ENTRY)).toEqual([]);
  });

  it('an AI agent registers nobody: refused before any request', async () => {
    const key = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    const variables = setup({ env: { BREAKROCKS_OPERATOR_ID: 'eu-op', BREAKROCKS_AGENT_ID: 'ag', BREAKROCKS_AGENT_KEY: key } });
    expect(await variables.signUp('--json')).toBe(2);
    expect(failure(variables).code).toBe('PROFILE_HOLDS_HUMAN');
    expect(variables.calls).toEqual([]);
    for (const kind of ['agent', 'operator'] as const) {
      const s = setup();
      new Context(s.h.io, NO_FLAGS).saveProfile({ env: 'dev', kind });
      expect(await s.signUp('--json')).toBe(2);
      expect(failure(s).code).toBe('PROFILE_HOLDS_AGENT_ACCOUNT');
      expect(s.calls).toEqual([]);
    }
  });

  it('a held answer without its ticket is a failure, not a place on the list', async () => {
    const s = setup({ held: { status: 'GRANT_REQUIRED', flowId: 'flow-1' } });
    expect(await s.signUp('--json')).toBe(3);
    expect(failure(s).code).toBe('SIGN_UP_FAILED');
    expect(s.to(ENTRY)).toEqual([]);
    expectHeldBack(s);
  });
});

describe('the entry in the client configuration', () => {
  it('absent: registrations are full for now, never on the list', async () => {
    const s = setup({ configs: [config({})] });
    expect(await s.signUp('--json')).toBe(1);
    expect(failure(s)).toMatchObject({ code: 'REGISTRATIONS_FULL', source: 'platform', message: expect.stringContaining('full for now: try again later') });
    expect(s.to(ENTRY)).toEqual([]);
    expectHeldBack(s);
  });

  it('BREAKROCKS_CELLS_URL replaces the address of the file', async () => {
    const s = setup({ env: { BREAKROCKS_CELLS_URL: 'https://sandbox.test/map.json' } });
    expect(await s.signUp('--json')).toBe(0);
    expect(s.to(CONFIG)).toEqual([]);
    expect(s.to('https://sandbox.test/map.json')).toHaveLength(1);
  });

  for (const [what, answer, reason] of [
    ['unreachable', 'lost', 'NETWORK_ERROR'],
    ['an error', reply('no', 503), 'CLIENT_CONFIG_UNAVAILABLE'],
    ['not JSON', reply('<html>'), 'CLIENT_CONFIG_INVALID'],
    ['no schema', reply({}), 'CLIENT_CONFIG_INVALID'],
    ['a later schema', config({ schema: 2, waitlist: ENTRY }), 'CLIENT_CONFIG_UNSUPPORTED'],
    ['an entry without https', config({ waitlist: 'http://list.test/entry' }), 'CLIENT_CONFIG_INVALID'],
    ['an entry that is no address', config({ waitlist: 7 }), 'CLIENT_CONFIG_INVALID'],
  ] as [string, Reply, string][]) it(`${what}: WAITLIST_UNCONFIRMED (${reason}), exit 3, the ticket sent nowhere`, async () => {
    const s = setup({ configs: [answer] });
    expect(await s.signUp('--json')).toBe(3);
    expect(failure(s)).toMatchObject({ code: 'WAITLIST_UNCONFIRMED', reason });
    expect(s.calls.filter((c) => c.raw.includes(TICKET))).toEqual([]);
    expectHeldBack(s);
  });
});

describe('the answers of the waiting list', () => {
  for (const [info, says, never, details] of [
    [{ position: 2501, estimatedDays: 3 }, 'full for today: you are on the waiting list, at position 2,501. Your turn is estimated in 3 days.', 'paused', { position: 2501, estimatedDays: 3 }],
    [{ position: 1, estimatedDays: 1 }, 'at position 1. Your turn is estimated in 1 day.', 'paused', { position: 1, estimatedDays: 1 }],
    [{ position: 1, estimatedDays: 0 }, 'Your turn is estimated within a day.', 'paused', { position: 1, estimatedDays: 0 }],
    [{ position: 9, estimatedDays: null }, 'at position 9. An email comes at your turn', 'estimated', { position: 9, estimatedDays: null }],
    [{ position: 4, estimatedDays: 2, paused: true }, 'Registrations are paused for now: you are on the waiting list, at position 4. An email', 'estimated', { position: 4, estimatedDays: null, paused: true }],
    [undefined, 'you are on the waiting list. An email comes at your turn', 'position', { position: null, estimatedDays: null }],
  ] as [unknown, string, string, Record<string, unknown>][]) it(`REGISTRATION_WAITING ${JSON.stringify(info)}`, async () => {
    const s = setup({ entry: [refusal('REGISTRATION_WAITING', 'REFUSED', info)] });
    expect(await s.signUp('--json')).toBe(1);
    expect(failure(s)).toMatchObject({ code: 'REGISTRATION_WAITING', kind: 'REFUSED', source: 'platform' });
    expect(failure(s).errorInfo).toEqual(details);
    expect(failure(s).message).toContain(says);
    expect(failure(s).message).not.toContain(never);
    expect(s.completions()).toEqual([]);
    expectHeldBack(s, true);
  });

  it('is written on stderr without --json', async () => {
    const s = setup({ entry: [refusal('REGISTRATION_WAITING', 'REFUSED', { position: 12, estimatedDays: 2 })] });
    expect(await s.signUp()).toBe(1);
    expect(s.h.errors.at(-1)).toContain('REGISTRATION_WAITING: Registrations are full for today: you are on the waiting list, at position 12.');
    expect(s.h.all()).not.toMatch(/secret/);
  });

  it('ADMISSION_TICKET_INVALID: the address is verified again', async () => {
    const s = setup({ entry: [refusal('ADMISSION_TICKET_INVALID')] });
    expect(await s.signUp('--json')).toBe(1);
    expect(failure(s)).toMatchObject({ code: 'EMAIL_VERIFICATION_EXPIRED', reason: 'ADMISSION_TICKET_INVALID', message: expect.stringContaining('sign up again for a new code') });
    expectHeldBack(s);
  });

  it('TOO_MANY_REQUESTS, a short delay: waited once, the same ticket sent again', async () => {
    const throttled = refusal('TOO_MANY_REQUESTS', 'THROTTLED', { retryAfterSeconds: 20 });
    const s = setup({ entry: [throttled, granted()] });
    expect(await s.signUp('--json')).toBe(0);
    expect(s.h.slept).toEqual([20_000]);
    expect(s.to(ENTRY).map((c) => c.raw.includes(TICKET))).toEqual([true, true]);
    const still = setup({ entry: [throttled] });
    expect(await still.signUp('--json')).toBe(1);
    expect(still.to(ENTRY)).toHaveLength(2);
    expect(failure(still)).toMatchObject({ code: 'TOO_MANY_REQUESTS', errorInfo: { retryAfterSeconds: 20 } });
    expectHeldBack(still);
  });

  it('TOO_MANY_REQUESTS, a longer delay: told in a script, offered in a terminal, not beyond the life of the ticket', async () => {
    const longer = refusal('TOO_MANY_REQUESTS', 'THROTTLED', { retryAfterSeconds: 300 });
    const script = setup({ entry: [longer] });
    expect(await script.signUp('--json')).toBe(1);
    expect(script.h.slept).toEqual([]);
    expect(failure(script).message).toContain('not on the waiting list yet. Sign up again in 300 s');
    expectHeldBack(script);
    const terminal = setup({ entry: [longer, granted()], answers: ['y'] });
    expect(await terminal.signUp('--json')).toBe(0);
    expect(terminal.h.slept).toEqual([300_000]);
    const refused = setup({ entry: [longer], answers: ['n'] });
    expect(await refused.signUp('--json')).toBe(1);
    expect(refused.to(ENTRY)).toHaveLength(1);
    const late = setup({ entry: [refusal('TOO_MANY_REQUESTS', 'THROTTLED', { retryAfterSeconds: 600 })], answers: ['y'] });
    expect(await late.signUp('--json')).toBe(1);
    expect(late.to(ENTRY)).toHaveLength(1);
    expect(failure(late).code).toBe('TOO_MANY_REQUESTS');
  });

  it('HTTP 429 without a body of the contract: throttled too', async () => {
    const s = setup({ entry: [reply('slow down', 429)] });
    expect(await s.signUp('--json')).toBe(1);
    expect(failure(s)).toMatchObject({ code: 'TOO_MANY_REQUESTS', errorInfo: { retryAfterSeconds: 60 } });
    expectHeldBack(s);
  });

  for (const [what, answer, reason] of [
    ['INTERNAL', refusal('INTERNAL', 'INTERNAL'), 'INTERNAL'],
    ['UNAVAILABLE', refusal('UNAVAILABLE', 'UNAVAILABLE'), 'UNAVAILABLE'],
    ['REGISTRATION_TURN_ENDED', refusal('REGISTRATION_TURN_ENDED'), 'REGISTRATION_TURN_ENDED'],
    ['no answer', 'lost', 'NETWORK_ERROR'],
    ['HTTP 502', reply('bad gateway', 502), 'HTTP_502'],
    ['an answer without a grant', reply({ data: { admitRegistration: null } }), 'UNEXPECTED_ANSWER'],
    ['an error without a code', reply({ errors: [{ message: 'x' }] }), 'UNEXPECTED_ANSWER'],
  ] as [string, Reply, string][]) it(`${what}: not known to be on the list, exit 3`, async () => {
    const s = setup({ entry: [answer] });
    expect(await s.signUp('--json')).toBe(3);
    expect(s.to(ENTRY)).toHaveLength(1);
    expect(failure(s)).toMatchObject({ code: 'WAITLIST_UNCONFIRMED', reason, message: expect.stringContaining('Nothing confirms that you are on the waiting list') });
    expectHeldBack(s);
  });

  it('offers a person to try again: the same ticket, then the true answer', async () => {
    const s = setup({ entry: ['lost', refusal('INTERNAL', 'INTERNAL'), refusal('ADMISSION_TICKET_INVALID')], answers: ['y', 'yes'] });
    expect(await s.signUp('--json')).toBe(1);
    expect(s.to(ENTRY)).toHaveLength(3);
    expect(s.to(CONFIG)).toHaveLength(1);
    expect(failure(s).code).toBe('EMAIL_VERIFICATION_EXPIRED');
    const no = setup({ entry: ['lost'], answers: ['n'] });
    expect(await no.signUp('--json')).toBe(3);
    expect(no.to(ENTRY)).toHaveLength(1);
    expect(failure(no).code).toBe('WAITLIST_UNCONFIRMED');
  });
});

describe('the completion with the grant', () => {
  for (const [platform, code, says] of [
    ['GRANT_INVALID', 'EMAIL_VERIFICATION_EXPIRED', 'sign up again for a new code'],
    ['TICKET_INVALID', 'EMAIL_VERIFICATION_EXPIRED', 'sign up again for a new code'],
    ['SIGN_IN_METHOD_NOT_LINKED', 'SIGN_IN_METHOD_NOT_LINKED', 'got an account meanwhile: sign in with it'],
    ['PLATFORM_RULES_NOT_ACCEPTED', 'PLATFORM_RULES_NOT_ACCEPTED', 'PLATFORM_RULES_NOT_ACCEPTED'],
    ['CELL_CLOSED_TO_NEW_ACCOUNTS', 'CELL_CLOSED_TO_NEW_ACCOUNTS', "This isn't available yet."],
  ]) it(`${platform}: ${code}, exit 1, not tried again`, async () => {
    const s = setup({ completions: [reply({ error: platform }, 400)], answers: ['y'] });
    expect(await s.signUp('--json')).toBe(1);
    expect(failure(s)).toMatchObject({ code, source: 'platform', message: expect.stringContaining(says) });
    expect(s.completions()).toHaveLength(1);
    expectHeldBack(s);
  });

  for (const [what, answer, reason] of [['no answer', 'lost', 'NETWORK_ERROR'], ['a failure', reply({ error: 'INTERNAL' }, 500), 'INTERNAL'], ['a failure without a code', reply('', 502), 'SERVER_ERROR']] as [string, Reply, string][]) it(`${what}: SIGN_UP_UNCONFIRMED in a script, the same request again in a terminal`, async () => {
    const s = setup({ completions: [answer] });
    expect(await s.signUp('--json')).toBe(3);
    expect(s.completions()).toHaveLength(1);
    expect(failure(s)).toMatchObject({ code: 'SIGN_UP_UNCONFIRMED', reason, message: expect.stringContaining('Nothing confirms that your account was created') });
    expectHeldBack(s);
    const again = setup({ completions: [answer, reply({ code: CODE })], answers: ['y'] });
    expect(await again.signUp('--json')).toBe(0);
    const [a, b] = again.completions();
    expect(b.raw).toBe(a.raw);
    expect(again.to(ENTRY)).toHaveLength(1);
    expect(last(again.h)).toMatchObject({ accountId: 'eu-1' });
  });
});
