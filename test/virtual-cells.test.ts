// The virtual cell of an id and the host that serves it (src/api/cells.ts): both shapes of ids, the cell map kept on disk,
// WRONG_CELL and CELL_MOVING followed by every kind of request, unseen by the person, nothing sent twice under two ids.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAP_SPREAD_MS, targetsOf, virtualCell, virtualCellOf } from '../src/api/cells.js';
import { callApi, readApiSession, renewApiSession } from '../src/api/session.js';
import { Context, NO_FLAGS } from '../src/context.js';
import { harness, last } from './helpers.js';
import { onPlatform } from './fake-platform.js';

const HEX = '0193f3c27b1e7c3a9d2f0a1b2c3d4e5f', HEX2 = '0193f3c27b1e7c3a9d2f0a1b2c3d4e60';
const CONFIG = 'https://id.dev.break.rocks/client/cells.json';
const MAPS = 'https://id.dev.break.rocks/client/cell-map';
type Sent = { url: string; host: string; path: string; body: Record<string, any>; token?: string };
const refusal = (code: string, errorInfo?: unknown) => Response.json({ data: null, errors: [{ message: code, extensions: { code: 'REFUSED', reason: code, errorInfo } }] });
const wrong = (cell: string, mapVersion?: number, code?: string) => refusal('WRONG_CELL', { cell, ...(mapVersion ? { mapVersion } : {}), ...(code ? { virtualCell: code } : {}) });
const moving = (retryAfterSeconds = 2) => refusal('CELL_MOVING', { retryAfterSeconds });
const mapFile = (version: number, hosts: Record<string, string[]>) => ({ schema: 1, environment: 'dev', version, publishedAt: '2027-03-02T09:00:00.000Z', hosts });

afterEach(() => vi.restoreAllMocks());

