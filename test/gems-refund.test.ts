// gems refund (contracts/payments.md § Gems): one call on a server without `asOf`, group after group once it serves it, the
// date of the first answer kept, the end told, a failure half way telling what is refunded already.
import { readFileSync } from 'node:fs';
import { buildSchema, extendSchema, parse, validate } from 'graphql';
import { describe, expect, it, vi } from 'vitest';
import { contractOf, SERVED } from '../src/api/graphql.js';
import { SERVER } from '../src/api/schema.generated.js';
import { refundByGroups, refundDocument } from '../src/commands/gems.js';
import { networkError, platformRefusal } from '../src/errors.js';
import { apiError, apiSession, harness, last } from './helpers.js';
import { scripted, UUID_V7 } from './scripted.js';

const AS_OF = '2026-12-23T10:00:00.000Z';
const balance = (refundableOnWeb: number) => ({ currency: 'EUR', amount: refundableOnWeb + 500, refundableOnWeb, inStores: 500, spentThisMonth: 0, spendingLimit: null, spendingLimitNext: null });
const answer = (refunded: number, leftToRefund?: number, over = {}) => ({ refunded, pending: 0, leftInStores: 500, balance: balance(leftToRefund ?? 0), ...(leftToRefund === undefined ? {} : { asOf: AS_OF, leftToRefund }), ...over });

/** The served schema once it takes the date (asOf) and tells what is left. */
const LATER = contractOf({
  ...SERVER,
  mutation: { ...SERVER.mutation, refundGemBalance: ['GemRefund', { asOf: 'AWSDateTime', requestId: 'ID!' }] },
  types: { ...SERVER.types, GemRefund: { k: 'o', f: { ...SERVER.types.GemRefund.f, asOf: ['AWSDateTime'], leftToRefund: ['Int'] } } },
});

describe('gems refund', () => {
  it('asks a confirmation, then refunds; the store part stays', async () => {
    const { h, calls } = scripted({ myGemBalance: balance(1000), refundGemBalance: answer(1000) });
    expect(await h.run('gems', 'refund')).toBe(2);
    expect(calls.map((c) => c.field)).toEqual(['myGemBalance']);
    expect(await h.run('--yes', 'gems', 'refund')).toBe(0);
    expect(calls.map((c) => c.field)).toEqual(['myGemBalance', 'myGemBalance', 'refundGemBalance']);
    expect(calls[2].variables.requestId).toMatch(UUID_V7);
    expect(h.lines.at(-1)).toContain('Refunded 10.00 EUR to the cards');
    expect(h.lines.at(-1)).toContain('5.00 EUR topped up in the stores stays');
    expect(h.lines.at(-1)).not.toContain('still to refund');
  });

  it('on a server that refunds one group a request, says what is left and to run it again', async () => {
    const { h, calls } = scripted({ myGemBalance: balance(3000), refundGemBalance: { ...answer(2000), balance: balance(1000), pending: 300 } });
    expect(await h.run('--yes', 'gems', 'refund')).toBe(0);
    expect(calls.filter((c) => c.field === 'refundGemBalance')).toHaveLength(1);
    expect(h.lines.at(-1)).toContain('10.00 EUR still to refund: run breakrocks gems refund again');
    expect(h.lines.at(-1)).toContain('3.00 EUR not taken by a card yet');
  });

  it('--dry-run tells what is refundable and refunds nothing', async () => {
    const { h, calls } = scripted({ myGemBalance: balance(1000) });
    expect(await h.run('gems', 'refund', '--dry-run')).toBe(0);
    expect(calls.map((c) => c.field)).toEqual(['myGemBalance']);
    expect(h.lines.at(-1)).toContain('refundable: 10.00 EUR');
  });

  it('nothing to refund is a refusal; an answer lost keeps the key for the next run', async () => {
    const sent: Record<string, unknown>[] = [];
    let refuse = false;
    const h = harness({ env: { BREAKROCKS_CELL_URL: 'https://api.test' }, fetch: (async (_u, init) => {
      const { query, variables } = JSON.parse(String(init!.body)) as { query: string; variables: Record<string, unknown> };
      if (query.includes('myGemBalance')) return Response.json({ data: { myGemBalance: balance(1000) } });
      sent.push(variables);
      if (!refuse) throw new TypeError('fetch failed');
      return Response.json({ data: null, errors: [apiError({ errorType: 'GEM_NOTHING_TO_REFUND' })] });
    }) as typeof fetch });
    apiSession(h.io, 'human');
    expect(await h.run('--yes', 'gems', 'refund', '--json')).toBe(3);
    refuse = true;
    expect(await h.run('--yes', 'gems', 'refund', '--json')).toBe(1);
    expect(last(h)).toMatchObject({ error: { code: 'GEM_NOTHING_TO_REFUND' } });
    expect(new Set(sent.map((v) => v.requestId)).size).toBe(1);
  });
});

describe('the refund group after group', () => {
  it('names asOf and leftToRefund only when the schema served has them', () => {
    expect(refundDocument(SERVED)).toMatchObject({ byGroups: 'leftToRefund' in SERVED.fieldsOf('GemRefund') });
    const { byGroups, document } = refundDocument(LATER);
    expect(byGroups).toBe(true);
    const schema = buildSchema(readFileSync(new URL('../schema/api/server.graphql', import.meta.url), 'utf8').replace(/refundGemBalance\([^)]*\)/, 'refundGemBalance(asOf: AWSDateTime, requestId: ID!)'));
    const later = 'leftToRefund' in SERVED.fieldsOf('GemRefund') ? schema : extendSchema(schema, parse('extend type GemRefund { asOf: AWSDateTime leftToRefund: Int }'));
    expect(validate(later, parse(document))).toEqual([]);
  });

  it('goes on with the date of the first answer until nothing is left, and tells the sum', async () => {
    const left = [answer(2000, 1000, { pending: 100 }), answer(1000, 0)];
    const next = vi.fn(async () => left.shift()!);
    expect(await refundByGroups(async () => answer(2000, 3000), next)).toMatchObject({ refunded: 5000, pending: 100, leftToRefund: 0, calls: 3, asOf: AS_OF });
    expect(next.mock.calls).toEqual([[AS_OF], [AS_OF]]);
  });

  it('stops when what is left no longer goes down', async () => {
    const next = vi.fn(async () => answer(0, 3000));
    expect(await refundByGroups(async () => answer(2000, 3000), next)).toMatchObject({ refunded: 2000, leftToRefund: 3000, calls: 2 });
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('nothing to refund after a first refund is the end, not an error', async () => {
    expect(await refundByGroups(async () => answer(2000, 3000), async () => { throw platformRefusal('GEM_NOTHING_TO_REFUND', 'x'); })).toMatchObject({ refunded: 2000, leftToRefund: 0 });
    await expect(refundByGroups(async () => { throw platformRefusal('GEM_NOTHING_TO_REFUND', 'x'); }, async () => answer(0))).rejects.toMatchObject({ code: 'GEM_NOTHING_TO_REFUND' });
  });

  it('a failure half way tells what is refunded already', async () => {
    await expect(refundByGroups(async () => answer(2000, 3000), async () => { throw networkError('NETWORK_ERROR', 'No answer'); }))
      .rejects.toMatchObject({ code: 'NETWORK_ERROR', exit: 3, message: expect.stringContaining('Already refunded: 20.00 EUR'), details: { refunded: 2000 } });
  });
});
