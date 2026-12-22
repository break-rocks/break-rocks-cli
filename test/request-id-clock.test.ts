// The ids made now dated on the server's clock (src/ids.ts): the offset learnt from the Date header of the answers of the
// API and of its auth routes, kept from 30 s, the order of the ids, and a write refused CLOCK_SKEW sent once more.
import { beforeEach, describe, expect, it } from 'vitest';
import { Context, NO_FLAGS } from '../src/context.js';
import { newId, observeServerDate, resetIdClock, serverClockOffset, uuidv7 } from '../src/ids.js';
import { saveApiSession, type ApiSession } from '../src/api/session.js';
import { harness, last } from './helpers.js';

const at = (id: string) => parseInt(id.replace(/-/g, '').slice(0, 12), 16);
const httpDate = (ms: number) => new Date(ms).toUTCString();
const T0 = Date.parse('2026-10-23T10:00:00.000Z');
const clock = (now: number) => ({ now: () => now });

describe('the generator', () => {
  beforeEach(() => resetIdClock());

  it('keeps the machine clock when the server is on time', () => {
    expect(observeServerDate(httpDate(T0 + 5_000), T0)).toBe(false);
    expect(serverClockOffset()).toBe(0);
    expect(at(newId(clock(T0)))).toBe(T0);
  });

  it('dates on the server clock when it is 74 s ahead of the machine', () => {
    expect(observeServerDate(httpDate(T0 + 74_000), T0)).toBe(true);
    expect(at(newId(clock(T0)))).toBe(T0 + 74_000);
  });

  it('dates on the server clock when it is 120 s behind the machine', () => {
    observeServerDate(httpDate(T0 - 120_000), T0);
    expect(at(newId(clock(T0)))).toBe(T0 - 120_000);
  });

  it('goes back to the machine clock under 30 s, restarting the sequence', () => {
    observeServerDate(httpDate(T0 + 74_000), T0);
    expect(at(newId(clock(T0)))).toBe(T0 + 74_000);
    expect(observeServerDate(httpDate(T0 + 1_000 + 29_000), T0 + 1_000)).toBe(true);
    expect(serverClockOffset()).toBe(0);
    expect(at(newId(clock(T0 + 1_000)))).toBe(T0 + 1_000);
  });

  it('keeps an explicit time as is', () => {
    observeServerDate(httpDate(T0 + 74_000), T0);
    expect(at(uuidv7(T0 - 3_600_000))).toBe(T0 - 3_600_000);
    expect(uuidv7(T0)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('keeps the order within a millisecond and never goes back by less than 30 s', () => {
    const ids = Array.from({ length: 5000 }, () => newId(clock(T0)));
    expect([...ids].sort()).toEqual(ids);
    expect(new Set(ids).size).toBe(ids.length);
    const later = newId(clock(T0 - 5_000));
    expect(later > ids[ids.length - 1]).toBe(true);
    expect(at(later)).toBeGreaterThanOrEqual(T0);
  });

  it('restarts from the server clock when the offset goes back by 30 s or more', () => {
    observeServerDate(httpDate(T0 + 120_000), T0);
    expect(at(newId(clock(T0)))).toBe(T0 + 120_000);
    observeServerDate(httpDate(T0 + 74_000), T0);
    expect(at(newId(clock(T0)))).toBe(T0 + 74_000);
  });
});

const HUMAN: ApiSession = { backend: 'api', env: 'dev', cell: 'eu', accountId: 'eu_a', handle: 'ada', kind: 'untrusted', method: 'email', signedInAt: '2026-10-23T09:00:00.000Z', accessExpiresAt: '2026-10-23T11:00:00.000Z', storage: 'file', access: 'at' } as ApiSession;
type Sent = { query: string; variables: Record<string, unknown> };

/** A cell whose clock is the machine's moved by [skew()], every answer carrying its Date; GraphQL answered by [answer]. */
function cell(skew: () => number, answer: (query: string, n: number) => unknown, session: ApiSession = HUMAN) {
  const sent: Sent[] = [];
  const auth: string[] = [];
  const machine = { now: () => T0 };
  const dated = (res: Response) => { res.headers.set('date', httpDate(machine.now() + skew())); return res; };
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === '/oauth/token') { auth.push(url.pathname); return dated(Response.json({ access_token: 'at2', expires_in: 900 })); }
    if (url.pathname !== '/graphql') return dated(new Response(null, { status: 204 }));
    const body = JSON.parse(String(init?.body)) as Sent;
    sent.push(body);
    if (/^\{ me \{ id card/.test(body.query)) return dated(Response.json({ data: { me: { id: 'eu_a', card: { handle: 'ada' } } } }));
    const data = answer(body.query, sent.length);
    return dated(data instanceof Response ? data : Response.json({ data }));
  }) as typeof globalThis.fetch;
  const h = harness({ fetch, env: { BREAKROCKS_CELL_URL: 'https://server.test' } });
  machine.now = () => h.clock.now;
  const ctx = new Context(h.io, NO_FLAGS);
  ctx.saveProfile({ env: 'dev', kind: 'human' } as never);
  saveApiSession(ctx, session);
  const sends = () => sent.filter((s) => s.query.includes('sendMessage'));
  return { h, sent, auth, sends };
}
const refused = (reason: string) => Response.json({ errors: [{ message: reason, extensions: { code: 'REFUSED', reason } }] });
const ok = { sendMessage: { id: 'eu-1' } };

describe('the offset read from the answers', () => {
  it('reads the Date of an API answer: the next write is dated on the server clock', async () => {
    const { h, sends } = cell(() => 74_000, (q) => (q.includes('sendMessage') ? ok : {}));
    expect(await h.run('messages', 'direct', 'send', 'eu_b', 'first', '--json')).toBe(0);
    expect(at(String(sends()[0].variables.requestId))).toBe(h.clock.now);
    expect(serverClockOffset()).toBe(74_000);
    expect(await h.run('messages', 'direct', 'send', 'eu_b', 'second', '--json')).toBe(0);
    expect(at(String(sends()[1].variables.requestId))).toBe(h.clock.now + 74_000);
  });

  it('reads the Date of a refusal CLOCK_SKEW, then sends once more with a new id, accepted', async () => {
    const { h, sends } = cell(() => 74_000, (q, n) => (q.includes('sendMessage') ? (n === 1 ? refused('CLOCK_SKEW') : ok) : {}));
    expect(await h.run('messages', 'direct', 'send', 'eu_b', 'hello', '--json')).toBe(0);
    expect(sends()).toHaveLength(2);
    const [first, again] = sends().map((s) => String(s.variables.requestId));
    expect(again).not.toBe(first);
    expect(at(first)).toBe(h.clock.now);
    expect(at(again)).toBe(h.clock.now + 74_000);
    expect(h.errors.join('\n')).not.toMatch(/clock|offset/i);
  });

  it('sends a refusal CLOCK_SKEW once when the offset was known already, or the id was given', async () => {
    const known = cell(() => 74_000, (q) => (q.includes('sendMessage') ? refused('CLOCK_SKEW') : {}));
    observeServerDate(httpDate(known.h.clock.now + 74_000), known.h.clock.now);
    expect(await known.h.run('messages', 'direct', 'send', 'eu_b', 'hello', '--json')).toBe(1);
    expect(known.sends()).toHaveLength(1);
    expect(last(known.h)).toMatchObject({ error: { code: 'CLOCK_SKEW' } });
    const given = cell(() => 74_000, (q) => (q.includes('sendMessage') ? refused('CLOCK_SKEW') : {}));
    expect(await given.h.run('messages', 'direct', 'send', 'eu_b', 'hello', '--request-id', '01000000-0000-7000-8000-000000000000', '--json')).toBe(1);
    expect(given.sends()).toHaveLength(1);
  });

  it('leaves another refusal unchanged', async () => {
    const { h, sends } = cell(() => 74_000, (q) => (q.includes('sendMessage') ? refused('NOT_CONNECTED') : {}));
    expect(await h.run('messages', 'direct', 'send', 'eu_b', 'hello', '--json')).toBe(1);
    expect(sends()).toHaveLength(1);
  });

  it('reads the Date of an auth answer (the renewal of the session)', async () => {
    const { h, auth, sends } = cell(() => -120_000, (q) => (q.includes('sendMessage') ? ok : {}), { ...HUMAN, accessExpiresAt: '2026-10-23T09:30:00.000Z', refresh: 'rt' });
    expect(await h.run('messages', 'direct', 'send', 'eu_b', 'hello', '--json')).toBe(0);
    expect(auth).toEqual(['/oauth/token']);
    expect(serverClockOffset()).toBe(-120_000);
    // The id of this send was made before the renewal answered; the next one is dated on the server clock.
    expect(await h.run('messages', 'direct', 'send', 'eu_b', 'again', '--json')).toBe(0);
    expect(at(String(sends()[1].variables.requestId))).toBe(h.clock.now - 120_000);
  });
});
