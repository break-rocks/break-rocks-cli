// An outage of the platform is no refusal: what was asked may be done, so exit 3, and a payment run again sends the same
// idempotency key (contracts/api/errors.md § Retries; src/api/http.ts graphqlData, src/idempotency.ts).
import { describe, expect, it } from 'vitest';
import { graphqlData } from '../src/api/http.js';
import { operatorsRefusal } from '../src/api/operators.js';
import { apiError, apiSession, harness } from './helpers.js';

const failure = (status: number, kind: string, errorType?: string) => () => Response.json({ data: null, errors: [apiError({ kind, errorType })] }, { status });
const cut = () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"data":')); c.error(new TypeError('terminated')); } }), { status: 200 });
const OUTAGES: [string, () => Response][] = [
  ['503 UNAVAILABLE TIMEOUT', failure(503, 'UNAVAILABLE', 'TIMEOUT')], ['500 INTERNAL', failure(500, 'INTERNAL')], ['200 UNAVAILABLE', failure(200, 'UNAVAILABLE', 'dynamodb')],
  ['200 INTERNAL', failure(200, 'INTERNAL')], ['200 THROTTLED', failure(200, 'THROTTLED', 'RATE')], ['429 THROTTLED', failure(429, 'THROTTLED', 'USAGE_LIMIT')],
  ['502 without a body', () => new Response('', { status: 502 })], ['503 of the edge', () => new Response('<html>', { status: 503 })], ['429 of the edge', () => new Response('', { status: 429 })],
  ['200 empty', () => new Response('')], ['200 not JSON', () => new Response('<html>')], ['200 truncated', () => new Response('{"data": {"sendG')], ['200 without data', () => Response.json({})], ['200 cut on the way', cut],
];
const offer = { currency: 'EUR', ladder: [{ kind: 'AMBER', amount: 200 }], topUps: [], confirmAbove: 10000, messageMax: 150, hideName: false, balance: { currency: 'EUR', amount: 5000 } };

/** The platform answering the reads, and each act by [act]; every request id of an act kept. */
function start(act: () => Response) {
  const ids: unknown[] = [];
  const now = { act };
  const h = harness({ env: { BREAKROCKS_CELL_URL: 'https://api.test' }, fetch: (async (_u, init) => {
    const { query, variables } = JSON.parse(String(init!.body)) as { query: string; variables: Record<string, unknown> };
    if (!query.startsWith('mutation')) return Response.json({ data: { gemOffer: offer, myGemBalance: { currency: 'EUR', amount: 5000, refundableOnWeb: 5000 } } });
    ids.push(variables.requestId);
    return now.act();
  }) as typeof fetch });
  apiSession(h.io, 'human');
  return { h, ids, now };
}

const COMMANDS: [string, string[]][] = [
  ['gems send', ['gems', 'send', '01a166cb-bfff-7237-81a6-fb564222fe97', 'amber', '--yes', '--json']],
  ['gems refund', ['gems', 'refund', '--yes', '--json']],
];
describe.each(COMMANDS)('%s, the platform out', (_name, argv) => {
  it.each(OUTAGES)('%s: exit 3, and the same command sends the same key', async (_what, act) => {
    const { h, ids } = start(act);
    expect(await h.run(...argv)).toBe(3);
    expect(await h.run(...argv)).toBe(3);
    expect(ids.length).toBeGreaterThanOrEqual(2);
    expect(new Set(ids).size).toBe(1);
  });

  it('refused, the key is forgotten: the next run is a new payment', async () => {
    const { h, ids, now } = start(failure(503, 'UNAVAILABLE', 'TIMEOUT'));
    expect(await h.run(...argv)).toBe(3);
    now.act = failure(200, 'REFUSED', 'GEMS_PAUSED');
    expect(await h.run(...argv)).toBe(1);
    expect(await h.run(...argv)).toBe(1);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });
});

it('an outage keeps its code, its kind and its facts', () => {
  const answer = { status: 200, json: { data: null, errors: [apiError({ kind: 'THROTTLED', errorType: 'AUDIENCE_QUOTA', errorInfo: { max: 3 } })] } };
  expect(() => graphqlData(answer)).toThrow(expect.objectContaining({ code: 'AUDIENCE_QUOTA', exit: 3, source: 'platform', details: { kind: 'THROTTLED', errorInfo: { max: 3 }, status: 200 } }));
});

it('a 5xx of an operator route is an outage with its code or not, a 4xx a refusal', () => {
  const of = (status: number, code?: string) => operatorsRefusal({ status, json: code ? { error: { code } } : {}, headers: new Headers() }, 'x').exit;
  expect([of(503, 'UNAVAILABLE'), of(500), of(503, 'PAYMENT_PENDING'), of(409, 'HANDLE_TAKEN')]).toEqual([3, 3, 3, 1]);
});
