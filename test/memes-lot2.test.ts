// Memes, lot 2 (D-921), and copyright infringements: memes show, collection, platform, remove, feature, adders; a reply
// with a meme (posts reply --meme); a meme reported, a copyright infringement reported (COPYRIGHT); the counter-notice
// (me measures counter-notice); the inbox telling a meme; the refusals of lot 2 told clearly (REMOVED_FILE).
import { describe, expect, it } from 'vitest';
import { lastOf } from '../src/commands/messaging.js';
import { refusalText, removedFileSentence } from '../src/errors.js';
import { scripted, UUID_V7 } from './scripted.js';

const MEME_ID = 'eu-01a166cb-bfff-7237-81a6-fb564222fe97';
const meme = (over: Record<string, unknown> = {}) => ({ id: MEME_ID, url: '/p/ab/eu-01a1/1/meme.webp', width: 512, height: 384, animated: false, durationMs: null, blurhash: null, alt: 'A cat on a table', altAutomatic: true, keywords: [], author: { id: 'eu-ada', handle: 'ada' }, createdAt: '2026-12-10T09:00:00.000Z', state: 'READY', removed: false, kept: false, ...over });

describe('memes show, collection, platform', () => {
  it('show reads meme by its id, with its alternative text (its author\'s, else the automatic one)', async () => {
    const { h, calls } = scripted({ meme: meme() });
    expect(await h.run('memes', 'show', MEME_ID)).toBe(0);
    expect(calls[0]).toMatchObject({ field: 'meme', variables: { id: MEME_ID } });
    expect(h.lines.join('\n')).toBe(`[${MEME_ID}]  still  512x384  @ada  "A cat on a table" (written by the platform)  /p/ab/eu-01a1/1/meme.webp`);
    const own = scripted({ meme: meme({ alt: 'Mine', altAutomatic: false }) });
    expect(await own.h.run('memes', 'show', MEME_ID)).toBe(0);
    expect(own.h.lines.join('\n')).not.toContain('written by the platform');
  });
  it('collection reads universeMemes of a universe, page by page', async () => {
    const { h, calls } = scripted({ universeMemes: { items: [meme(), { id: 'eu-gone', removed: true }], next: 'n2' } });
    expect(await h.run('memes', 'collection', '%paris')).toBe(0);
    expect(calls[0]).toMatchObject({ field: 'universeMemes', variables: { universe: '%paris' } });
    expect(h.lines.join('\n')).toContain('[eu-gone]  meme removed\nnext: n2');
    expect(calls[0].query).toContain('addedBy');
  });
  it('collection tells who added a meme once the server serves it', async () => {
    const { collectionLine } = await import('../src/commands/memes.js');
    expect(collectionLine({ ...meme(), addedBy: { id: 'eu-bob', handle: 'bob' } })).toMatch(/  added by @bob$/);
    expect(collectionLine(meme())).not.toContain('added by');
  });
  it('platform reads platformMemes, one line a meme', async () => {
    const { h, calls } = scripted({ platformMemes: [meme({ author: null })] });
    expect(await h.run('memes', 'platform')).toBe(0);
    expect(calls[0].field).toBe('platformMemes');
    expect(h.lines).toHaveLength(1);
  });
});

