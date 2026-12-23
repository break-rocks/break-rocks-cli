// A failure is said, never taken for an empty or a done result (each case hid one before).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrateConfig } from '../src/config.js';
import { Context, NO_FLAGS } from '../src/context.js';
import { spentToday } from '../src/x402.js';
import { apiError, apiSession, harness, last, tempDir, type Harness } from './helpers.js';

const code = (h: Harness) => last<{ error?: { code: string } }>(h).error?.code;
type Answer = unknown | Response | 'lost';
/** The API answering each operation by [answers] ('lost': no answer; a Response as it is); any other address by [files]. */
function api(answers: Record<string, Answer>, files: (url: string) => Response = () => new Response('', { status: 404 })) {
  const sent: string[] = [];
  const h = harness({ env: { BREAKROCKS_CELL_URL: 'https://api.test' }, fetch: (async (input, init) => {
    const url = String(input);
    if (!url.startsWith('https://api.test/')) return files(url);
    const query = url.endsWith('/graphql') ? String((JSON.parse(String(init!.body)) as { query: string }).query) : new URL(url).pathname;
    const field = Object.keys(answers).find((f) => query.includes(f));
    sent.push(field ?? query);
    const answer = field ? answers[field] : null;
    if (answer === 'lost') throw new TypeError('fetch failed');
    return answer instanceof Response ? answer.clone() : Response.json({ data: { [field ?? 'x']: answer } });
  }) as typeof fetch });
  apiSession(h.io, 'human');
  return { h, sent, ctx: new Context(h.io, NO_FLAGS) };
}
const refusal = (errorType: string) => Response.json({ data: null, errors: [apiError({ errorType })] });
const broken = (path: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, '[{"at": "2026-'); };

describe('a file of the configuration folder that cannot be read', () => {
  it('the payments: never "nothing spent today", so the cap of the day holds', () => {
    const { ctx } = api({});
    broken(ctx.store.paymentsFile(ctx.profileName));
    expect(() => spentToday(ctx)).toThrow(/cannot be read.*nothing was done/);
  });

  it.each(['null', '{}', '0', '[{"at":"2026-10-23T09:00:00.000Z","atomic":"-900000000"}]', '[{"atomic":"1"}]', '[null]'])('the payments holding %s: refused too', (content) => {
    const { ctx } = api({});
    broken(ctx.store.paymentsFile(ctx.profileName));
    writeFileSync(ctx.store.paymentsFile(ctx.profileName), content);
    expect(() => spentToday(ctx)).toThrow(/cannot be read.*nothing was done/);
  });

  it.each(['null', '[]', '1'])('the idempotency keys holding %s: nothing is sent', async (content) => {
    const { h, sent, ctx } = api({ setGemSpendingLimit: { currency: 'EUR', amount: 0 } });
    broken(ctx.store.cacheFile('idempotency.json'));
    writeFileSync(ctx.store.cacheFile('idempotency.json'), content);
    expect(await h.run('gems', 'limit', '5000', '--json')).toBe(1);
    expect(code(h)).toBe('CONFIG_FILE_UNREADABLE');
    expect(sent).toEqual([]);
  });

  it('the former folder that cannot be copied is told, its profiles never silently gone', () => {
    const home = tempDir(), dir = join(home, 'file', 'config');
    mkdirSync(join(home, '.config', 'breakrocks'), { recursive: true });
    writeFileSync(join(home, '.config', 'breakrocks', 'config.json'), '{}');
    writeFileSync(join(home, 'file'), 'a file where the folder goes');
    const told: string[] = [];
    expect(migrateConfig({ HOME: home }, dir, 'linux', (why) => told.push(why))).toBe(false);
    expect(told).toEqual([expect.stringContaining('could not be copied')]);
  });

  it('the idempotency keys: a payment is not made again under another key', async () => {
    const { h, sent, ctx } = api({ setGemSpendingLimit: { currency: 'EUR', amount: 0 } });
    const file = ctx.store.cacheFile('idempotency.json');
    broken(file);
    expect(await h.run('gems', 'limit', '5000', '--json')).toBe(1);
    expect(code(h)).toBe('CONFIG_FILE_UNREADABLE');
    expect(sent).toEqual([]);
    expect(readFileSync(file, 'utf8')).toBe('[{"at": "2026-');
  });

  it('the profiles: not written over by the next one', async () => {
    const { h, ctx } = api({});
    broken(ctx.store.file);
    expect(await h.run('config', 'add', 'other', '--env', 'dev', '--json')).toBe(1);
    expect(code(h)).toBe('CONFIG_FILE_UNREADABLE');
    expect(readFileSync(ctx.store.file, 'utf8')).toBe('[{"at": "2026-');
  });
});

