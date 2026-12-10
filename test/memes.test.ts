// Memes (D-921 lot 1): memes list, created, create (the SHA-256 first, then the upload with the media destination meme),
// keep, forget, delete, add, picker; --meme on the message sends; the meme reaction; the MEME_* refusals told clearly.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { refusalText } from '../src/errors.js';
import { last } from './helpers.js';
import { scripted, UUID_V7 } from './scripted.js';

const MEME_ID = 'eu-01a166cb-bfff-7237-81a6-fb564222fe97';
const UNIVERSE_ID = '01a0f2d4-7a3e-7c11-9d2b-5be1c0a2d3e4';
const meme = (over: Record<string, unknown> = {}) => ({ id: MEME_ID, url: '/p/ab/eu-01a1/1/meme.webp', width: 512, height: 384, animated: true, durationMs: 2400, blurhash: null, alt: 'A cat falls', keywords: ['cat', 'fail'], author: { id: 'eu-ada', handle: 'ada' }, createdAt: '2026-12-10T09:00:00.000Z', state: 'READY', removed: false, kept: true, ...over });
const png = (w: number, h: number, size = 64) => { const b = Buffer.alloc(size); Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13]).copy(b); b.write('IHDR', 12, 'ascii'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };
const GRANT = { mediaId: MEME_ID, uploadId: 'up1', form: { url: 'https://media.test/upload', fields: '{"key":"k"}' }, parts: null, expiresAt: '2026-12-10T10:00:00.000Z' };

describe('memes list, created, picker', () => {
  it('list reads myMemes without created, one line a meme', async () => {
    const { h, calls } = scripted({ myMemes: { items: [meme()], next: 'n2' } });
    expect(await h.run('memes', 'list')).toBe(0);
    expect(calls[0].field).toBe('myMemes');
    expect(calls[0].variables).not.toHaveProperty('created');
    expect(h.lines.join('\n')).toBe(`[${MEME_ID}]  animated 2.4 s  512x384  @ada  "A cat falls"  "cat" "fail"  (kept)  /p/ab/eu-01a1/1/meme.webp\nnext: n2`);
  });
  it('created reads myMemes created true', async () => {
    const { h, calls } = scripted({ myMemes: { items: [meme({ kept: false }), { id: 'eu-gone', removed: true }], next: null } });
    expect(await h.run('memes', 'created')).toBe(0);
    expect(calls[0].variables).toMatchObject({ created: true });
    expect(h.lines.join('\n')).toContain('[eu-gone]  meme removed');
  });
  it('picker reads memePicker of a universe by its id', async () => {
    const { h, calls } = scripted({ memePicker: { universeId: UNIVERSE_ID, featured: [meme()], popular: [], newest: [meme({ animated: false, durationMs: null })], builtAt: '2026-12-10T09:05:00.000Z' } });
    expect(await h.run('memes', 'picker', UNIVERSE_ID)).toBe(0);
    expect(calls[0]).toMatchObject({ field: 'memePicker', variables: { universe: UNIVERSE_ID } });
    const out = h.lines.join('\n');
    expect(out).toContain(`Meme picker of the universe ${UNIVERSE_ID}`);
    expect(out).toContain('featured (1)');
    expect(out).toContain('popular (0)');
    expect(out).toContain('still  512x384');
  });
});