describe('memes remove, feature, adders', () => {
  it('remove sends removeMemeFromCollection with the article of the charter', async () => {
    const { h, calls } = scripted({ removeMemeFromCollection: true });
    expect(await h.run('memes', 'remove', '%paris', MEME_ID, '--article', '3')).toBe(0);
    expect(calls[0]).toMatchObject({ field: 'removeMemeFromCollection', variables: { universe: '%paris', id: MEME_ID, article: 3 } });
    expect(calls[0].variables.requestId).toMatch(UUID_V7);
  });
  it('feature sets the featured memes in their order; more than 12 refused before anything is sent', async () => {
    const { h, calls } = scripted({ setFeaturedMemes: [meme()] });
    expect(await h.run('memes', 'feature', '%paris', MEME_ID, 'eu-b')).toBe(0);
    expect(calls[0]).toMatchObject({ field: 'setFeaturedMemes', variables: { universe: '%paris', ids: [MEME_ID, 'eu-b'] } });
    const many = scripted();
    expect(await many.h.run('memes', 'feature', '%paris', ...Array.from({ length: 13 }, (_, n) => `eu-${n}`))).toBe(2);
    expect(many.calls).toHaveLength(0);
    expect(many.h.errors.join('\n')).toContain('FEATURED_MEMES_LIMIT');
  });
  it('adders chooses who adds memes to a private universe and tells the choice', async () => {
    const { h, calls } = scripted({ setMemeCollectionAdders: 'OWNER_AND_ADMINS' });
    expect(await h.run('memes', 'adders', '%famille', 'OWNER_AND_ADMINS')).toBe(0);
    expect(calls[0]).toMatchObject({ field: 'setMemeCollectionAdders', variables: { universe: '%famille', adders: 'OWNER_AND_ADMINS' } });
    expect(h.lines.join('\n')).toBe('Memes added by: the owner and the admins only (OWNER_AND_ADMINS)');
  });
  it('adders without a choice reads memeCollectionAdders', async () => {
    const { h, calls } = scripted({ memeCollectionAdders: 'MEMBERS' });
    expect(await h.run('memes', 'adders', '%famille')).toBe(0);
    expect(calls[0]).toMatchObject({ field: 'memeCollectionAdders', variables: { universe: '%famille' } });
    expect(h.lines.join('\n')).toContain('every member');
  });
  it('adders --dry-run sends nothing', async () => {
    const { h, calls } = scripted();
    expect(await h.run('--json', 'memes', 'adders', '%famille', 'MEMBERS', '--dry-run')).toBe(0);
    expect(calls).toHaveLength(0);
    expect(h.values.at(-1)).toMatchObject({ dryRun: true, variables: { universe: '%famille', adders: 'MEMBERS' } });
  });
});

describe('posts reply --meme', () => {
  it('a meme alone: the dry run tells it, no text needed', async () => {
    const { h, calls } = scripted();
    expect(await h.run('--json', 'posts', 'reply', 'eu-p1', '--meme', MEME_ID, '--dry-run')).toBe(0);
    expect(calls).toHaveLength(0);
    expect(h.values.at(-1)).toMatchObject({ dryRun: true, operation: 'replyTo', id: 'eu-p1', text: '', meme: MEME_ID });
  });
  it('never with an image (MEME_SHAPE), checked before anything is sent', async () => {
    const { h, calls } = scripted();
    expect(await h.run('posts', 'reply', 'eu-p1', 'So true', '--meme', MEME_ID, '--image', 'a.png')).toBe(2);
    expect(calls).toHaveLength(0);
    expect(h.errors.join('\n')).toContain('MEME_SHAPE');
  });
  it('sends replyTo(meme), a meme with a text, and a meme alone with an empty text', async () => {
    const { h, calls } = scripted({ replyTo: { id: 'eu-r1' } });
    expect(await h.run('posts', 'reply', 'eu-p1', 'So true', '--meme', MEME_ID)).toBe(0);
    expect(calls.at(-1)).toMatchObject({ field: 'replyTo', variables: { postId: 'eu-p1', text: 'So true', meme: MEME_ID } });
    expect(calls.filter((c) => c.field === 'requestUpload')).toHaveLength(0);
    const alone = scripted({ replyTo: { id: 'eu-r2' } });
    expect(await alone.h.run('posts', 'reply', 'eu-p1', '--meme', MEME_ID)).toBe(0);
    expect(alone.calls.at(-1)).toMatchObject({ field: 'replyTo', variables: { text: '', meme: MEME_ID } });
  });
  it('a reply without a meme sends no meme', async () => {
    const { h, calls } = scripted({ replyTo: { id: 'eu-r1' } });
    expect(await h.run('posts', 'reply', 'eu-p1', 'Bien vu')).toBe(0);
    expect(calls.at(-1)?.field).toBe('replyTo');
    expect(calls.at(-1)?.variables.meme ?? null).toBeNull();
  });
  it('a reply line tells its meme', async () => {
    const { h } = scripted({ replies: { items: [{ id: 'eu-r1', createdAt: '2026-12-10T09:00:00.000Z', author: { handle: 'bob' }, text: '', meme: { id: MEME_ID, removed: false } }, { id: 'eu-r2', author: { handle: 'eve' }, text: 'Ha', meme: { id: 'eu-x', removed: true } }], next: null } });
    expect(await h.run('accounts', 'replies', 'eu-bob')).toBe(0);
    const out = h.lines.join('\n');
    expect(out).toContain(`meme: ${MEME_ID}`);
    expect(out).toContain('Ha  meme removed');
  });
});

