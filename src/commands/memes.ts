// Memes (D-921; features/media/memes.feature, contracts/api-v2/memes.graphql, contracts/media.md § Memes): My memes
// (kept, created), a meme created from a file (its SHA-256 first: a meme of the same file is given back, nothing sent; else
// the file is uploaded with the media destination meme, then the meme created), kept, forgotten or deleted, added to the
// meme collection of a universe, and the meme picker of a universe. A meme is sent in a message (--meme) and given as a meme
// reaction (messages react --meme, or the reaction meme:<id>). Lot 2: a meme by its id, the whole meme collection of a
// universe, the platform memes, a meme removed from a meme collection, the featured memes and who adds memes to the meme
// collection of a private universe; a reply with a meme (posts reply --meme); a meme reported as a copyright infringement
// (moderation report meme). Written against the schema the server serves (`served: true`, SERVED), sent as they are.
import { basename } from 'node:path';
import { apiCommand } from '../api/command.js';
import { SERVED } from '../api/graphql.js';
import type { Context } from '../context.js';
import { usageError } from '../errors.js';
import { uuidv7 } from '../ids.js';
import { checkImage, IMAGE_TYPES } from '../media.js';
import type { Command } from '../registry.js';
import { bool, list, object, str } from '../schema.js';
import { sha256Of, sulfurUpload } from '../sulfur/media.js';
import { sulfurApi } from '../sulfur/session.js';
import { doneText, listText, pageText } from './shared.js';

/** A meme file at the request: an image (JPEG, PNG, WebP or GIF) of at most 5 MB (a still meme 2 MB at most, checked by the platform). */
export const MEME_UPLOAD_MAX_BYTES = 5 * 1_000_000;
export const MEME_MAX_ALT = 1000;
export const MEME_MAX_KEYWORDS = 5;
export const MEME_MAX_KEYWORD = 32;

type Meme = { id: string; url?: string | null; width?: number | null; height?: number | null; animated?: boolean; durationMs?: number | null; alt?: string | null; altAutomatic?: boolean; keywords?: string[]; author?: { handle?: string | null } | null; state?: string; removed?: boolean; kept?: boolean };
type MemeCreation = { meme?: Meme | null; uploadRequired?: boolean };
type Picker = { universeId?: string; featured?: Meme[]; popular?: Meme[]; newest?: Meme[]; builtAt?: string };

/**
 * The served schema as the memes commands read it: an account's card (AccountRef) and an image shown with the fields they
 * have always shown, in that order, so that their answers and output schemas stay as they are when the server adds one.
 */
const MEMES = SERVED.view({
  AccountRef: ['id', 'handle', 'displayName', 'kind', 'avatar', 'deleted', 'disappearsAt'],
  Image: ['filters', 'maskedAfterPosting', 'aiGenerated', 'id', 'url', 'widths', 'width', 'height', 'blurhash', 'alt', 'altChanged', 'altSuggested', 'altToReview', 'automaticAlt', 'animated'],
});
const MEME = MEMES.selection('Meme', 1);

