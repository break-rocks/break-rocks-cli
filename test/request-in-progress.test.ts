// A request the platform is still applying (CONFLICT with errorInfo.requestInProgress, contracts/api/README.md § Request
// ids): the same id again after 2, 4, 8, 16, then 30 s, for 2 minutes; then not confirmed yet (exit 3), its id kept.
import { describe, expect, it } from 'vitest';
import { apiError, apiSession, harness, last } from './helpers.js';

type Sent = { query: string; variables: Record<string, unknown> };
// As the server sends it: the kind alone, its reason empty.
const conflict = (extensions: Record<string, unknown> = {}) => ({ data: null, errors: [{ message: 'this request is being served', extensions: { code: 'CONFLICT', reason: '', ...extensions } }] });
const inProgress = conflict({ errorInfo: { requestInProgress: true } });
/** The platform answers [first] in turn, then [then] (the last one again and again). */
function platform(first: unknown[], then: unknown) {
  const sent: Sent[] = [];
  const h = harness({ env: { BREAKROCKS_CELL_URL: 'https://api.test' }, fetch: (async (_url, init) => {
    sent.push(JSON.parse(String(init!.body)) as Sent);
    return Response.json(first.shift() ?? then);
  }) as typeof fetch });
  apiSession(h.io, 'human');
  return { h, sent, ids: () => new Set(sent.map((s) => s.variables.requestId)) };
}
const limit = { currency: 'EUR', amount: 0, refundableOnWeb: 0, inStores: 0, spentThisMonth: 0, spendingLimit: 5000, spendingLimitNext: null };

describe('a request still being applied', () => {
  it('is sent again with the same id, then answers', async () => {
    const { h, sent, ids } = platform([inProgress, inProgress], { data: { setGemSpendingLimit: limit } });
    expect(await h.run('gems', 'limit', '5000', '--json')).toBe(0);
    expect(h.slept).toEqual([2000, 4000]);
    expect(sent).toHaveLength(3);
    expect(ids().size).toBe(1);
    expect(last(h)).toMatchObject({ spendingLimit: 5000 });
  });

  it('beyond 2 minutes is not confirmed yet: exit 3, and the next run sends the same id', async () => {
    const { h, sent, ids } = platform([], inProgress);
    expect(await h.run('gems', 'limit', '5000', '--json')).toBe(3);
    expect(h.slept).toEqual([2, 4, 8, 16, 30, 30, 30].map((s) => s * 1000));
    expect(last(h)).toEqual({ error: expect.objectContaining({ code: 'CONFLICT', source: 'platform', errorInfo: { requestInProgress: true }, requestId: sent[0].variables.requestId, message: expect.stringContaining('Not confirmed yet') }) });
    expect(await h.run('gems', 'limit', '5000', '--json')).toBe(3);
    expect(sent).toHaveLength(16);
    expect(ids().size).toBe(1);
  });

  it('a command that takes no request id says to look first, its id told', async () => {
    const { h, sent } = platform([], inProgress);
    expect(await h.run('messages', 'groups', 'create', '--name', 'Band', '--yes', '--json')).toBe(3);
    const { r } = sent.at(-1)!.variables;
    expect(r).toBeTruthy();
    expect(last(h)).toMatchObject({ error: { code: 'CONFLICT', requestId: r, message: expect.stringContaining('Check whether it was done') } });
  });

  it('another CONFLICT is a refusal, not waited for', async () => {
    const { h, sent } = platform([], conflict());
    expect(await h.run('gems', 'limit', '5000', '--json')).toBe(1);
    expect(h.slept).toEqual([]);
    expect(sent).toHaveLength(1);
    expect(last(h)).toMatchObject({ error: { code: 'CONFLICT' } });
  });

  it('an id of another act is said as such', async () => {
    const { h } = platform([], { data: null, errors: [apiError({ errorType: 'INVALID_REQUEST_ID' })] });
    expect(await h.run('gems', 'limit', '5000', '--json')).toBe(1);
    expect(last(h)).toMatchObject({ error: { code: 'INVALID_REQUEST_ID', message: expect.stringContaining('nothing was done') } });
  });
});