describe('what was not done is told', () => {
  it('a studio draft left behind by a page published', async () => {
    const { h } = api({
      pageOfUniverse: { version: 2 }, saveStudioDraft: { id: 'eu_draft1' }, deleteStudioDraft: refusal('DRAFT_LOCKED'),
      useStudioDraft: { page: { universe: '%paris', kind: 'CUSTOM', name: 'market', icon: 'basket', order: 1, hidden: false, removed: false, version: 3, url: '/u/paris/market' } },
    });
    writeFileSync(join(h.dir, 'market.json'), JSON.stringify({ name: 'market', icon: 'basket', version: 2, canvases: { desktop: { columns: 12, items: [] } } }));
    expect(await h.run('universes', 'pages', 'publish', '%paris', '--file', 'market.json')).toBe(0);
    expect(h.errors.join('\n')).toContain('NOT DELETED: the studio draft eu_draft1');
    expect(h.errors.join('\n')).toContain('DRAFT_LOCKED');
  });

  it('an image of a theme that could not be downloaded is a failure, not a missing image', async () => {
    const theme = { id: 't', universe: '%paris', name: 'night', document: JSON.stringify({ name: 'night', imageSlots: { page: { image: 'eu_u1' } } }), imageSlots: { page: { url: 'https://media.test/p.webp', urlNight: null } }, screenshots: ['https://media.test/s.webp'] };
    const { h } = api({ theme }, () => new Response('', { status: 500 }));
    expect(await h.run('look', 'themes', 'shots', '%paris/night', '--out', 'shots', '--json')).toBe(3);
    expect(code(h)).toBe('DOWNLOAD_FAILED');
    const none = api({ theme }, () => new Response('', { status: 404 }));
    expect(await none.h.run('look', 'themes', 'shots', '%paris/night', '--out', 'shots', '--json')).toBe(0);
    expect(last(none.h)).toMatchObject({ files: [], missing: ['night-1'] });
    expect(existsSync(join(none.h.dir, 'shots', 'night-1.webp'))).toBe(false);
  });

  it('an appearance that could not be read is not "nothing set"; a read refused stays unknown', async () => {
    const universe = { name: '%paris', exists: true, private: false, field: null, themeRef: null, themeOf: null, layoutRef: null };
    const lost = api({ universeAppearanceHistory: 'lost', proposals: { items: [] }, appliedLayout: null, themeTrial: { ...universe, themeTrial: null }, 'theme(': null, universe });
    expect(await lost.h.run('look', 'appearance', 'show', '%paris', '--json')).toBe(3);
    expect(code(lost.h)).toBe('NETWORK_ERROR');
    const outage = api({ universeAppearanceHistory: Response.json({ data: null, errors: [apiError({ kind: 'UNAVAILABLE', errorType: 'dynamodb' })] }, { status: 503 }), proposals: { items: [] }, appliedLayout: null, themeTrial: { ...universe, themeTrial: null }, 'theme(': null, universe });
    expect(await outage.h.run('look', 'appearance', 'show', '%paris', '--json')).toBe(3);
    expect(code(outage.h)).toBe('dynamodb');
  });

  it('the refusal of a read of `me capabilities` is given with its code', async () => {
    const { h } = api({ myUsage: { minute: null, hour: null, quota: null, tier: 'free' }, presenceVisibility: refusal('UNIVERSE_NOT_FOUND'), myStandingIn: { residence: null }, 'universe(': { name: '%paris', exists: true }, me: { id: 'eu-human', tier: 'free', card: { handle: 'ada', name: null } } });
    expect(await h.run('me', 'capabilities', '--universe', '%paris', '--json')).toBe(0);
    expect(last(h)).toMatchObject({ universe: { name: '%paris', presenceVisibility: { error: 'UNIVERSE_NOT_FOUND' } } });
  });
});