describe('a copyright infringement reported', () => {
  it('COPYRIGHT needs --good-faith, checked before anything is sent', async () => {
    const { h, calls } = scripted();
    expect(await h.run('moderation', 'report', 'meme', MEME_ID, '--reason', 'COPYRIGHT', '--details', 'My photo')).toBe(2);
    expect(calls).toHaveLength(0);
    expect(h.errors.join('\n')).toContain('REPORT_GOOD_FAITH_REQUIRED');
  });
  it('COPYRIGHT only on a content that may carry an image, a meme, a clip or a video', async () => {
    const { h, calls } = scripted();
    expect(await h.run('moderation', 'report', 'route', 'r1', '--reason', 'COPYRIGHT', '--good-faith')).toBe(2);
    expect(calls).toHaveLength(0);
    expect(h.errors.join('\n')).toContain('REPORT_REASON_NOT_ALLOWED');
  });
  it('a post reported as a copyright infringement, with the good-faith declaration and the work named', async () => {
    const { h, calls } = scripted({ report: { id: 'rep1' } });
    expect(await h.run('moderation', 'report', 'post', 'eu-p1', '--reason', 'COPYRIGHT', '--good-faith', '--details', 'My photo, taken in 2024')).toBe(0);
    expect(calls.at(-1)).toMatchObject({ field: 'report', variables: { t: { kind: 'POST', postId: 'eu-p1' }, reason: 'COPYRIGHT', goodFaith: true, details: 'My photo, taken in 2024' } });
  });
  it('a meme reported: the target MEME, with the universe of its meme collection when given', async () => {
    const { h, calls } = scripted({ report: { id: 'rep1' } });
    expect(await h.run('moderation', 'report', 'meme', MEME_ID, '--universe', '%paris', '--reason', 'OFF_TOPIC')).toBe(0);
    expect(calls.at(-1)).toMatchObject({ field: 'report', variables: { t: { kind: 'MEME', memeId: MEME_ID, universe: '%paris' }, reason: 'OFF_TOPIC' } });
    const copyright = scripted({ report: { id: 'rep2' } });
    expect(await copyright.h.run('moderation', 'report', 'meme', MEME_ID, '--reason', 'COPYRIGHT', '--good-faith', '--details', 'My photo, taken in 2024')).toBe(0);
    expect(copyright.calls.at(-1)).toMatchObject({ field: 'report', variables: { t: { kind: 'MEME', memeId: MEME_ID }, reason: 'COPYRIGHT', goodFaith: true } });
  });
  it('--universe is for a meme only', async () => {
    const { h, calls } = scripted();
    expect(await h.run('moderation', 'report', 'post', 'eu-p1', '--universe', '%paris', '--reason', 'OFF_TOPIC')).toBe(2);
    expect(calls).toHaveLength(0);
  });
});