describe('memes create', () => {
  it('gives back the meme of the same file: one createMeme with the SHA-256 only, nothing uploaded', async () => {
    const { h, calls } = scripted({ createMeme: { meme: meme(), uploadRequired: false } });
    writeFileSync(join(h.dir, 'cat.png'), png(10, 10));
    expect(await h.run('memes', 'create', 'cat.png', '--alt', 'Other', '--keywords', 'x')).toBe(0);
    expect(calls.map((c) => c.field)).toEqual(['createMeme']);
    expect(calls[0].variables.input).toEqual({ sha256: createHash('sha256').update(png(10, 10)).digest('hex') });
    expect(calls[0].variables.requestId).toMatch(UUID_V7);
    expect(h.lines.join('\n')).toContain('A meme of the same file existed');
  });
  it('uploads the file with the media destination meme, then creates the meme with alt and keywords', async () => {
    let n = 0;
    const { h, calls } = scripted({ createMeme: () => (n++ === 0 ? { meme: null, uploadRequired: true } : { meme: meme({ state: 'PROCESSING' }), uploadRequired: false }), requestUpload: GRANT });
    writeFileSync(join(h.dir, 'cat.png'), png(10, 10));
    expect(await h.run('--json', 'memes', 'create', 'cat.png', '--alt', 'A cat falls', '--keywords', 'cat, fail', '--keywords', 'cat')).toBe(0);
    expect(calls.map((c) => c.field)).toEqual(['createMeme', 'requestUpload', 'POST https://media.test/upload', 'createMeme']);
    const sha256 = createHash('sha256').update(png(10, 10)).digest('hex');
    expect(calls[1].variables.i).toMatchObject({ kind: 'image', type: 'image/png', destination: 'meme', size: 64, sha256 });
    expect(calls[1].variables.i).not.toHaveProperty('scope');
    expect(calls[3].variables.input).toEqual({ sha256, upload: MEME_ID, alt: 'A cat falls', keywords: ['cat', 'fail'] });
    expect(calls[3].variables.requestId).not.toBe(calls[0].variables.requestId);
    expect(last(h)).toMatchObject({ existing: false, uploadRequired: false, meme: { id: MEME_ID, state: 'PROCESSING' } });
  });
  it('checks the file, the keywords and the alternative text before anything is sent', async () => {
    const { h, calls } = scripted();
    writeFileSync(join(h.dir, 'big.png'), png(10, 10, 5_000_001));
    writeFileSync(join(h.dir, 'cat.png'), png(10, 10));
    writeFileSync(join(h.dir, 'note.txt'), 'hello');
    const code = async (...args: string[]) => { await h.run('--json', 'memes', 'create', ...args); return (last(h) as { error: { code: string } }).error.code; };
    expect(await code('big.png')).toBe('MEME_TOO_LARGE');
    expect(await code('note.txt')).toBe('IMAGE_TYPE_NOT_SUPPORTED');
    expect(await code('cat.png', '--keywords', 'a,b,c,d,e,f')).toBe('MEME_KEYWORDS_INVALID');
    expect(await code('cat.png', '--keywords', 'x'.repeat(33))).toBe('MEME_KEYWORDS_INVALID');
    expect(await code('cat.png', '--alt', 'x'.repeat(1001))).toBe('MEME_ALT_TOO_LONG');
    expect(calls).toEqual([]);
  });
  it('--dry-run tells the SHA-256 and sends nothing', async () => {
    const { h, calls } = scripted();
    writeFileSync(join(h.dir, 'cat.png'), png(10, 10));
    expect(await h.run('--json', 'memes', 'create', 'cat.png', '--dry-run')).toBe(0);
    expect(calls).toEqual([]);
    expect(last(h)).toMatchObject({ dryRun: true, sha256: createHash('sha256').update(png(10, 10)).digest('hex'), file: { type: 'image/png', bytes: 64 } });
  });
});

describe('memes keep, forget, delete, add', () => {
  it('keep, forget and add send their operation with the meme and the universe by id', async () => {
    const { h, calls } = scripted({ keepMeme: meme(), forgetMeme: true, addMemeToCollection: meme() });
    expect(await h.run('memes', 'keep', MEME_ID)).toBe(0);
    expect(await h.run('memes', 'forget', MEME_ID)).toBe(0);
    expect(await h.run('memes', 'add', UNIVERSE_ID, MEME_ID)).toBe(0);
    expect(calls.map((c) => c.field)).toEqual(['keepMeme', 'forgetMeme', 'addMemeToCollection']);
    expect(calls[0].variables).toMatchObject({ id: MEME_ID, requestId: expect.stringMatching(UUID_V7) });
    expect(calls[2].variables).toMatchObject({ id: MEME_ID, universe: UNIVERSE_ID });
    expect(h.lines).toContain('done');
  });
  it('delete asks a confirmation, then sends deleteMeme', async () => {
    const { h, calls } = scripted({ deleteMeme: false });
    expect(await h.run('--yes', 'memes', 'delete', MEME_ID)).toBe(0);
    expect(calls[0]).toMatchObject({ field: 'deleteMeme', variables: { id: MEME_ID } });
    expect(h.lines.join('\n')).toBe('nothing changed');
  });
});

