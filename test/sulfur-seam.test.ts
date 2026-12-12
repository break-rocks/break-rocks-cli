// The requests of the commands on the server (their documents written against the schema it serves), the uploads
// (src/sulfur/media.ts) in one form or in parts, and the MP4 header reader (src/mp4.ts).
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { probeMoov } from '../src/mp4.js';
import { Context, NO_FLAGS } from '../src/context.js';
import { saveSulfurSession } from '../src/sulfur/session.js';
import { sulfurUpload, PART_BYTES } from '../src/sulfur/media.js';
import { harness } from './helpers.js';

/** A minimal `moov` with an `mvhd` and one `trak/tkhd` (version 0). */
function moov(durationUnits: number, scale: number, w: number, h: number, rotate = false): Uint8Array {
  const box = (type: string, body: Buffer) => Buffer.concat([Buffer.from([0, 0, 0, 0]), Buffer.from(type, 'ascii'), body]).fill(0, 0, 0);
  const sized = (b: Buffer) => { b.writeUInt32BE(b.length, 0); return b; };
  const mvhd = Buffer.alloc(100); mvhd.writeUInt32BE(scale, 12); mvhd.writeUInt32BE(durationUnits, 16);
  const tkhd = Buffer.alloc(84);
  const m = 40;
  tkhd.writeInt32BE(rotate ? 0 : 0x10000, m); tkhd.writeInt32BE(rotate ? 0x10000 : 0, m + 4);
  tkhd.writeUInt32BE(w * 65536, m + 36); tkhd.writeUInt32BE(h * 65536, m + 40);
  const trak = sized(box('trak', sized(box('tkhd', tkhd))));
  return sized(box('moov', Buffer.concat([sized(box('mvhd', mvhd)), trak])));
}

describe('the MP4 header', () => {
  it('gives the duration and the orientation, a rotation turning the display size', () => {
    expect(probeMoov(moov(6000, 1000, 360, 640))).toEqual({ durationSec: 6, width: 360, height: 640, orientation: 'v' });
    expect(probeMoov(moov(200 * 600, 600, 640, 360))).toMatchObject({ durationSec: 200, orientation: 'h' });
    expect(probeMoov(moov(1000, 1000, 640, 360, true))).toMatchObject({ orientation: 'v', width: 360 });
    expect(probeMoov(moov(1000, 1000, 500, 500))).toMatchObject({ orientation: 's' });
  });
});

describe('an upload to the new backend', () => {
  function signedIn(env: Record<string, string> = {}) {
    const calls: { url: string; method: string; body: unknown; headers: Record<string, string> }[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
      if (url.endsWith('/graphql')) {
        const body = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, Record<string, unknown>> };
        calls.push({ url, method: 'POST', body, headers });
        if (body.query.includes('requestUpload')) {
          const i = body.variables.i;
          const parts = Array.isArray(i.partSha256) ? i.partSha256.map((_, n) => ({ n: n + 1, url: `https://s3.test/part/${n + 1}` })) : null;
          return Response.json({ data: { requestUpload: { mediaId: 'eu_m1', uploadId: 'up1', form: parts ? null : { url: 'https://s3.test/form', fields: JSON.stringify({ key: 'k', 'x-amz-checksum-sha256': 'c' }) }, parts, expiresAt: '2026-10-23T11:00:00.000Z' } } });
        }
        if (body.query.includes('completeUpload')) return Response.json({ data: { completeUpload: 'eu_m1' } });
        return Response.json({ errors: [{ message: 'unknown' }] });
      }
      calls.push({ url, method: String(init?.method), body: init?.body, headers });
      return new Response(null, { status: url.includes('/part/') ? 200 : 204, headers: url.includes('/part/') ? { etag: `"e${url.slice(-1)}"` } : {} });
    }) as typeof globalThis.fetch;
    const h = harness({ fetch, env: { BREAKROCKS_SULFUR_URL: 'https://sulfur.test', ...env } });
    const ctx = new Context(h.io, { ...NO_FLAGS, backend: 'sulfur' });
    ctx.saveProfile({ env: 'dev', kind: 'human' });
    saveSulfurSession(ctx, { backend: 'sulfur', env: 'dev', cell: 'eu', accountId: 'eu_a', kind: 'untrusted', method: 'email', signedInAt: '2026-10-23T10:00:00.000Z', accessExpiresAt: '2026-10-23T11:00:00.000Z', storage: 'file', access: 'at', refresh: 'rt' });
    return { h, ctx, calls };
  }

  it('declares the SHA-256 and posts the signed form', async () => {
    const { h, ctx, calls } = signedIn();
    const path = join(h.dir, 'a.jpg');
    writeFileSync(path, 'jpeg bytes');
    expect(await sulfurUpload(ctx, { path, name: 'a.jpg', type: 'image/jpeg', bytes: 10 }, 'image', 'post', 'eu_u1')).toBe('eu_m1');
    expect((calls[0].body as { variables: unknown }).variables).toEqual({ i: { kind: 'image', type: 'image/jpeg', size: 10, destination: 'post', scope: 'eu_u1', sha256: createHash('sha256').update('jpeg bytes').digest('hex') } });
    expect(calls[1]).toMatchObject({ url: 'https://s3.test/form', method: 'POST' });
  });

  it('sends in parts above the threshold, each with its checksum, then completes with the ETags', async () => {
    const { h, ctx, calls } = signedIn({ BREAKROCKS_MULTIPART_ABOVE: '4' });
    const path = join(h.dir, 'doc.pdf');
    writeFileSync(path, '%PDF-1.4 a document');
    expect(await sulfurUpload(ctx, { path, name: 'doc.pdf', type: 'application/pdf', bytes: 19 }, 'document', 'playlist', 'pl1')).toBe('eu_m1');
    const sha = createHash('sha256').update('%PDF-1.4 a document').digest('hex');
    expect((calls[0].body as { variables: { i: Record<string, unknown> } }).variables.i).toMatchObject({ partSha256: [sha] });
    expect(calls[1]).toMatchObject({ url: 'https://s3.test/part/1', method: 'PUT', headers: { 'x-amz-checksum-sha256': Buffer.from(sha, 'hex').toString('base64') } });
    expect((calls[2].body as { variables: unknown }).variables).toEqual({ u: 'up1', p: [{ n: 1, etag: '"e1"', sha256: sha }] });
    expect(PART_BYTES).toBe(64 * 1024 * 1024);
  });
});

