// Memes (D-921 lot 1; features/media/memes.feature, contracts/api-v2/memes.graphql, contracts/media.md § Memes): My memes
// (kept, created), a meme created from a file (its SHA-256 first: a meme of the same file is given back, nothing sent; else
// the file is uploaded with the media destination meme, then the meme created), kept, forgotten or deleted, added to the
// meme collection of a universe, and the meme picker of a universe. A meme is sent in a message (--meme) and given as a meme
// reaction (messages react --meme, or the reaction meme:<id>). The replies with a meme come with server lot 2.
import { basename } from 'node:path';
import { apiCommand } from '../api/command.js';
import { selection } from '../api/graphql.js';
import type { Context } from '../context.js';
import { usageError } from '../errors.js';
import { uuidv7 } from '../ids.js';
import { checkImage, IMAGE_TYPES } from '../media.js';
import type { Command } from '../registry.js';
import { bool, list, object, str } from '../schema.js';
import { api } from '../session.js';
import { sha256Of, sulfurUpload } from '../sulfur/media.js';
import { doneText, pageText } from './shared.js';

/** A meme file at the request: an image (JPEG, PNG, WebP or GIF) of at most 5 MB (a still meme 2 MB at most, checked by the platform). */
export const MEME_UPLOAD_MAX_BYTES = 5 * 1_000_000;
export const MEME_MAX_ALT = 1000;
export const MEME_MAX_KEYWORDS = 5;
export const MEME_MAX_KEYWORD = 32;

type Meme = { id: string; url?: string | null; width?: number | null; height?: number | null; animated?: boolean; durationMs?: number | null; alt?: string | null; keywords?: string[]; author?: { handle?: string | null } | null; state?: string; removed?: boolean; kept?: boolean };
type MemeCreation = { meme?: Meme | null; uploadRequired?: boolean };
type Picker = { universeId?: string; featured?: Meme[]; popular?: Meme[]; newest?: Meme[]; builtAt?: string };

const MEME = selection('Meme', 1);

/** One line a meme: its id, its state, its kind and size, its author, its alternative text and keywords, whether kept. */
export function memeLine(m: Meme): string {
  if (m.removed) return `[${m.id}]  meme removed`;
  return [
    `[${m.id}]`, m.state && m.state !== 'READY' ? m.state : '', m.animated ? `animated${m.durationMs != null ? ` ${(m.durationMs / 1000).toFixed(1)} s` : ''}` : 'still',
    m.width && m.height ? `${m.width}x${m.height}` : '', m.author?.handle ? `@${m.author.handle}` : '', m.alt ? JSON.stringify(m.alt) : '',
    (m.keywords ?? []).length ? (m.keywords ?? []).map((k) => `"${k}"`).join(' ') : '', m.kept ? '(kept)' : '', m.url ?? '',
  ].filter(Boolean).join('  ');
}
const memeText = (r: unknown) => (r ? memeLine(r as Meme) : '(none)');

/** --keywords: repeated or separated by commas; at most 5, each of 1 to 32 characters (MEME_KEYWORDS_INVALID). */
export function keywordsOf(given: string[] | undefined): string[] | undefined {
  if (!given?.length) return undefined;
  const words = [...new Set(given.flatMap((k) => k.split(',')).map((k) => k.trim()).filter(Boolean))];
  const length = (s: string) => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)].length;
  if (words.length > MEME_MAX_KEYWORDS || words.some((k) => length(k) > MEME_MAX_KEYWORD)) throw usageError('MEME_KEYWORDS_INVALID', `A meme has at most ${MEME_MAX_KEYWORDS} keywords, each of 1 to ${MEME_MAX_KEYWORD} characters`, { keywords: words });
  return words.length ? words : undefined;
}

type CreateInput = { file: string; alt?: string; keywords?: string[]; dryRun?: boolean };
type CreateAnswer = MemeCreation & { existing?: boolean; sha256?: string; dryRun?: boolean; file?: Record<string, unknown> };

/** A meme file checked as the platform checks it at the request: its type, its size, its alternative text. */
function checkMemeFile(ctx: Context, i: CreateInput) {
  if (i.alt !== undefined && [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(i.alt)].length > MEME_MAX_ALT) throw usageError('MEME_ALT_TOO_LONG', `The alternative text of a meme has at most ${MEME_MAX_ALT} characters`);
  const image = checkImage(ctx, i.file, undefined, Number.MAX_SAFE_INTEGER, IMAGE_TYPES);
  if (image.bytes > MEME_UPLOAD_MAX_BYTES) throw usageError('MEME_TOO_LARGE', `${i.file}: ${(image.bytes / 1_000_000).toFixed(1)} MB; a meme has at most 5 MB (animated) or 2 MB (still)`, { path: i.file, bytes: image.bytes, max: MEME_UPLOAD_MAX_BYTES });
  return image;
}