describe('me measures counter-notice', () => {
  it('carries the good-faith declaration (COUNTER_NOTICE_GOOD_FAITH_REQUIRED), checked before anything is sent', async () => {
    const { h, calls } = scripted();
    expect(await h.run('me', 'measures', 'counter-notice', 'ms1', '--text', 'A parody', '--yes')).toBe(2);
    expect(calls).toHaveLength(0);
    expect(h.errors.join('\n')).toContain('COUNTER_NOTICE_GOOD_FAITH_REQUIRED');
  });
  it('a text of 2,000 characters at most', async () => {
    const { h, calls } = scripted();
    expect(await h.run('me', 'measures', 'counter-notice', 'ms1', '--good-faith', '--text', 'x'.repeat(2001), '--yes')).toBe(2);
    expect(calls).toHaveLength(0);
    expect(h.errors.join('\n')).toContain('PLATFORM_APPEAL_TEXT_TOO_LONG');
  });
  it('the dry run tells fileCounterNotice with goodFaith true', async () => {
    const { h, calls } = scripted();
    expect(await h.run('--json', 'me', 'measures', 'counter-notice', 'ms1', '--good-faith', '--text', 'A parody', '--dry-run')).toBe(0);
    expect(calls).toHaveLength(0);
    expect(h.values.at(-1)).toMatchObject({ variables: { measureId: 'ms1', text: 'A parody', goodFaith: true } });
  });
  it('sends fileCounterNotice and tells the counter-notice open', async () => {
    const { h, calls } = scripted({ fileCounterNotice: { id: 'ms1', kind: 'CONTENT_REMOVAL', targetKind: 'MEME', startsAt: '2026-12-10T09:00:00.000Z', copyrightWork: 'Poster, 2024', counterNoticeOpen: false, appeal: { status: 'OPEN', outcome: null } } });
    expect(await h.run('me', 'measures', 'counter-notice', 'ms1', '--good-faith', '--text', 'A parody', '--yes')).toBe(0);
    expect(calls.at(-1)).toMatchObject({ field: 'fileCounterNotice', variables: { measureId: 'ms1', text: 'A parody', goodFaith: true } });
    expect(calls.at(-1)?.variables.requestId).toMatch(UUID_V7);
    const out = h.lines.join('\n');
    expect(out).toContain('a meme');
    expect(out).toContain('work: "Poster, 2024"');
    expect(out).toContain('counter-notice OPEN');
  });
  it('me measures offers the counter-notice only while it is open, with the work and until when', async () => {
    const removal = { id: 'ms1', kind: 'CONTENT_REMOVAL', targetKind: 'MEME', startsAt: '2026-12-10T09:00:00.000Z', copyrightWork: 'Poster, 2024', appealableUntil: '2027-06-10T09:00:00.000Z', appeal: null };
    const { h } = scripted({ myPlatformMeasures: { items: [{ ...removal, counterNoticeOpen: true, counterNoticeUntil: '2027-06-10T09:00:00.000Z' }, { ...removal, id: 'ms2', counterNoticeOpen: false, counterNoticeUntil: null }, { id: 'ms3', kind: 'CONTENT_REMOVAL', targetKind: 'POST', startsAt: '2026-12-10T09:00:00.000Z', counterNoticeOpen: false, appealableUntil: '2027-06-10T09:00:00.000Z', appeal: null }], next: null } });
    expect(await h.run('me', 'measures')).toBe(0);
    const [open, closed, other] = h.lines.join('\n').split('\n');
    expect(open).toContain('work: "Poster, 2024"  counter-notice until 2027-06-10T09:00:00.000Z (me measures counter-notice ms1 --good-faith)');
    expect(closed).not.toContain('counter-notice');
    expect(closed).not.toContain('appealable');
    expect(other).toContain('appealable until 2027-06-10T09:00:00.000Z');
  });
  it('an ordinary appeal of a copyright removal is pointed to the counter-notice', () => {
    expect(refusalText('PLATFORM_APPEAL_NOT_AVAILABLE', 'PLATFORM_APPEAL_NOT_AVAILABLE', { use: 'fileCounterNotice', measureId: 'ms1' })).toContain('breakrocks me measures counter-notice ms1 --good-faith');
    expect(refusalText('PLATFORM_APPEAL_NOT_AVAILABLE', 'An authority order', {})).toBe('An authority order');
  });
});

describe('the inbox and the refusals of lot 2', () => {
  it('tells a meme: MEME, with its text if any', () => {
    const item = { kind: 'CONVERSATION', lastAt: '2026-12-10T09:00:00.000Z', unread: false };
    expect(lastOf({ ...item, lastKind: 'MEME', lastText: '' })).toBe('[meme]');
    expect(lastOf({ ...item, lastKind: 'TEXT', lastText: 'Hi' })).toBe('"Hi"');
    expect(lastOf({ ...item, lastKind: 'MEME', lastText: 'So true', lastFromMe: true })).toBe('me: [meme] "So true"');
    expect(lastOf({ ...item, lastKind: 'TEXT', lastText: 'Hello' })).toBe('"Hello"');
    expect(lastOf({ ...item, lastKind: 'IMAGES', lastText: '' })).toBe('[images]');
  });
  it('messages inbox prints one line an item', async () => {
    const { h } = scripted({ inbox: { items: [{ kind: 'CONVERSATION', account: { id: 'eu-bob', handle: 'bob' }, lastAt: '2026-12-10T09:00:00.000Z', lastFromMe: false, lastKind: 'MEME', lastText: '', mutedByMe: false, unread: true }], next: null } });
    expect(await h.run('messages', 'inbox')).toBe(0);
    expect(h.lines.join('\n')).toBe('*  @bob  2026-12-10T09:00:00.000Z  [meme]');
  });
  it('tells REMOVED_FILE, the counter-notice refusals', () => {
    expect(removedFileSentence('REMOVED_FILE')).toContain('the platform team removed');
    expect(removedFileSentence('removed_file')).toContain('counter-notice granted');
    expect(removedFileSentence('SCAN')).toBeUndefined();
    expect(refusalText('MEDIA_REFUSED', 'MEDIA_REFUSED', { reason: 'REMOVED_FILE' })).toContain('the platform team removed');
    expect(refusalText('MEDIA_REFUSED', 'Refused by the scan', { reason: 'SCAN' })).toBe('Refused by the scan');
    expect(refusalText('COUNTER_NOTICE_NOT_AVAILABLE', undefined, {})).toContain('only a removal for a copyright infringement');
    expect(refusalText('COUNTER_NOTICE_GOOD_FAITH_REQUIRED', undefined, {})).toContain('good-faith declaration');
  });
});