/** Two hosts, `eu` and `us`, and the files of the client configuration: [api] answers for a host (undefined: the account). */
function world(o: { accountId?: string; cell?: string; api?: (cell: string, sent: Sent, n: number) => Response | undefined; map?: { version: number; hosts: Record<string, string[]> }; maps?: Record<number, unknown> } = {}) {
  const accountId = o.accountId ?? `eu_${HEX}`;
  const sent: Sent[] = [], read: string[] = [];
  const files: Record<string, unknown> = { [CONFIG]: { schema: 1, environment: 'dev', default: 'us', ...(o.map ? { cellMap: { version: o.map.version, url: `${MAPS}/${o.map.version}.json` } } : {}) } };
  if (o.map) files[`${MAPS}/${o.map.version}.json`] = mapFile(o.map.version, o.map.hosts);
  for (const [v, f] of Object.entries(o.maps ?? {})) files[`${MAPS}/${v}.json`] = f;
  const h = harness({ fetch: (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (!init?.body) { read.push(url); return url in files ? Response.json(files[url]) : new Response('no', { status: 404 }); }
    const { host, pathname } = new URL(url);
    const raw = String(init.body);
    const body = raw.startsWith('{') ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    const s: Sent = { url, host, path: pathname, body, token: (init.headers as Record<string, string>)['x-authorization'] };
    sent.push(s);
    return o.api?.(host.slice(0, 2), s, sent.length) ?? Response.json({ data: { me: { id: accountId, tier: 'free', card: { handle: 'r2d2', name: null } } } });
  }) as typeof fetch });
  const ctx = new Context(h.io, NO_FLAGS);
  ctx.saveProfile({ env: 'dev', kind: 'human' });
  const meta = { backend: 'api', env: 'dev', cell: o.cell ?? 'eu', accountId, kind: 'untrusted', method: 'email', signedInAt: '2026-10-23T09:00:00.000Z', accessExpiresAt: '2099-01-01T00:00:00.000Z', storage: 'file', secrets: { access: 'at', refresh: 'rt' } };
  save(ctx, 'sessions/default.session.json', meta);
  const cache = join(ctx.store.dir, 'cache', 'cells-dev.json');
  return { h, ctx, sent, read, files, cache, known: () => (existsSync(cache) ? JSON.parse(readFileSync(cache, 'utf8')) : undefined), hosts: () => sent.map((s) => s.host.slice(0, 2)) };
}
function save(ctx: Context, path: string, value: unknown) {
  const file = join(ctx.store.dir, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

const ME = '{ me { id } }';
const KEEP = 'mutation($id: ID!, $r: ID) { setReplyHidden(postId: $id, hidden: true, requestId: $r) { id } }';
const FOLLOW = 'mutation($id: String!) { unfollow(address: $id) }';

describe('the code of an id', () => {
  it.each([[`eu_${HEX}`, 'eu'], [`us_${HEX}`, 'us'], [`bk7d_${HEX}`, 'bk7d'], [`${HEX}_bk7d`, 'bk7d'], [`${HEX}_eu`, 'eu']])('%s: %s', (id, code) => expect(virtualCellOf(id)).toBe(code));
  it.each([undefined, '', HEX, `fr_${HEX}`, `7bkd_${HEX}`, `bake_${HEX}`, `BK7D_${HEX}`, `bk7d_${HEX.slice(1)}`, `x${HEX}_bk7d`])('%s: none', (id) => expect(virtualCellOf(id)).toBeUndefined());
  it('a claim, both lengths', () => { expect([virtualCell('eu'), virtualCell('bk7d'), virtualCell('fr'), virtualCell(3)]).toEqual(['eu', 'bk7d', undefined, undefined]); });
  it('the ids a request aims at, inside a conversation id too, and its addresses', () => {
    expect(targetsOf(ME, { d: `dm.eu_${HEX}.bk7d_${HEX2}`, p: `${HEX}_zz22` })).toEqual({ cells: ['eu', 'bk7d', 'zz22'], named: false });
    expect(targetsOf(ME, { u: '%paris' }).named).toBe(true);
  });
});

describe('the host of an account', () => {
  it('without a map: the two-letter code, nothing read', async () => {
    const w = world({ accountId: `us_${HEX}` });
    await callApi(w.ctx, ME);
    expect([w.hosts(), w.read]).toEqual([['us'], []]);
  });

  it('a four-character code reads the map at once, once, and keeps it on disk', async () => {
    const w = world({ accountId: `bk7f_${HEX}`, map: { version: 41, hosts: { eu: ['b2cd', 'eu'], us: ['bk7f', 'us'] } } });
    await callApi(w.ctx, ME);
    await callApi(new Context(w.h.io, NO_FLAGS), ME);
    expect([w.hosts(), w.read]).toEqual([['us', 'us'], [CONFIG, `${MAPS}/41.json`]]);
    expect(w.known().map).toMatchObject({ version: 41 });
  });

  it('the map wins over the letters: the virtual cell eu hosted by us', async () => {
    const w = world({ map: { version: 3, hosts: { eu: [], us: ['eu', 'us'] } } });
    save(w.ctx, 'cache/cells-dev.json', { map: { version: 3, base: MAPS, hosts: { eu: [], us: ['eu', 'us'] } } });
    await callApi(w.ctx, ME);
    expect(w.hosts()).toEqual(['us']);
    expect(await w.h.run('session', '--json')).toBe(0);
    expect(last(w.h)).toMatchObject({ cell: 'us' });
  });

  it('a code absent from the map: the default cell, which names the right one', async () => {
    const w = world({ accountId: `zz22_${HEX}`, map: { version: 2, hosts: { eu: ['eu'], us: ['us'] } }, api: (cell) => (cell === 'us' ? wrong('eu', 3) : undefined) });
    await callApi(w.ctx, ME);
    expect(w.hosts()).toEqual(['us', 'eu']);
  });

  it('a map that cannot be read, or is not valid, stops nothing and is told by doctor', async () => {
    for (const hosts of [{ eu: ['bk7f'], us: ['bk7f'] }, { eu: ['nope'] }] as Record<string, string[]>[]) {
      const w = world({ accountId: `bk7f_${HEX}`, map: { version: 2, hosts } });
      await callApi(w.ctx, ME);
      expect(w.known()).toMatchObject({ failure: { code: 'CLIENT_CONFIG_INVALID' } });
      expect(w.known().map).toBeUndefined();
      await callApi(w.ctx, ME);
      expect(w.read).toHaveLength(2);
      await w.h.run('doctor', '--json');
      expect((last(w.h) as { checks: { name: string }[] }).checks).toContainEqual(expect.objectContaining({ name: 'client configuration', status: 'warn' }));
    }
  });
});

describe('WRONG_CELL', () => {
  it('sent again to the cell named with the same ids, the correction kept for the next command', async () => {
    const w = world({ api: (cell) => (cell === 'eu' ? wrong('us', 42) : undefined) });
    await callApi(w.ctx, KEEP, { id: `${HEX2}_eu`, r: 'r-1' });
    expect(w.hosts()).toEqual(['eu', 'us']);
    expect(w.sent[0].body).toEqual(w.sent[1].body);
    expect(w.known().corrections).toEqual({ eu: { cell: 'us', mapVersion: 42 } });
    await callApi(new Context(w.h.io, NO_FLAGS), ME);
    expect(w.hosts()).toEqual(['eu', 'us', 'us']);
    expect(w.h.all()).toBe('');
  });

  it('three times: a lost connection (exit 3), the session kept, no word of a cell', async () => {
    const w = world({ api: (cell) => wrong(cell === 'eu' ? 'us' : 'eu', 42) });
    expect(await w.h.run('whoami', '--json')).toBe(3);
    expect(w.sent).toHaveLength(3);
    expect(last(w.h)).toMatchObject({ error: { code: 'NETWORK_ERROR' } });
    expect(w.h.all()).not.toMatch(/cell/i);
    expect(readApiSession(w.ctx)).toBeDefined();
  });

  it('a cell later than this device: tried again after a second where the map says', async () => {
    const w = world({ api: (_c, _s, n) => (n === 1 ? wrong('us', 41) : undefined) });
    save(w.ctx, 'cache/cells-dev.json', { map: { version: 42, base: MAPS, hosts: { eu: ['eu'], us: ['us'] } } });
    await callApi(w.ctx, ME);
    expect([w.hosts(), w.h.slept]).toEqual([['eu', 'eu'], [1000]]);
    expect(w.known().corrections).toBeUndefined();
  });

  it('about the target, not the account: followed, and the account stays where it is', async () => {
    const w = world({ api: (cell, s) => (cell === 'eu' && s.body.variables.id ? wrong('us', 42) : undefined) });
    await callApi(w.ctx, KEEP, { id: `${HEX2}_bk7f` });
    await callApi(w.ctx, FOLLOW, { id: '%paris' });
    expect(w.hosts()).toEqual(['eu', 'us', 'eu', 'us']);
    expect(w.known().corrections ?? {}).not.toHaveProperty('eu');
  });

  it('names its virtual cell: the correction is that one\'s, where nothing else could tell', async () => {
    // Both the account and the target are believed on eu: without the name, nothing would be kept.
    const target = world({ api: (cell) => (cell === 'eu' ? wrong('us', 5, 'bk7d') : undefined) });
    save(target.ctx, 'cache/cells-dev.json', { map: { version: 3, base: MAPS, hosts: { eu: ['eu', 'bk7d'], us: ['us'] } } });
    await callApi(target.ctx, KEEP, { id: `${HEX}_bk7d`, r: 'r1' });
    expect(target.hosts()).toEqual(['eu', 'us']);
    expect(target.known().corrections).toEqual({ bk7d: { cell: 'us', mapVersion: 5 } });
    // A target named by its address: its virtual cell is known from the answer only.
    const address = world({ api: (cell) => (cell === 'eu' ? wrong('us', 5, 'eu') : undefined) });
    await callApi(address.ctx, FOLLOW, { id: '%paris' });
    expect(address.known().corrections).toEqual({ eu: { cell: 'us', mapVersion: 5 } });
    await callApi(address.ctx, ME);
    expect(address.hosts()).toEqual(['eu', 'us', 'us']);
  });

  it('a name that is not a virtual cell is as absent: deduced', async () => {
    const w = world({ api: (cell) => (cell === 'eu' ? wrong('us', 5, 'nope!') : undefined) });
    await callApi(w.ctx, ME);
    expect(w.known().corrections).toEqual({ eu: { cell: 'us', mapVersion: 5 } });
  });

  it('a target whose cell takes no token of this account: refused, never signed out', async () => {
    const w = world({ api: (cell, s) => (s.path === '/oauth/token' ? Response.json({ access_token: 'at2', refresh_token: 'rt2', expires_in: 900 }) : cell === 'eu' ? wrong('us', 42) : new Response('{}', { status: 401 })) });
    await expect(callApi(w.ctx, FOLLOW, { id: '%paris' })).rejects.toMatchObject({ code: 'WRONG_CELL', message: "This isn't available yet." });
    expect(readApiSession(w.ctx)).toMatchObject({ refresh: 'rt2' });
  });

  it('without a version (a cell pass is needed): the refusal it was, not followed', async () => {
    const w = world({ api: () => wrong('us') });
    await expect(callApi(w.ctx, ME)).rejects.toMatchObject({ code: 'WRONG_CELL' });
    expect(w.sent).toHaveLength(1);
  });
});

describe('CELL_MOVING', () => {
  it('sent again with the same ids after the wait, nothing shown', async () => {
    const w = world({ api: (cell, _s, n) => (n < 3 ? moving(3) : cell === 'eu' ? wrong('us', 42) : undefined) });
    await callApi(w.ctx, KEEP, { id: `${HEX2}_eu`, r: 'r-1' });
    expect(w.hosts()).toEqual(['eu', 'eu', 'eu', 'us']);
    expect(new Set(w.sent.map((s) => JSON.stringify(s.body))).size).toBe(1);
    expect(w.h.slept).toEqual([3000, 3000]);
    expect(w.h.all()).toBe('');
  });

  it('beyond a minute: a lost connection (exit 3)', async () => {
    const w = world({ api: () => moving(5) });
    const start = w.h.clock.now;
    expect(await w.h.run('whoami', '--json')).toBe(3);
    expect(w.h.clock.now - start).toBe(60_000);
    expect(last(w.h)).toMatchObject({ error: { code: 'NETWORK_ERROR' } });
    expect(readApiSession(w.ctx)).toBeDefined();
  });

  it('a renewal: 503 with Retry-After, then the new host, the session kept and its new cell with it', async () => {
    const w = world({ api: (cell, _s, n) => (n === 1 ? Response.json({ error: 'CELL_MOVING' }, { status: 503, headers: { 'retry-after': '4' } })
      : cell === 'eu' ? Response.json({ error: 'WRONG_CELL', errorInfo: { cell: 'us', mapVersion: 7 } }, { status: 400 })
        : Response.json({ access_token: 'at2', refresh_token: 'rt2', expires_in: 900 })) });
    const renewed = await renewApiSession(w.ctx, readApiSession(w.ctx)!);
    expect([w.hosts(), w.h.slept]).toEqual([['eu', 'eu', 'us'], [4000]]);
    expect(new Set(w.sent.map((s) => s.body.refresh_token))).toEqual(new Set(['rt']));
    expect(renewed).toMatchObject({ access: 'at2', refresh: 'rt2', cell: 'us' });
  });
});

describe('a message sent by the command', () => {
  const SEND = ['messages', 'direct', 'send', `bk7d_${HEX2}`, 'Hello', '--json'];
  const answers = (s: Sent) => (s.body.query.includes('sendMessage') ? undefined : Response.json({ data: { me: { id: `eu_${HEX}` } } }));
  it('during a move: one message id through the wait and the new host, exit 0', async () => {
    const w = world({ api: (cell, s, n) => answers(s) ?? (n === 1 ? moving() : cell === 'eu' ? wrong('us', 42) : Response.json({ data: { sendMessage: { id: s.body.variables.requestId ?? 'm' } } })) });
    expect(await w.h.run(...SEND)).toBe(0);
    expect(w.hosts()).toEqual(['eu', 'eu', 'us']);
    expect(new Set(w.sent.map((s) => JSON.stringify(s.body))).size).toBe(1);
  });
});

describe('a newer map', () => {
  it('heard of in a header: read once, at the moment drawn within 6 hours, the highest version of then', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    let version = '42';
    const w = world({ maps: { 43: mapFile(43, { eu: [], us: ['eu', 'us'] }) }, api: () => Response.json({ data: { me: { id: 'x' } } }, { headers: { 'x-cell-map-version': version } }) });
    save(w.ctx, 'cache/cells-dev.json', { map: { version: 41, base: MAPS, hosts: { eu: ['eu'], us: ['us'] } }, corrections: { us: { cell: 'eu', mapVersion: 42 }, bk7d: { cell: 'eu', mapVersion: 44 } } });
    await callApi(w.ctx, ME);
    const due = w.known().readAt;
    expect(due).toBe(w.h.clock.now + MAP_SPREAD_MS / 2);
    version = '43';
    w.h.clock.now += 60_000;
    await callApi(w.ctx, ME);
    expect([w.known().seen, w.known().readAt, w.read]).toEqual([43, due, []]);
    w.h.clock.now = due;
    await callApi(w.ctx, ME);
    await callApi(w.ctx, ME);
    expect([w.read, w.hosts()]).toEqual([[`${MAPS}/43.json`], ['eu', 'eu', 'us', 'us']]);
    // The corrections of the version read are forgotten, a later one is kept; nothing more is due.
    expect(w.known()).toMatchObject({ map: { version: 43 }, corrections: { bk7d: { cell: 'eu', mapVersion: 44 } } });
    expect([w.known().seen, w.known().readAt, Object.keys(w.known().corrections)]).toEqual([undefined, undefined, ['bk7d']]);
  });

  it('a read that fails keeps the map held and is drawn again', async () => {
    const w = world();
    save(w.ctx, 'cache/cells-dev.json', { map: { version: 41, base: MAPS, hosts: { eu: [], us: ['eu'] } }, seen: 42, readAt: w.h.clock.now });
    await callApi(w.ctx, ME);
    await callApi(w.ctx, ME);
    expect([w.hosts(), w.read]).toEqual([['us', 'us'], [`${MAPS}/42.json`]]);
    expect(w.known()).toMatchObject({ map: { version: 41 }, seen: 42, failure: { code: 'CLIENT_CONFIG_UNAVAILABLE' } });
  });
});

describe('a journey through a move', () => {
  it('an operator registers, then is served by another host: each proof signed for the host called', async () => {
    const { h, platform } = await onPlatform({ env: { BREAKROCKS_CELL_URL: '' }, payer: async () => ({ 'PAYMENT-SIGNATURE': 'signed' }) });
    const seen: { host: string; aud: string }[] = [];
    const inner = h.io.fetch;
    h.io.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      const proof = /"proof":"[^.]+\.([^.]+)\./.exec(String(init?.body))?.[1];
      if (proof) seen.push({ host: url.host, aud: JSON.parse(Buffer.from(proof, 'base64url').toString()).aud });
      if (url.host.startsWith('us.')) return Response.json({ error: { code: 'WRONG_CELL', errorInfo: { cell: 'eu', mapVersion: 9 } } }, { status: 409 });
      return inner(`https://api.test${url.pathname}`, init);
    }) as typeof fetch;
    expect(await h.run('profile', 'add', 'atlas', '--env', 'dev', '--cell', 'us', '--use', '--json')).toBe(0);
    expect(await h.run('operator', 'keygen', '--recovery-algorithm', 'Ed25519', '--json')).toBe(0);
    expect(await h.run('operator', 'register', '--country', 'FR', '--full-age', '--yes', '--json')).not.toBe(2);
    expect(seen.map((s) => [s.host, s.aud])).toEqual([
      ['us.api.dev.break.rocks', 'https://us.api.dev.break.rocks/v1/operators/registrations'],
      ['eu.api.dev.break.rocks', 'https://eu.api.dev.break.rocks/v1/operators/registrations'],
    ]);
    expect(platform.registrations.size).toBe(1);
  });
});