const createMeme = async (ctx: Context, input: Record<string, unknown>) =>
  (await api<{ createMeme: MemeCreation }>(ctx, `mutation($input: CreateMemeInput!, $requestId: ID!) { createMeme(input: $input, requestId: $requestId) { meme ${MEME} uploadRequired } }`, { input, requestId: uuidv7(ctx.now()) })).createMeme;

export const memesList = apiCommand({
  name: 'memes list', summary: 'My memes: those I kept and created',
  description: 'myMemes: the memes kept and created, the most recently kept or created first, 1 to 100 a page (30 by default); a meme removed meanwhile is left out. The memes I created, even forgotten: memes created.',
  kind: 'query', op: 'myMemes', hide: ['created'], select: `{ items ${MEME} next }`, text: pageText(memeLine),
  examples: ['breakrocks memes list', 'breakrocks memes list --all --json'],
});

export const memesCreated = apiCommand({
  name: 'memes created', summary: 'The memes I created, even those I forgot',
  description: 'myMemes created: the memes the account created, the newest first, even those it took out of My memes (to delete them: memes delete).',
  kind: 'query', op: 'myMemes', fixed: { created: true }, select: `{ items ${MEME} next }`, text: pageText(memeLine),
  examples: ['breakrocks memes created', 'breakrocks memes created --all --json'],
});

export const memesCreate: Command<CreateInput, CreateAnswer> = {
  name: 'memes create', summary: 'Create a meme from an image file, or find the same one',
  description: 'createMeme: the SHA-256 of the file first; a meme of the same file is given back (kept in My memes, nothing sent nor counted; its alternative text and keywords stay its own). None: the file is sent (requestUpload, the media destination meme), then the meme created with --alt and --keywords. An image JPEG, PNG, WebP or GIF: a still meme of 2 MB at most, an animated one of 5 MB and 6 seconds at most, served as one WebP of 512 pixels at most. A meme being checked is PROCESSING, seen by its author only until READY. Refusals: MEME_TOO_LARGE, MEME_TOO_LONG, MEME_KEYWORDS_INVALID, MEME_ALT_TOO_LONG, MEMES_DAILY_LIMIT, MY_MEMES_FULL, MEDIA_REFUSED, MEME_UPLOAD_INVALID.',
  api: 'createMeme',
  examples: ['breakrocks memes create cat.gif --alt "A cat falls off a table" --keywords cat,fail', 'breakrocks memes create sticker.webp --keywords yes --keywords ok --json', 'breakrocks memes create cat.gif --dry-run'],
  input: object({
    file: str('The image file: JPEG, PNG, WebP or GIF (5 MB at most; a still meme 2 MB)'),
    alt: str(`Its alternative text (${MEME_MAX_ALT} visible characters at most; none: an automatic one)`),
    keywords: list(`Its keywords (${MEME_MAX_KEYWORDS} at most, each of 1 to ${MEME_MAX_KEYWORD} characters): repeat --keywords or separate them by commas`, { type: 'string' }),
    dryRun: bool('Check the file and tell its SHA-256, without sending anything'),
  }, ['file']),
  output: { description: 'The answer of createMeme (meme, uploadRequired), with existing true when a meme of the same file was given back' },
  args: { positionals: ['file'] },
  run: async (ctx, i) => {
    const image = checkMemeFile(ctx, i);
    const keywords = keywordsOf(i.keywords);
    const sha256 = sha256Of(image.path);
    if (i.dryRun) return { dryRun: true, sha256, file: { name: basename(image.path), type: image.type, bytes: image.bytes, width: image.width ?? null, height: image.height ?? null }, ...(i.alt ? { alt: i.alt } : {}), ...(keywords ? { keywords } : {}) } as CreateAnswer;
    const found = await createMeme(ctx, { sha256 });
    if (!found.uploadRequired) return { ...found, existing: true };
    const upload = await sulfurUpload(ctx, image, 'image', 'meme');
    return { ...(await createMeme(ctx, { sha256, upload, ...(i.alt ? { alt: i.alt } : {}), ...(keywords ? { keywords } : {}) })), existing: false };
  },
  text: (r) => {
    if (r.dryRun) return [`createMeme (dry run: nothing sent)`, `sha256 ${r.sha256}`, JSON.stringify(r.file)].join('\n');
    if (!r.meme) return 'No meme answered';
    const lines = [memeLine(r.meme)];
    if (r.existing) lines.push('A meme of the same file existed: given back and kept in My memes (its alternative text and keywords unchanged).');
    else if (r.meme.state === 'PROCESSING') lines.push('Being checked: seen by you only until it is READY.');
    return lines.join('\n');
  },
  quiet: (r) => r.meme?.id,
};