describe('the server schema', () => {
  it('src/sulfur/schema.generated.ts is the one of schema/sulfur/server.graphql', async () => {
    const { spawnSync } = await import('node:child_process');
    const r = spawnSync(process.execPath, ['scripts/gen-sulfur-schema.mjs', '--check'], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
  });
});

describe('commands on the server', () => {
  function cell(answers: (query: string, variables: Record<string, unknown>) => unknown) {
    const sent: { query: string; variables: Record<string, unknown> }[] = [];
    const fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> };
      sent.push(body);
      return Response.json({ data: answers(body.query, body.variables) });
    }) as typeof globalThis.fetch;
    const h = harness({ fetch, env: { BREAKROCKS_SULFUR_URL: 'https://sulfur.test', BREAKROCKS_BACKEND: 'sulfur' } });
    const ctx = new Context(h.io, NO_FLAGS);
    ctx.saveProfile({ env: 'dev', kind: 'human' });
    saveSulfurSession(ctx, { backend: 'sulfur', env: 'dev', cell: 'eu', accountId: 'eu_a', kind: 'untrusted', method: 'email', signedInAt: '2026-10-23T10:00:00.000Z', accessExpiresAt: '2026-10-23T11:00:00.000Z', storage: 'file', access: 'at', refresh: 'rt' });
    return { h, sent };
  }

  it('records a measure of a run (submitExperienceMeasure), its input flattened', async () => {
    const { h, sent } = cell(() => ({ submitExperienceMeasure: { id: 'run1', state: 'IN_PROGRESS' } }));
    expect(await h.run('experiences', 'runs', 'measure', 'run1', '--value', '120', '--measured-at', '2026-11-25T10:00:00Z', '--final', '--json')).toBe(0);
    expect(sent[0].query).toContain('submitExperienceMeasure(');
    expect(sent[0].variables).toMatchObject({ input: { runId: 'run1', value: 120, final: true, measuredAt: '2026-11-25T10:00:00Z' } });
  });

  it('records a progress without --final: final false is sent (a visit, a value), --final true', async () => {
    const { h, sent } = cell(() => ({ submitExperienceMeasure: { id: 'run1', state: 'IN_PROGRESS' } }));
    const visit = { stagesDone: 1, stagesSkipped: 0, thresholdMet: true, selfReported: true };
    expect(await h.run('experiences', 'runs', 'measure', 'run1', '--measured-at', '2026-11-25T10:00:00Z', '--visit', JSON.stringify(visit), '--json')).toBe(0);
    expect(sent[0].variables).toMatchObject({ input: { runId: 'run1', final: false, measuredAt: '2026-11-25T10:00:00Z', visit } });
    expect(await h.run('experiences', 'runs', 'measure', 'run1', '--value', '3', '--measured-at', '2026-11-25T10:01:00Z', '--json')).toBe(0);
    expect(sent[1].variables).toMatchObject({ input: { runId: 'run1', value: 3, final: false } });
    expect(await h.run('experiences', 'runs', 'measure', 'run1', '--final', '--measured-at', '2026-11-25T10:02:00Z', '--visit', JSON.stringify({ ...visit, stagesSkipped: 1 }), '--json')).toBe(0);
    expect(sent[2].variables).toMatchObject({ input: { final: true, visit: { stagesSkipped: 1 } } });
  });

  it('saves a place with its name and point read from its card (saveToMyPlaces)', async () => {
    const { h, sent } = cell((q) => (q.includes('placeCard') ? { placeCard: { name: 'Tour Eiffel', point: { lat: 48.85, lon: 2.29 } } } : { saveToMyPlaces: { id: 's1', kind: 'PLACE', name: 'Tour Eiffel' } }));
    expect(await h.run('my-places', 'save', 'PLACE', 'N1', '--json')).toBe(0);
    const save = sent.find((s) => s.query.includes('saveToMyPlaces('))!;
    expect(save.variables).toMatchObject({ input: { kind: 'PLACE', targetId: 'N1', name: 'Tour Eiffel', point: { lat: 48.85, lon: 2.29 } } });
  });

  it('follows with follow(address), its answer the Following the server serves', async () => {
    const { h, sent } = cell(() => ({ follow: { account: { id: 'eu_b', handle: 'bob' }, everywhere: true, universes: [] } }));
    expect(await h.run('accounts', 'follow', '@bob', '--json')).toBe(0);
    expect(sent).toHaveLength(1);
    expect(sent[0].query).toContain('follow(address: $address)');
    expect(sent[0].variables).toEqual({ address: '@bob' });
    expect(h.values.at(-1)).toMatchObject({ account: { id: 'eu_b', handle: 'bob' }, everywhere: true, universes: [] });
  });
});