/** One line a meme: its id, its state, its kind and size, its author, its alternative text and keywords, whether kept. */
export function memeLine(m: Meme): string {
  if (m.removed) return `[${m.id}]  meme removed`;
  return [
    `[${m.id}]`, m.state && m.state !== 'READY' ? m.state : '', m.animated ? `animated${m.durationMs != null ? ` ${(m.durationMs / 1000).toFixed(1)} s` : ''}` : 'still',
    m.width && m.height ? `${m.width}x${m.height}` : '', m.author?.handle ? `@${m.author.handle}` : '', m.alt ? `${JSON.stringify(m.alt)}${m.altAutomatic ? ' (written by the platform)' : ''}` : '',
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
  (await sulfurApi<{ createMeme: MemeCreation }>(ctx, `mutation($input: CreateMemeInput!, $requestId: ID!) { createMeme(input: $input, requestId: $requestId) { meme ${MEME} uploadRequired } }`, { input, requestId: uuidv7(ctx.now()) })).createMeme;

export const memesList = apiCommand({
  name: 'memes list', summary: 'My memes: those I kept and created',
  description: 'myMemes: the memes kept and created, the most recently kept or created first, 1 to 100 a page (30 by default); a meme removed meanwhile is left out. The memes I created, even forgotten: memes created.',
  served: MEMES, kind: 'query', op: 'myMemes', hide: ['created'], select: `{ items ${MEME} next }`, text: pageText(memeLine),
  examples: ['breakrocks memes list', 'breakrocks memes list --all --json'],
});

export const memesCreated = apiCommand({
  name: 'memes created', summary: 'The memes I created, even those I forgot',
  description: 'myMemes created: the memes the account created, the newest first, even those it took out of My memes (to delete them: memes delete).',
  served: MEMES, kind: 'query', op: 'myMemes', fixed: { created: true }, select: `{ items ${MEME} next }`, text: pageText(memeLine),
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
    if (!r.existing && !r.meme.alt) lines.push('No alternative text given: the platform writes an automatic one (memes show tells it).');
    return lines.join('\n');
  },
  quiet: (r) => r.meme?.id,
};

const memeId = { id: 'The meme (its id)' };
export const memesKeep = apiCommand({
  name: 'memes keep', summary: 'Keep a meme in My memes',
  description: 'keepMeme: a reference, never a copy; keeping it again changes nothing. MEME_NOT_FOUND, MEME_REMOVED, MY_MEMES_FULL.',
  served: MEMES, kind: 'mutation', op: 'keepMeme', positionals: ['id'], descriptions: memeId, select: MEME, dry: true, text: memeText,
  examples: ['breakrocks memes keep 01a166cb-bfff-7237-81a6-fb564222fe97'],
});
export const memesForget = apiCommand({
  name: 'memes forget', summary: 'Take a meme out of My memes (it stays for others)',
  description: 'forgetMeme: out of My memes of the account only; a meme not kept: nothing changes. A meme created stays in memes created.',
  served: MEMES, kind: 'mutation', op: 'forgetMeme', positionals: ['id'], descriptions: memeId, dry: true, text: doneText,
  examples: ['breakrocks memes forget 01a166cb-bfff-7237-81a6-fb564222fe97'],
});
export const memesDelete = apiCommand({
  name: 'memes delete', summary: 'Delete a meme I created, everywhere',
  description: 'deleteMeme, by its author only (MEME_AUTHOR_ONLY): it leaves every meme collection and every My memes, and every message and meme reaction shows it removed within a minute. A meme deleted already: nothing changes.',
  served: MEMES, kind: 'mutation', op: 'deleteMeme', positionals: ['id'], descriptions: memeId, text: doneText,
  confirm: (i) => `Delete the meme ${String(i.id)} everywhere (messages and meme reactions show it removed)?`,
  examples: ['breakrocks memes delete 01a166cb-bfff-7237-81a6-fb564222fe97 --yes'],
});
export const memesAdd = apiCommand({
  name: 'memes add', summary: 'Add a meme to the meme collection of a universe',
  description: 'addMemeToCollection (a sub-universe adds to its first level\'s): a resident of a public universe (MEME_COLLECTION_RESIDENTS_ONLY), a member of a private universe as its owner and admins chose (MEME_COLLECTION_ADDERS_ONLY); adding it again changes nothing. MEME_NOT_FOUND, MEME_REMOVED, UNIVERSE_NOT_FOUND.',
  served: MEMES, kind: 'mutation', op: 'addMemeToCollection', positionals: ['universe', 'id'], descriptions: { universe: 'The universe: its id, or its address (%name)', ...memeId }, select: MEME, dry: true, text: memeText,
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
  served: MEMES, kind: 'query', op: 'memePicker', positionals: ['universe'], descriptions: { universe: 'The universe: its id, or its address (%name)' },
  select: `{ universeId featured ${MEME} popular ${MEME} newest ${MEME} builtAt }`, text: pickerText,
  examples: ['breakrocks memes picker 01a0f2d4-7a3e-7c11-9d2b-5be1c0a2d3e4', 'breakrocks memes picker %france --json'],
});

export const memesShow = apiCommand({
  name: 'memes show', summary: 'A meme by its id, with its alternative text',
  description: 'meme: to any signed-in account (a meme is shared by its nature); none when it does not exist, was refused, or is still being checked and you are not its author; a removed meme: "meme removed" and nothing else. The alternative text is its author\'s, else the automatic one the platform wrote; none yet: not written yet.',
  served: MEMES, kind: 'query', op: 'meme', positionals: ['id'], descriptions: memeId, select: MEME, text: memeText,
  examples: ['breakrocks memes show 01a166cb-bfff-7237-81a6-fb564222fe97', 'breakrocks memes show 01a166cb-bfff-7237-81a6-fb564222fe97 --json'],
});

const onUniverse = { universe: 'The universe: its id, or its address (%name)' };
/** A meme of a meme collection: its line, then who added it (Meme.addedBy, since v192.7.0). */
export const collectionLine = (m: Meme & { addedBy?: { id: string; handle?: string | null } | null }) => `${memeLine(m)}${m.addedBy ? `  added by ${m.addedBy.handle ? `@${m.addedBy.handle}` : m.addedBy.id}` : ''}`;
export const memesCollection = apiCommand({
  name: 'memes collection', summary: 'The whole meme collection of a universe, newest first',
  description: 'universeMemes (a sub-universe answers its first level\'s): 1 to 100 a page (30 by default), each with who added it (to remove one: memes remove); a private universe to its members only. UNIVERSE_NOT_FOUND.',
  served: MEMES, kind: 'query', op: 'universeMemes', positionals: ['universe'], descriptions: onUniverse, select: `{ items ${MEME} next }`, text: pageText(collectionLine),
  examples: ['breakrocks memes collection %france', 'breakrocks memes collection 01a0f2d4-7a3e-7c11-9d2b-5be1c0a2d3e4 --all --json'],
});

export const memesPlatform = apiCommand({
  name: 'memes platform', summary: 'The platform memes, offered in every meme picker',
  description: 'platformMemes: at most 100, in the order the platform team set; made by the platform team, of its own, never an image of a third party; usable without any universe.',
  served: MEMES, kind: 'query', op: 'platformMemes', select: MEME, text: listText(memeLine),
  examples: ['breakrocks memes platform', 'breakrocks memes platform --json'],
});

export const memesRemove = apiCommand({
  name: 'memes remove', summary: 'Remove a meme from the meme collection of a universe',
  description: 'removeMemeFromCollection: the account that added it, without a sanction; a moderator of a public universe with --article (an article of its charter, MEME_REMOVAL_ARTICLE_REQUIRED), a sanction in its moderation log, appealed as the removal of a post; the owner or an admin of a private universe, without an article. Another account: MEME_REMOVAL_MODERATORS_ONLY. A meme not in the meme collection: nothing changes.',
  served: MEMES, kind: 'mutation', op: 'removeMemeFromCollection', positionals: ['universe', 'id'], descriptions: { ...onUniverse, ...memeId, article: 'The article of the charter (a moderator removing the meme of another account)' }, dry: true, text: doneText,
  examples: ['breakrocks memes remove %france 01a166cb-bfff-7237-81a6-fb564222fe97', 'breakrocks memes remove %france 01a166cb-bfff-7237-81a6-fb564222fe97 --article 3'],
});

export const memesFeature = apiCommand({
  name: 'memes feature', summary: 'Set the featured memes of a universe (12 at most)',
  description: 'setFeaturedMemes: its leadership (the owner or an admin of a private universe; FEATURED_MEMES_LEADERSHIP_ONLY), each meme of its meme collection (MEME_NOT_IN_COLLECTION), at most 12 (FEATURED_MEMES_LIMIT); the list given replaces the featured memes. A universe without a leadership has none yet.',
  served: MEMES, kind: 'mutation', op: 'setFeaturedMemes', positionals: ['universe', 'ids'], descriptions: { ...onUniverse, ids: 'The memes (their ids), in their order: 12 at most' }, select: MEME, dry: true, text: listText(memeLine),
  prepare: (i) => { if (Array.isArray(i.ids) && i.ids.length > 12) throw usageError('FEATURED_MEMES_LIMIT', 'A universe has at most 12 featured memes', { max: 12 }); return i; },
  examples: ['breakrocks memes feature %france 01a166cb-bfff-7237-81a6-fb564222fe97 01a166cc-0000-7237-81a6-fb564222fe97', 'breakrocks memes feature %france --dry-run'],
});

type AddersInput = { universe: string; adders?: string; requestId?: string; dryRun?: boolean };
const addersText = (r: unknown) => {
  if (r && typeof r === 'object' && 'dryRun' in r) return `setMemeCollectionAdders (dry run: nothing sent)\n${JSON.stringify(r)}`;
  return r === 'OWNER_AND_ADMINS' || r === 'MEMBERS' ? `Memes added by: ${r === 'OWNER_AND_ADMINS' ? 'the owner and the admins only' : 'every member'} (${r})` : 'A public universe: its residents add memes';
};
/** Who adds memes to the meme collection of a private universe: read (memeCollectionAdders, since v192.7.0), or chosen (setMemeCollectionAdders). */
export const memesAdders: Command<AddersInput, unknown> = {
  name: 'memes adders', summary: 'Who adds memes to a private universe; or choose it',
  description: 'Without a choice: memeCollectionAdders, the choice in force (MEMBERS, the default, or OWNER_AND_ADMINS), read by its members; a public universe: its residents add. With MEMBERS or OWNER_AND_ADMINS: setMemeCollectionAdders, by its owner or an admin (MEME_COLLECTION_ADDERS_ONLY; a public universe: INVALID_REQUEST); the choice in force is answered.',
  api: 'memeCollectionAdders, setMemeCollectionAdders',
  examples: ['breakrocks memes adders %famille', 'breakrocks memes adders %famille OWNER_AND_ADMINS', 'breakrocks memes adders 01a0f2d4-7a3e-7c11-9d2b-5be1c0a2d3e4 MEMBERS --dry-run'],
  input: object({
    universe: str(onUniverse.universe), adders: str('The choice: MEMBERS (every member, the default) or OWNER_AND_ADMINS; none: read it', { enum: ['MEMBERS', 'OWNER_AND_ADMINS'] }),
    requestId: str('An idempotency key (a UUIDv7): a choice sent again with it is made once (one is made when absent)'), dryRun: bool('Tell what would be sent (a choice), without sending anything'),
  }, ['universe']),
  output: { description: 'The choice in force: MEMBERS, OWNER_AND_ADMINS, or null for a public universe' },
  args: { positionals: ['universe', 'adders'] },
  run: async (ctx, i) => {
    if (!i.adders) return (await sulfurApi<{ memeCollectionAdders: string | null }>(ctx, 'query($universe: String!) { memeCollectionAdders(universe: $universe) }', { universe: i.universe })).memeCollectionAdders;
    const vars = { universe: i.universe, adders: i.adders, requestId: i.requestId ?? uuidv7(ctx.now()) };
    if (i.dryRun) return { dryRun: true, operation: 'setMemeCollectionAdders', variables: vars };
    return (await sulfurApi<{ setMemeCollectionAdders: string | null }>(ctx, 'mutation($universe: String!, $adders: MemeCollectionAdders!, $requestId: ID!) { setMemeCollectionAdders(universe: $universe, adders: $adders, requestId: $requestId) }', vars)).setMemeCollectionAdders;
  },
  text: addersText,
};

export const memesCommands = [memesList, memesCreated, memesCreate, memesShow, memesKeep, memesForget, memesDelete, memesAdd, memesRemove, memesCollection, memesPicker, memesPlatform, memesFeature, memesAdders];