const memeId = { id: 'The meme (its id)' };
export const memesKeep = apiCommand({
  name: 'memes keep', summary: 'Keep a meme in My memes',
  description: 'keepMeme: a reference, never a copy; keeping it again changes nothing. MEME_NOT_FOUND, MEME_REMOVED, MY_MEMES_FULL.',
  kind: 'mutation', op: 'keepMeme', positionals: ['id'], descriptions: memeId, select: MEME, dry: true, text: memeText,
  examples: ['breakrocks memes keep 01a166cb-bfff-7237-81a6-fb564222fe97'],
});
export const memesForget = apiCommand({
  name: 'memes forget', summary: 'Take a meme out of My memes (it stays for others)',
  description: 'forgetMeme: out of My memes of the account only; a meme not kept: nothing changes. A meme created stays in memes created.',
  kind: 'mutation', op: 'forgetMeme', positionals: ['id'], descriptions: memeId, dry: true, text: doneText,
  examples: ['breakrocks memes forget 01a166cb-bfff-7237-81a6-fb564222fe97'],
});
export const memesDelete = apiCommand({
  name: 'memes delete', summary: 'Delete a meme I created, everywhere',
  description: 'deleteMeme, by its author only (MEME_AUTHOR_ONLY): it leaves every meme collection and every My memes, and every message and meme reaction shows it removed within a minute. A meme deleted already: nothing changes.',
  kind: 'mutation', op: 'deleteMeme', positionals: ['id'], descriptions: memeId, text: doneText,
  confirm: (i) => `Delete the meme ${String(i.id)} everywhere (messages and meme reactions show it removed)?`,
  examples: ['breakrocks memes delete 01a166cb-bfff-7237-81a6-fb564222fe97 --yes'],
});
export const memesAdd = apiCommand({
  name: 'memes add', summary: 'Add a meme to the meme collection of a universe',
  description: 'addMemeToCollection (a sub-universe adds to its first level\'s): a resident of a public universe (MEME_COLLECTION_RESIDENTS_ONLY), a member of a private universe as its owner and admins chose (MEME_COLLECTION_ADDERS_ONLY); adding it again changes nothing. MEME_NOT_FOUND, MEME_REMOVED, UNIVERSE_NOT_FOUND.',
  kind: 'mutation', op: 'addMemeToCollection', positionals: ['universe', 'id'], descriptions: { universe: 'The universe: its id, or its address (%name)', ...memeId }, select: MEME, dry: true, text: memeText,
  examples: ['breakrocks memes add 01a0f2d4-7a3e-7c11-9d2b-5be1c0a2d3e4 01a166cb-bfff-7237-81a6-fb564222fe97', 'breakrocks memes add %france 01a166cb-bfff-7237-81a6-fb564222fe97'],
});

export function pickerText(r: unknown): string {
  const p = r as Picker | null;
  if (!p) return '(none)';
  const section = (title: string, memes: Meme[] | undefined) => [`${title} (${memes?.length ?? 0})`, ...(memes ?? []).map((m) => `  ${memeLine(m)}`)];
  return [`Meme picker of the universe ${p.universeId} (built ${p.builtAt})`, ...section('featured', p.featured), ...section('popular', p.popular), ...section('newest', p.newest)].join('\n');
}
export const memesPicker = apiCommand({
  name: 'memes picker', summary: 'The meme picker of a universe: featured, popular, newest',
  description: 'memePicker (a sub-universe answers its first level\'s): its featured memes, its memes most used recently and its newest memes, the same for every reader, rebuilt within 5 minutes (its most used within 20). A private universe to its members only. UNIVERSE_NOT_FOUND.',
  kind: 'query', op: 'memePicker', positionals: ['universe'], descriptions: { universe: 'The universe: its id, or its address (%name)' },
  select: `{ universeId featured ${MEME} popular ${MEME} newest ${MEME} builtAt }`, text: pickerText,
  examples: ['breakrocks memes picker 01a0f2d4-7a3e-7c11-9d2b-5be1c0a2d3e4', 'breakrocks memes picker %france --json'],
});

export const memesCommands = [memesList, memesCreated, memesCreate, memesKeep, memesForget, memesDelete, memesAdd, memesPicker];