describe('a meme in a message, a meme reaction', () => {
  it('--meme sends sendMessage with the meme, alone (no text) or with a text', async () => {
    const { h, calls } = scripted({ sendMessage: { id: 'm1', meme: meme() } });
    expect(await h.run('messages', 'direct', 'send', 'eu-bob', '--meme', MEME_ID)).toBe(0);
    expect(calls[0].field).toBe('sendMessage');
    expect(calls[0].variables.input).toMatchObject({ to: { accountId: 'eu-bob' }, meme: MEME_ID, text: null });
    expect(calls[0].query).toContain('meme {');
    expect(await h.run('discussions', 'send', '%paris&velo', 'So true', '--meme', MEME_ID)).toBe(0);
    expect(calls[1].variables.input).toMatchObject({ to: { channel: '%paris&velo' }, meme: MEME_ID, text: 'So true' });
  });
  it('a meme with an image or a place is refused before anything is sent (MEME_SHAPE)', async () => {
    const { h, calls } = scripted();
    writeFileSync(join(h.dir, 'a.png'), png(10, 10));
    expect(await h.run('--json', 'messages', 'direct', 'send', 'eu-bob', '--meme', MEME_ID, '--image', 'a.png')).toBe(2);
    expect(last(h)).toMatchObject({ error: { code: 'MEME_SHAPE' } });
    expect(await h.run('--json', 'messages', 'groups', 'send', 'g1', '--meme', MEME_ID, '--place-point', '48.85,2.35', '--place-name', 'Here')).toBe(2);
    expect(last(h)).toMatchObject({ error: { code: 'MEME_SHAPE' } });
    expect(calls).toEqual([]);
  });
  it('messages react --meme sends the reaction meme:<id>; the emoji meme:<id> too', async () => {
    const { h, calls } = scripted({ reactToMessage: { id: 'm1', reactions: [{ reaction: `meme:${MEME_ID}`, count: 2 }], myReactions: [`meme:${MEME_ID}`] } });
    expect(await h.run('messages', 'react', 'm1', '--meme', MEME_ID, '--discussion', 'd1')).toBe(0);
    expect(calls[0]).toMatchObject({ field: 'reactToMessage', variables: { messageId: 'm1', reaction: `meme:${MEME_ID}`, discussionId: 'd1' } });
    expect(h.lines.join('\n')).toBe(`m1: meme:${MEME_ID} 2 (yours)`);
    expect(await h.run('messages', 'react', 'm1', `meme:${MEME_ID}`, '--discussion', 'd1')).toBe(0);
    expect(calls[1].variables).toMatchObject({ reaction: `meme:${MEME_ID}` });
    expect(await h.run('--json', 'messages', 'react', 'm1', '👍', '--meme', MEME_ID, '--discussion', 'd1')).toBe(2);
    expect(await h.run('--json', 'messages', 'unreact', 'm1', '--discussion', 'd1')).toBe(2);
    expect(calls).toHaveLength(2);
  });
});

describe('the MEME_* refusals', () => {
  it('are told in clear sentences, with their limits', () => {
    expect(refusalText('MEME_TOO_LARGE', 'MEME_TOO_LARGE', { max: 2_000_000 })).toContain('at most 2 MB here');
    expect(refusalText('MEMES_DAILY_LIMIT', undefined, { max: 50, retryAt: '2026-12-11T00:00:00.000Z' })).toContain('(50): try again from 2026-12-11T00:00:00.000Z');
    expect(refusalText('MY_MEMES_FULL', undefined, '{"max":1000}')).toContain('My memes is full (1000 memes)');
    expect(refusalText('MEME_SHAPE', 'a meme is sent alone or with a text', null)).toContain('never with images');
    expect(refusalText('MEME_AUTHOR_ONLY', undefined, null)).toContain('memes forget');
  });
});