describe('an agent on the new backend (RFC 7523)', () => {
  it('signs an EdDSA assertion: kid the SHA-256 of its raw public key, iss = sub = the agent, aud the token endpoint, 2 minutes', async () => {
    const { generateKeyPairSync, verify } = await import('node:crypto');
    const { assertionOf, keyIdOf } = await import('../src/sulfur/agent.js');
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const jwt = assertionOf('eu_agent1', privateKey, 'https://eu.api.dev.break.rocks/oauth/token', Date.parse('2026-11-25T10:00:00Z'));
    const [h, p, sig] = jwt.split('.');
    const header = JSON.parse(Buffer.from(h, 'base64url').toString()), claims = JSON.parse(Buffer.from(p, 'base64url').toString());
    const x = (publicKey.export({ format: 'jwk' }) as { x: string }).x;
    expect(header).toEqual({ alg: 'EdDSA', typ: 'JWT', kid: createHash('sha256').update(Buffer.from(x, 'base64url')).digest('hex') });
    expect(keyIdOf(privateKey)).toBe(header.kid);
    // iat 30 s back (a clock a little ahead of the server's), exp 2 minutes ahead.
    expect(claims).toMatchObject({ iss: 'eu_agent1', sub: 'eu_agent1', aud: 'https://eu.api.dev.break.rocks/oauth/token', iat: Date.parse('2026-11-25T10:00:00Z') / 1000 - 30, exp: Date.parse('2026-11-25T10:00:00Z') / 1000 + 120 });
    expect(typeof claims.jti).toBe('string');
    expect(verify(null, Buffer.from(`${h}.${p}`), publicKey, Buffer.from(sig, 'base64url'))).toBe(true);
  });

  it('signs in with the BREAKROCKS_* variables at /oauth/token (jwt-bearer), and acts for its owner', async () => {
    const { generateKeyPairSync } = await import('node:crypto');
    const { privateKey } = generateKeyPairSync('ed25519');
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const sent: { path: string; body: string }[] = [];
    const token = `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: 'eu_owner', act: { sub: 'eu_agent1' } })).toString('base64url')}.s`;
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      sent.push({ path, body: String(init?.body) });
      if (path === '/oauth/token') return Response.json({ access_token: token, token_type: 'Bearer', expires_in: 900 });
      return Response.json({ data: { me: { id: 'eu_owner', tier: 'free', card: { handle: 'owner', name: null } } } });
    }) as typeof globalThis.fetch;
    const h = harness({ fetch, env: { BREAKROCKS_SULFUR_URL: 'https://sulfur.test', BREAKROCKS_BACKEND: 'sulfur', BREAKROCKS_OPERATOR_ID: 'eu_owner', BREAKROCKS_AGENT_ID: 'eu_agent1', BREAKROCKS_AGENT_KEY: pem } });
    expect(await h.run('--env', 'dev', 'whoami', '--json')).toBe(0);
    expect(h.values.at(-1)).toMatchObject({ actor: 'delegated-agent', agentId: 'eu_agent1', account: { id: 'eu_owner' }, session: { method: 'agent' } });
    const grant = new URLSearchParams(sent[0].body);
    expect(sent[0].path).toBe('/oauth/token');
    expect(grant.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    expect(JSON.parse(Buffer.from(grant.get('assertion')!.split('.')[1], 'base64url').toString())).toMatchObject({ iss: 'eu_agent1', aud: 'https://eu.api.dev.break.rocks/oauth/token' });
    expect(h.all()).not.toMatch(/PRIVATE KEY|eyJ/);
  });
});
