// Reading the platform: posts, feeds, universes, Explore, the
// time column, the live line, accounts, the life of a universe, notifications, the export of a
// universe, a post rendered as plain text. Never more than the reader may read: the refusals are the
// app's (PRIVATE_UNIVERSE_NOT_FOUND, AGENT_OPERATOR_NO_SOCIAL_INTERACTIONS…). No search: the API has none.
import { discussionLine, type DiscussionView } from './discussions.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { apiCommand } from '../api/command.js';
import { outputSchema, selection } from '../api/graphql.js';
import type { Context } from '../context.js';
import { usageError } from '../errors.js';
import { licenseLine } from '../media.js';
import { renderText } from '../render.js';
import type { Command } from '../registry.js';
import { bool, int, list, object, openObject, str } from '../schema.js';
import { uuidv7 } from '../ids.js';
import { describeTerritory } from './geo.js';
import { WATCH_PROPERTIES, watchItems, type LiveSource, type WatchInput } from '../watch.js';
import { localPath } from '../local-files.js';
import { sulfurApi } from '../sulfur/session.js';

/** The Event API channels of a reading, from watch (its lease: 10 minutes, renewed by --watch): an address, or a channel of a private universe. */
export const liveOf = (ctx: Context, target: { address?: string | null; channel?: string }, types: string[], match: (e: Record<string, unknown>) => boolean = () => true): LiveSource => ({
  channels: async () => ((await sulfurApi<{ watch: { eventChannels: { eventChannel: string }[] } | null }>(ctx, 'mutation($a: String, $c: String) { watch(address: $a, channel: $c) { eventChannels { eventChannel shard } until } }', { a: target.address ?? null, c: target.channel ?? null })).watch?.eventChannels ?? []).map((c) => c.eventChannel),
  matches: (e) => types.includes(e.type) && match(e),
});
/** The channel of the account: /users/<account id>. */
export const accountChannel = (types: string[], match: (e: Record<string, unknown>) => boolean = () => true): LiveSource => ({ channels: async (id) => [`/users/${id}`], matches: (e) => types.includes(e.type) && match(e) });

type MediaOfPost = { url?: string; license?: string | null; attribution?: string | null } | null;
type Post = { id: string; createdAt: string; kind: string; authorRole?: string | null; viewCount?: number | null; moment?: string | null; projectOf?: { id: string; title?: string } | null; digestOf?: string | null; language?: string | null; clip?: MediaOfPost; longVideo?: MediaOfPost; display: string; author: { handle: string; id: string }; universe: string; url: string; images: { url: string; alt?: string | null }[]; link?: { url: string; title?: string | null } | null; replyCount: number; likeCount: number; repostCount: number; tags: string[] };
type Page<T> = { items: T[]; next: string | null; [k: string]: unknown };

const POST = selection('Post', 1);
const PAGE_OF_POSTS = `{ items ${POST} next reason }`;
const postsOutput = outputSchema('PostPage', 2);

/** "2h", "30m", "7d", "45s", or a date (ISO 8601): the instant it names (INVALID_INPUT otherwise). */
export function instantOf(value: string, now: number): number {
  const m = /^(\d+)\s*(s|m|h|d|w)$/.exec(value.trim());
  if (m) return now - Number(m[1]) * { s: 1, m: 60, h: 3600, d: 86400, w: 604800 }[m[2] as 's']! * 1000;
  const at = Date.parse(value);
  if (!Number.isFinite(at)) throw usageError('INVALID_INPUT', `"${value}" is neither a duration (2h, 30m, 7d) nor a date`);
  return at;
}

type ListInput = { address: string; filter?: string; limit?: number; after?: string; all?: boolean; max?: number; since?: string; until?: string; kind?: 'post' | 'clip'; language?: string } & WatchInput;
const filterProps = {
  since: str('Only the posts after this: a duration (2h, 30m, 7d) or a date'),
  until: str('Only the posts before this: a duration or a date'),
  kind: str('Only posts without a clip (post), or with a clip (clip)', { enum: ['post', 'clip'] }),
  language: str('Only the posts in this language (fr, en…)'),
};

/** Reads pages of posts, the filters of the command applied (the API gives the newest first). */
async function readPosts(ctx: Context, read: (after: string | null) => Promise<Page<Post>>, input: { after?: string; all?: boolean; max?: number; since?: string; until?: string; kind?: string; language?: string }): Promise<Page<Post>> {
  const since = input.since ? instantOf(input.since, ctx.now()) : undefined;
  const until = input.until ? instantOf(input.until, ctx.now()) : undefined;
  const keep = (p: Post) => {
    const at = Date.parse(p.createdAt);
    return (since === undefined || at >= since) && (until === undefined || at <= until)
      && (!input.kind || (input.kind === 'clip') === !!p.clip) && (!input.language || p.language === input.language);
  };
  const items: Post[] = [];
  let next: string | null = input.after ?? null;
  let extra: Record<string, unknown> = {};
  for (let page = 0; page < (input.all ? input.max ?? 10 : 1); page++) {
    const answer = await read(next);
    const { items: got, next: after, ...rest } = answer;
    extra = rest;
    items.push(...got.filter(keep));
    next = after;
    if (!next || (since !== undefined && got.some((p) => Date.parse(p.createdAt) < since))) break;
  }
  return { ...extra, items, next };
}

export const postsList: Command<ListInput, unknown> = {
  name: 'posts list', summary: 'The posts of an address: a universe, a sub-universe, a tag, an account (posts)',
  description: 'Any address of navigation: %universe, %universe/sub, %universe#tag, #tag, @handle. --since, --until, --kind and --language filter the pages read. --watch reads again and writes each new post.',
  examples: ['breakrocks posts list %france/paris#sport --limit 20', 'breakrocks posts list @alice --since 2h --json', 'breakrocks posts list %test-village-sport --watch --jsonl --interval 15'],
  input: object({
    address: str('The address: %universe, %universe/sub, %universe#tag, #tag, @handle'),
    filter: str('The feed filter of a universe', { enum: ['ALL', 'DISCUSSED', 'LEADERSHIP', 'PROJECTS', 'SUB_UNIVERSES'] }),
    limit: int('Posts per page', { minimum: 1, maximum: 100 }), after: str('The cursor of the next page'),
    all: bool('Follow the pages (bounded by --max)'), max: int('Pages at most with --all', { minimum: 1, maximum: 100, default: 10 }),
    ...filterProps, ...WATCH_PROPERTIES,
  }, ['address']),
  output: postsOutput, args: { positionals: ['address'] },
  run: async (ctx, input) => {
    const read = async (after: string | null) => (await sulfurApi<{ posts: Page<Post> }>(ctx, `query($a: String!, $after: String, $f: PostsFilter, $l: Int) { posts(address: $a, after: $after, filter: $f, limit: $l) ${PAGE_OF_POSTS} }`, { a: input.address, after, f: input.filter ?? null, l: input.limit ?? null })).posts;
    if (input.watch) return watchItems(ctx, input, async () => (await readPosts(ctx, read, { ...input, after: undefined, all: false })).items, (p) => p.id, liveOf(ctx, { address: input.address }, ['posts.new']));
    return readPosts(ctx, read, input);
  },
  text: (r) => renderPosts(r),
};

/** The role of the author of a post (LEADERSHIP, MODERATOR) beside its handle. */
const postMarks = (p: Post) => (p.authorRole ? ` (${p.authorRole.toLowerCase()})` : '');
/** What a post tells beside its text: its views, its moment, the project or the digest it is. */
const postFacts = (p: Post) => [p.viewCount != null ? `${p.viewCount} views` : '', p.moment ? `moment: ${p.moment}` : '', p.projectOf ? `project of ${p.projectOf.title ?? p.projectOf.id}` : '', p.digestOf ? `digest of ${p.digestOf}` : ''].filter(Boolean).map((x) => `  ${x}`).join('');

/** Posts as plain text: author (and role), place, date, views, moment, text. */
export function renderPosts(r: unknown): string {
  const page = r as Page<Post> & { watched?: boolean };
  if (page.watched) return `Watched: ${JSON.stringify(r)}`;
  if (!page.items?.length) return '(no post)';
  return [...page.items.map((p) => `@${p.author?.handle}${postMarks(p)} in ${p.universe}, ${p.createdAt}  [${p.id}]${postFacts(p)}\n${p.display}${p.images?.length ? `\n${p.images.map((i) => `[image] ${i.url}`).join('\n')}` : ''}${mediaLicenseOf(p) ? `\n[media license] ${mediaLicenseOf(p)}` : ''}`), ...(page.next ? [`next: ${page.next}`] : [])].join('\n\n');
}

/** The line of the media license of the video of a post (its clip or its long video; specs v101.8.0): "CC BY · Jane Doe"; none: undefined. */
export const mediaLicenseOf = (p: { clip?: MediaOfPost; longVideo?: MediaOfPost } | null | undefined) => licenseLine(p?.clip) ?? licenseLine(p?.longVideo);

export const postsShow: Command<{ id: string; thread?: boolean; reposts?: boolean; replies?: boolean }, unknown> = {
  name: 'posts show', summary: 'A post; with --thread its thread, --reposts its reposts', examples: ['breakrocks posts show 01a166cb-bfff-7237-81a6-fb564222fe97 --thread'],
  input: object({ id: str('The id of the post'), thread: bool('Its thread (the root and the replies)'), replies: bool('Its replies (same as --thread)'), reposts: bool('Its reposts') }, ['id']),
  output: openObject({ post: outputSchema('Post', 1), thread: outputSchema('Thread', 2), reposts: postsOutput }), args: { positionals: ['id'] },
  run: async (ctx, { id, thread, replies, reposts }) => {
    const parts = [`post(id: $id) ${POST}`];
    if (thread || replies) parts.push(`thread(postId: $id) { root { id } items ${POST} next }`);
    if (reposts) parts.push(`reposts(postId: $id) ${PAGE_OF_POSTS}`);
    return sulfurApi(ctx, `query($id: ID!) { ${parts.join(' ')} }`, { id });
  },
  // The plain text of every field, then the line of the media license of its video, as shown under it.
  text: (r) => { const line = mediaLicenseOf((r as { post?: Post | null }).post); return [renderText(r), ...(line ? [`media license: ${line}`] : [])].join('\n'); },
  quiet: () => undefined,
};

type FeedInput = { new?: boolean; clips?: boolean; address?: string; since?: string; after?: string; all?: boolean; max?: number; limit?: number } & WatchInput;

export const feed: Command<FeedInput, unknown> = {
  name: 'feed', summary: 'The feed of the account (timeline); --clips its clips, --new what is new since --since',
  description: '--new answers newPosts (how many posts are new, by whom) since --since (default 1h), in an --address or the timeline. --watch reads the feed again and writes each new post.',
  examples: ['breakrocks posts feed', 'breakrocks posts feed --clips --address %gaming', 'breakrocks posts feed --new --since 30m', 'breakrocks posts feed --watch --jsonl'],
  input: object({
    new: bool('How many posts are new (newPosts)'), clips: bool('The clips (an address: its posts filtered CLIPS; else clipFeedSequence)'), address: str('An address, for --clips and --new'), since: str('Since when, for --new (2h, 30m, a date)', { default: '1h' }),
    after: str('The cursor of the next page'), all: bool('Follow the pages'), max: int('Pages at most with --all', { minimum: 1, maximum: 100, default: 10 }), limit: int('Clips per page', { minimum: 1, maximum: 100 }),
    ...WATCH_PROPERTIES,
  }),
  output: openObject({ items: list('Posts', outputSchema('Post', 1)), next: { type: ['string', 'null'] }, count: int('With --new: posts new'), authors: list('With --new: their authors') }),
  run: async (ctx, input) => {
    if (input.new) {
      const since = new Date(instantOf(input.since ?? '1h', ctx.now())).toISOString();
      return (await sulfurApi<{ newPosts: unknown }>(ctx, 'query($a: String, $s: AWSDateTime) { newPosts(address: $a, since: $s) { count authors { id handle displayName kind } } }', { a: input.address ?? null, s: since })).newPosts;
    }
    // The clips of an address are its posts filtered CLIPS; the account's are the sequence of For You, its items' posts.
    const clipsOf = async (after: string | null): Promise<Page<Post>> => {
      if (input.address) return (await sulfurApi<{ posts: Page<Post> }>(ctx, `query($a: String!, $after: String, $l: Int) { posts(address: $a, filter: CLIPS, after: $after, limit: $l) ${PAGE_OF_POSTS} }`, { a: input.address, after, l: input.limit ?? null })).posts;
      const page = (await sulfurApi<{ clipFeedSequence: { items: { post: Post }[]; next: string | null } }>(ctx, `query($after: String, $l: Int) { clipFeedSequence(after: $after, limit: $l) { items { post ${POST} } next } }`, { after, l: input.limit ?? null })).clipFeedSequence;
      return { items: page.items.map((i) => i.post), next: page.next };
    };
    const read = input.clips ? clipsOf
      : async (after: string | null) => (await sulfurApi<{ timeline: Page<Post> }>(ctx, `query($after: String) { timeline(after: $after) ${PAGE_OF_POSTS} }`, { after })).timeline;
    if (input.watch) return watchItems(ctx, input, async () => (await read(null)).items, (p) => p.id, input.clips ? liveOf(ctx, { address: input.address ?? null }, ['posts.new']) : liveOf(ctx, {}, ['timeline.new']));
    return readPosts(ctx, read, input);
  },
  text: (r) => ((r as { count?: number }).count !== undefined ? `${(r as { count: number }).count} new post(s)` : renderPosts(r)),
};

/** The page of a universe: its fields down to 2, its pages without their documents (universes page get --document reads one). */
const UNIVERSE = selection('Universe', 2).replace(`pages ${selection('PageOfUniverse', 1)}`, 'pages { kind name order hidden removed version url }')
  // The universe theme trial and the draft preview without their documents.
  .replace(`themeTrial ${selection('UniverseThemeTrial', 1)}`, 'themeTrial { draftId version startedAt endsAt startedBy { id handle } }')
  .replace(`myDraftPreview ${selection('DraftPreview', 1)}`, 'myDraftPreview { draftId version endsAt }')
  // The whole statement of a declaration found false (its owner and admins), a field of the server's beyond API v2.
  .replace(/}$/, ' declarationStatement }');

type UniverseShow = { universe: Record<string, unknown>; theme?: unknown; governance?: unknown; members?: unknown };

export const universesShow: Command<{ universe: string; members?: boolean }, UniverseShow> = {
  name: 'universes show', summary: 'The page of a universe: display, field, theme and its origin, theme trial, layout, governance, residents, pinned rules, territory, pages, proposals waiting for support',
  examples: ['breakrocks universes show %test-village-multisport', 'breakrocks universes show %france --members --json'],
  input: object({ universe: str('The universe (%name)'), members: bool('Its members (universeMembers, first page)') }, ['universe']),
  output: openObject({ universe: outputSchema('Universe', 2), theme: outputSchema('Theme', 2), governance: outputSchema('UniverseGovernance', 1), members: outputSchema('UniverseMemberPage', 1) }),
  args: { positionals: ['universe'] },
  run: async (ctx, { universe, members }) => {
    const data = await sulfurApi<{ universe: Record<string, unknown> & { themeRef?: { universe: string; name: string } } }>(ctx, `query($n: String!) { universe(name: $n) ${UNIVERSE} }`, { n: universe });
    if (!data.universe) throw usageError('UNIVERSE_NOT_FOUND', `No universe ${universe}`, { universe });
    const out: UniverseShow = { universe: data.universe };
    const ref = data.universe.themeRef;
    const tasks: Promise<void>[] = [];
    if (ref) tasks.push(sulfurApi<{ theme: unknown }>(ctx, `query($u: String!, $n: String!, $in: String) { theme(universe: $u, name: $n, appliedIn: $in) ${selection('Theme', 2)} }`, { u: ref.universe, n: ref.name, in: universe }).then((r) => { out.theme = r.theme; }).catch((e) => { out.theme = { error: (e as { code?: string }).code }; }));
    tasks.push(sulfurApi<{ universeGovernance: unknown }>(ctx, `query($u: String!) { universeGovernance(universe: $u) ${selection('UniverseGovernance', 1)} }`, { u: universe }).then((r) => { out.governance = r.universeGovernance; }).catch((e) => { out.governance = { error: (e as { code?: string }).code }; }));
    if (members) tasks.push(sulfurApi<{ universeMembers: unknown }>(ctx, `query($u: String!) { universeMembers(universe: $u) ${selection('UniverseMemberPage', 1)} }`, { u: universe }).then((r) => { out.members = r.universeMembers; }));
    await Promise.all(tasks);
    return out;
  },
  text: (r) => {
    const u = r.universe as Record<string, unknown> & { themeRef?: { universe: string; name: string; version?: number }; layoutRef?: { name: string }; governanceLayoutRef?: { universe: string; name: string } | null };
    const t = r.theme as { name?: string; version?: number; creator?: { handle: string }; imageSlots?: Record<string, { url?: string | null } | null> } | undefined;
    const slots = t?.imageSlots ? Object.entries(t.imageSlots).filter(([, v]) => v?.url).map(([k, v]) => `  ${k}: ${v!.url}`) : [];
    return [`${u.name}${u.private ? ' (private)' : ''}${u.url ? `  ${String(u.url)}` : ''}`, `field: ${u.field ?? '-'}${u.fieldSuggested ? ' (suggested)' : ''}   residents: ${u.residentCount ?? '-'}   members: ${u.memberCount ?? '-'}`,
      `first focus: ${u.firstFocus ?? '-'}   universe strip: ${u.universeStrip === undefined || u.universeStrip === null ? '-' : u.universeStrip ? 'on' : 'off'}`,
      ...privateLifeLines(u),
      ...(u.joinRefusal ? [`join: ${String(u.joinRefusal)}${u.canJoinAt ? ` until ${String(u.canJoinAt)}` : ''}`] : []),
      `theme: ${u.themeRef ? `${u.themeRef.universe}/${u.themeRef.name} v${u.themeRef.version ?? '?'}` : '-'}${u.themeOf ? ` (from ${u.themeOf})` : ''}${t?.creator ? ` by @${t.creator.handle}` : ''}`,
      ...slots,
      ...(u.themeTrial ? [`theme trial: the draft ${(u.themeTrial as { draftId: string }).draftId} v${(u.themeTrial as { version: number }).version} until ${(u.themeTrial as { endsAt: string }).endsAt}${(u.themeTrial as { startedBy?: { handle: string } }).startedBy ? `, started by @${(u.themeTrial as { startedBy: { handle: string } }).startedBy.handle}` : ''}`] : []),
      ...(u.themeHeldVersion ? [`theme frozen at version ${String(u.themeHeldVersion)} (universes theme-follow)`] : []),
      ...(u.myGalleryTrial ? [`my gallery trial: until ${(u.myGalleryTrial as { endsAt?: string }).endsAt ?? '?'} (themes untry)`] : []),
      ...(u.myDraftPreview ? [`my draft preview: the draft ${(u.myDraftPreview as { draftId: string }).draftId} v${(u.myDraftPreview as { version: number }).version} until ${(u.myDraftPreview as { endsAt: string }).endsAt}`] : []),
      `layout: ${u.layoutRef?.name ?? '-'}${u.layoutOf ? ` (from ${u.layoutOf})` : ''}   governance layout: ${u.governanceLayoutRef ? `${u.governanceLayoutRef.universe}/${u.governanceLayoutRef.name}` : '-'}`, `my role: ${u.myRole ?? '-'}`,
      `territory: ${describeTerritory((u.territory ?? null) as Parameters<typeof describeTerritory>[0])}`,
      `proposals waiting for support: ${u.proposalsWaitingSupport ?? '-'}`,
      `long videos mode: ${u.hasLongVideos === undefined ? '-' : u.hasLongVideos ? 'offered (hasLongVideos)' : 'not yet (no public long video)'}`,
      `pages: ${((u.pages ?? []) as { name: string; hidden?: boolean }[]).map((p) => `${p.name}${p.hidden ? ' (hidden)' : ''}`).join(', ') || '-'}`,
      `governance: ${JSON.stringify(r.governance)}`].join('\n');
  },
};

/** Where a private universe stands: its declaration, read-only, archived, the member tier to choose, the statement. */
export function privateLifeLines(u: Record<string, unknown>): string[] {
  if (!u.private) return [];
  const d = u.declaration as { kind?: string; reference?: string; status?: string; declaredAt?: string; rejectedAt?: string | null } | null | undefined;
  return [
    ...(d ? [`declaration: ${d.kind ?? '-'} ${d.reference ?? ''}  ${d.status === 'REJECTED' ? `found false ${d.rejectedAt ?? ''}` : `declared ${d.declaredAt ?? ''}`}`.trimEnd()] : []),
    ...(u.memberTierChoiceUntil ? [`member tier to choose until ${String(u.memberTierChoiceUntil)}: no new member meanwhile (universes private team-tier)`] : []),
    ...(u.declarationStatement ? [`statement of the platform team: ${String(u.declarationStatement)}`] : []),
    ...(u.readOnly === 'BEYOND_MEMBER_TIER' ? ['read-only: more members than its member tier, until they are within it'] : []),
    ...(u.archivedAt || u.readOnly === 'ARCHIVED' ? [`archived ${String(u.archivedAt ?? '')}, deleted for good ${String(u.archivedDeletionAt ?? '-')} unless its owner reactivates it (universes private reactivate)`] : []),
    ...(u.deletedAt ? [`deleted ${String(u.deletedAt)}, for good ${String(u.deletedForGoodAt ?? '-')} unless cancelled; members export their posts until then (posts export)`] : []),
  ];
}

const EXPLORE_PAGE = selection('ExploreUniversePage', 2);
export const universesList: Command<{ field?: string; language?: string; recent?: boolean; active?: boolean; new?: boolean; closeToLevel?: boolean; whereFollowed?: boolean; mine?: boolean }, unknown> = {
  name: 'universes list', summary: 'Explore the universes: by field, by language, recent, active, new, close to a level, mine',
  description: 'One list at a time: --field, --language, --recent, --new, --close-to-level, --where-followed, --mine; --active by default.',
  examples: ['breakrocks universes list --field SPORT', 'breakrocks universes list --language fr --json', 'breakrocks universes list --mine'],
  input: object({
    field: str('A field', { enum: ['CULTURE', 'ENTERTAINMENT', 'EVERYDAY_LIFE', 'GAMES', 'PLACES', 'POLITICS', 'SCIENCE', 'SPORT', 'TECH', 'WORK'] }), language: str('A language (fr, en…)'),
    recent: bool('The universes visited lately'), active: bool('The active universes (default)'), new: bool('The new universes'), closeToLevel: bool('Those close to their next level'),
    whereFollowed: bool('Where the accounts followed post'), mine: bool('My universes (myUniverses)'),
  }),
  output: { description: 'The list asked: an Explore page (items, next), or the recent universes' },
  run: async (ctx, i) => {
    if ([i.field, i.language, i.recent, i.active, i.new, i.closeToLevel, i.whereFollowed, i.mine].filter(Boolean).length > 1) throw usageError('INVALID_INPUT', 'One list at a time');
    const explore = async (by: string, vars: { field?: string; language?: string } = {}) => (await sulfurApi<Record<string, unknown>>(ctx, `query($by: ExploreBy!, $f: UniverseField, $l: String) { exploreUniverses(by: $by, field: $f, language: $l) ${EXPLORE_PAGE} }`, { by, f: vars.field ?? null, l: vars.language ?? null })).exploreUniverses;
    if (i.field) return explore('FIELD', { field: i.field });
    if (i.language) return explore('LANGUAGE', { language: i.language });
    if (i.recent) return (await sulfurApi<Record<string, unknown>>(ctx, `{ recentUniverses ${selection('SubUniverse', 1)} }`)).recentUniverses;
    if (i.new) return explore('NEW');
    if (i.closeToLevel) return explore('CLOSE_TO_LEVEL');
    if (i.whereFollowed) return explore('WHERE_FOLLOWED_ACCOUNTS_POST');
    if (i.mine) return (await sulfurApi<Record<string, unknown>>(ctx, `{ myUniverses ${selection('MyUniversePage', 2)} }`)).myUniverses;
    return explore('ACTIVE');
  },
};

export const universesSub = apiCommand({
  name: 'universes sub', summary: 'The sub-universes of a universe (--map: their map)', kind: 'query', op: 'subUniverses',
  examples: ['breakrocks universes sub %france', 'breakrocks universes sub %france --starts-with pa --order RECENT'],
  rename: { name: 'universe' }, positionals: ['universe'], descriptions: { universe: 'The universe (%name)', startsWith: 'The beginning of their names' },
});

export const explore: Command<{ trending?: boolean; forYou?: boolean; happening?: string; accounts?: boolean; suggestions?: string; language?: string; kind?: 'POSTS' | 'CLIPS' }, unknown> = {
  name: 'explore', summary: 'Explore, the Map view of Experiences: suggested posts, trending tags, recommendations, what happens now in a universe, accounts to follow',
  description: 'One at a time: --trending (trendingTags), --for-you (recommendations, --language, --kind), --happening %u (its time column: timeColumn), --accounts (accountsToFollow), --suggestions <text> (suggestions); suggestedPosts by default.',
  examples: ['breakrocks explore', 'breakrocks explore --trending', 'breakrocks explore --for-you --language fr', 'breakrocks explore --happening %france'],
  input: object({
    trending: bool('Trending tags'), forYou: bool('Recommendations (For you)'), happening: str('What happens now in this universe'), accounts: bool('Accounts to follow'),
    suggestions: str('Suggestions of addresses for a text (%par, @al, #sp)'), language: str('Language of the recommendations', { default: 'en' }), kind: str('Recommendations of posts or clips', { enum: ['POSTS', 'CLIPS'], default: 'POSTS' }),
  }),
  output: { description: 'The answer asked (an Explore page)' },
  run: async (ctx, i) => {
    if (i.trending) return (await sulfurApi<Record<string, unknown>>(ctx, `{ trendingTags ${selection('TrendingTagPage', 2)} }`)).trendingTags;
    if (i.forYou) return (await sulfurApi<Record<string, unknown>>(ctx, `query($k: RecommendationKind!, $l: String!) { recommendations(kind: $k, language: $l) ${selection('RecommendationPage', 2)} }`, { k: i.kind ?? 'POSTS', l: i.language ?? 'en' })).recommendations;
    if (i.happening) return (await sulfurApi<Record<string, unknown>>(ctx, `query($u: String!) { timeColumn(universe: $u) ${selection('TimeColumn', 2)} }`, { u: i.happening })).timeColumn;
    if (i.accounts) return (await sulfurApi<Record<string, unknown>>(ctx, `{ accountsToFollow ${selection('AccountToFollowPage', 2)} }`)).accountsToFollow;
    if (i.suggestions !== undefined) return (await sulfurApi<Record<string, unknown>>(ctx, `query($t: String!) { suggestions(text: $t) ${selection('Suggestion', 1)} }`, { t: i.suggestions })).suggestions;
    return (await sulfurApi<Record<string, unknown>>(ctx, `{ suggestedPosts ${PAGE_OF_POSTS} }`)).suggestedPosts;
  },
};

export const timeColumn: Command<{ universe: string; day?: string }, unknown> = {
  name: 'time-column', summary: 'The time column of a universe: events, polls, debates, votes, projects',
  description: '--day keeps the events of that day (YYYY-MM-DD).',
  examples: ['breakrocks universes time-column %france', 'breakrocks universes time-column %france --day 2026-10-23 --json'],
  input: object({ universe: str('The universe (%name)'), day: str('Only the events of this day', { pattern: '^\\d{4}-\\d{2}-\\d{2}$' }) }, ['universe']),
  output: outputSchema('TimeColumn', 2), args: { positionals: ['universe'] },
  run: async (ctx, { universe, day }) => {
    const r = (await sulfurApi<{ timeColumn: Record<string, unknown> & { events?: { startsAt?: string }[] } }>(ctx, `query($u: String!) { timeColumn(universe: $u) ${selection('TimeColumn', 2)} }`, { u: universe })).timeColumn;
    if (day && r?.events) r.events = r.events.filter((e) => (e.startsAt ?? '').slice(0, 10) === day);
    return r;
  },
};

export const live: Command<{ universe: string } & WatchInput, unknown> = {
  name: 'live', summary: 'The live line of a universe (--watch: each change as it comes)',
  examples: ['breakrocks universes live %france', 'breakrocks universes live %france --watch --jsonl --interval 20'],
  input: object({ universe: str('The universe (%name)'), ...WATCH_PROPERTIES }, ['universe']), output: outputSchema('LiveLine', 2), args: { positionals: ['universe'] },
  run: async (ctx, input) => {
    const read = async () => (await sulfurApi<{ liveLine: unknown }>(ctx, `query($u: String!) { liveLine(universe: $u) ${selection('LiveLine', 2)} }`, { u: input.universe })).liveLine;
    if (input.watch) return watchItems(ctx, input, async () => [await read()], (l) => JSON.stringify(l));
    return read();
  },
};

const ACCOUNT = selection('Account', 1);
export const accountsShow: Command<{ account: string }, unknown> = {
  name: 'accounts show', summary: 'The profile of an account (by @handle or id)', examples: ['breakrocks accounts show @alice', 'breakrocks accounts show eu-32757404-… --json'],
  input: object({ account: str('The account: @handle or its id') }, ['account']), output: outputSchema('Account', 1), args: { positionals: ['account'] },
  run: async (ctx, { account }) => {
    const r = account.startsWith('@')
      ? (await sulfurApi<{ accountByHandle: unknown }>(ctx, `query($h: String!) { accountByHandle(handle: $h) ${ACCOUNT} }`, { h: account.slice(1) })).accountByHandle
      : ((await sulfurApi<{ accounts: unknown[] }>(ctx, `query($ids: [ID!]!) { accounts(ids: $ids) ${ACCOUNT} }`, { ids: [account] })).accounts ?? [])[0];
    if (!r) throw usageError('ACCOUNT_NOT_FOUND', `No account ${account}`);
    return r;
  },
};
export const accountsFollowers = apiCommand({ name: 'accounts followers', summary: 'The followers of an account', kind: 'query', op: 'followers', positionals: ['accountId'], rename: {}, examples: ['breakrocks accounts followers @alice --all'] });
export const accountsFollowing = apiCommand({ name: 'accounts following', summary: 'What an account follows', kind: 'query', op: 'following', positionals: ['accountId'], examples: ['breakrocks accounts following @alice'] });

export const eventsList = apiCommand({ name: 'events list', summary: 'The events of a universe (--from, --to)', kind: 'query', op: 'universeEvents', positionals: ['universe'], examples: ['breakrocks events list %france --from 2026-10-23T00:00:00Z'] });
export const proposalsList = apiCommand({ name: 'proposals list', summary: 'The proposals of a universe', kind: 'query', op: 'proposals', positionals: ['universe'], examples: ['breakrocks proposals list %france --all'] });
export const debatesList = apiCommand({
  name: 'debates list', summary: 'The temporary universe discussions (debates) of a universe (universeDiscussions, lifetime TEMPORARY)', kind: 'query', op: 'universeDiscussions', positionals: ['universe'],
  map: (d) => { const l = d as { items?: { lifetime?: string }[] } | null; return l ? { ...l, items: (l.items ?? []).filter((x) => x.lifetime === 'TEMPORARY') } : l; },
  examples: ['breakrocks discussions debates list %france', 'breakrocks discussions debates list %france --all-levels --json'],
  text: (r) => { const l = r as { items?: DiscussionView[] } | null; return l?.items?.length ? l.items.map(discussionLine).join('\n') : '(none)'; },
});
export const pollsList = apiCommand({ name: 'polls list', summary: 'The polls of a universe', kind: 'query', op: 'polls', positionals: ['universe'], examples: ['breakrocks polls list %france'] });
export const channelsList = apiCommand({
  name: 'channels list', summary: 'The channels (permanent universe discussions) of a universe (universeDiscussions, lifetime PERMANENT; --all-levels: of its sub-universes too)', kind: 'query', op: 'universeDiscussions', positionals: ['universe'],
  map: (d) => { const l = d as { items?: { lifetime?: string }[] } | null; return l ? { ...l, items: (l.items ?? []).filter((x) => x.lifetime === 'PERMANENT') } : l; },
  examples: ['breakrocks discussions channels %france --all-levels'],
  text: (r) => { const l = r as { items?: DiscussionView[] } | null; return l?.items?.length ? l.items.map(discussionLine).join('\n') : '(none)'; },
});

type Notification = { id: string; read: boolean; updatedAt: string; [k: string]: unknown };
/** The notifications page: API v2's fields, and the server's facts (the reason of a declaration found false…). */
const NOTIFICATION_PAGE = selection('NotificationPage', 2).replace(/ } next unread }$/, ' facts { name value } } next unread }');
/** What the private universes' kinds tell, from the notification's universe and facts. */
const UNIVERSE_KINDS: Record<string, (n: Notification, fact: (name: string) => string | undefined) => string> = {
  UNIVERSE_INVITATION: (n) => `invited to ${n.universe}`,
  UNIVERSE_JOIN_REQUEST: (n) => `a join request waits in ${n.universe}`,
  UNIVERSE_JOIN_ACCEPTED: (n) => `accepted in ${n.universe}`,
  UNIVERSE_TRANSFER: (n) => `${n.universe} is offered to you (universes private transfer accept|decline)`,
  UNIVERSE_TRANSFER_DECLINED: (n) => `the transfer of ${n.universe} was declined`,
  UNIVERSE_SUCCESSOR: (n) => `named a successor of ${n.universe}`,
  UNIVERSE_DELETED: (n) => `${n.universe} is deleted: deleted for good in ${n.days ?? 30} days; export your posts until then (posts export)`,
  UNIVERSE_INACTIVE: (n) => `${n.universe} is archived in ${n.days ?? '?'} days without activity, unless its owner reactivates it (universes private reactivate)`,
  // A followed broadcaster is live (its post in the link: lives watch <post>).
  LIVE_STARTED: (n) => `a live video started${n.universe ? ` in ${n.universe}` : ''} (lives watch)`,
  UNIVERSE_DECLARATION_REJECTED: (n, fact) => `the declaration of ${n.universe} was found false: 30 days to choose a member tier, no new member meanwhile${fact('reason') ? ` — ${fact('reason')}` : ''}`,
};
/** One line a notification: unread mark, when, what (the private universes' kinds told; the others by kind), its link. */
export function notificationLine(n: Notification): string {
  const facts = (n.facts ?? []) as { name: string; value: string }[];
  const tell = UNIVERSE_KINDS[String(n.kind)];
  const what = tell ? tell(n, (name) => facts.find((f) => f.name === name)?.value) : `${n.kind}${n.universe ? `  ${n.universe}` : ''}`;
  return `${n.read ? ' ' : '*'} ${n.updatedAt}  ${what}${n.count && Number(n.count) > 1 ? `  (${n.count})` : ''}  ${n.link ?? ''}`.trimEnd();
}
export const notifications: Command<{ unread?: boolean; markRead?: boolean; after?: string; all?: boolean; max?: number } & WatchInput, unknown> = {
  name: 'notifications', summary: 'The notifications (--unread; --mark-read marks those listed as read; --watch)',
  examples: ['breakrocks me notifications --unread', 'breakrocks me notifications --mark-read --json', 'breakrocks me notifications --watch --jsonl'],
  input: object({ unread: bool('Only the unread ones'), markRead: bool('Mark the ones listed as read'), after: str('The cursor of the next page'), all: bool('Follow the pages'), max: int('Pages at most with --all', { minimum: 1, maximum: 100, default: 10 }), ...WATCH_PROPERTIES }),
  output: openObject({ items: list('Notifications', outputSchema('Notification', 1)), next: { type: ['string', 'null'] }, unread: int('Unread'), marked: int('Marked as read') }),
  run: async (ctx, input) => {
    const read = async (after: string | null) => (await sulfurApi<{ notifications: Page<Notification> & { unread: number } }>(ctx, `query($after: String) { notifications(after: $after) ${NOTIFICATION_PAGE} }`, { after })).notifications;
    if (input.watch) return watchItems(ctx, input, async () => (await read(null)).items.filter((n) => !input.unread || !n.read), (n) => `${n.id}@${n.updatedAt}`, accountChannel(['notification']));
    const items: Notification[] = [];
    let next: string | null = input.after ?? null, unread = 0;
    for (let page = 0; page < (input.all ? input.max ?? 10 : 1); page++) {
      const r = await read(next);
      unread = r.unread; items.push(...r.items); next = r.next;
      if (!next) break;
    }
    const shown = input.unread ? items.filter((n) => !n.read) : items;
    let marked: number | undefined;
    if (input.markRead && shown.some((n) => !n.read)) marked = (await sulfurApi<{ markRead: { notificationsMarked: number | null } | null }>(ctx, 'mutation($t: ReadTargetInput!, $r: ID!) { markRead(target: $t, requestId: $r) { notificationsMarked unreadNotifications } }', { t: { notificationIds: shown.filter((n) => !n.read).map((n) => n.id) }, r: uuidv7(ctx.now()) })).markRead?.notificationsMarked ?? 0;
    return { items: shown, next, unread, ...(marked !== undefined ? { marked } : {}) };
  },
  text: (r) => {
    const p = r as { items?: Notification[]; next?: string | null; unread?: number; marked?: number } | null;
    if (!p?.items) return renderText(r);
    return [...(p.items.length ? p.items.map(notificationLine) : ['(none)']), `unread: ${p.unread ?? 0}${p.marked !== undefined ? `   marked as read: ${p.marked}` : ''}${p.next ? `   next: ${p.next}` : ''}`].join('\n');
  },
};

export const exportPosts: Command<{ universe: string; out: string; max?: number; force?: boolean }, { out: string; posts: number; pages: number; next: string | null }> = {
  name: 'export', summary: 'Export the posts of a universe to a JSON lines file (when the reader may)', examples: ['breakrocks posts export %france --out posts.jsonl'],
  input: object({ universe: str('The universe (%name)'), out: str('The file to write (JSON lines)'), max: int('Pages at most', { minimum: 1, maximum: 10000, default: 1000 }), force: bool('Replace the file') }, ['universe', 'out']),
  output: openObject({ out: str('The file'), posts: int('Posts written'), pages: int('Pages read'), next: { type: ['string', 'null'], description: 'The cursor where it stopped (more beyond --max)' } }),
  args: { positionals: ['universe'] },
  run: async (ctx, { universe, out, max = 1000, force }) => {
    const target = localPath(ctx, out);
    const { existsSync } = await import('node:fs');
    if (existsSync(target) && !force) throw usageError('FILE_EXISTS', `${out} exists: --force to replace it`);
    const lines: string[] = [];
    let next: string | null = null, pages = 0;
    do {
      const r: Page<Post> = (await sulfurApi<{ exportUniversePosts: Page<Post> }>(ctx, `query($u: String!, $after: String) { exportUniversePosts(universe: $u, after: $after) ${PAGE_OF_POSTS} }`, { u: universe, after: next })).exportUniversePosts;
      pages++;
      for (const p of r.items) lines.push(JSON.stringify(p));
      next = r.next;
      if (pages % 10 === 0) ctx.progress(`${lines.length} posts…`);
    } while (next && pages < max);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, lines.length ? `${lines.join('\n')}\n` : '');
    return { out: target, posts: lines.length, pages, next };
  },
  quiet: (r) => r.out,
};

type Rendered = { id: string; author: string; universe: string; createdAt: string; text: string; images: { url: string; alt: string | null }[]; clip: string | null; license: string | null; attribution: string | null; link: string | null; url: string; replies: number; likes: number; reposts: number };
export const render: Command<{ id: string }, Rendered> = {
  name: 'render', summary: 'A post as plain text, its media as links (reading without HTML)', examples: ['breakrocks posts render 01a166cb-bfff-7237-81a6-fb564222fe97'],
  input: object({ id: str('The id of the post') }, ['id']),
  output: openObject({ id: str('Post'), author: str('@handle'), universe: str('Where'), createdAt: str('When'), text: str('Its text (display)'), images: list('Images', openObject({ url: str('URL'), alt: { type: ['string', 'null'] } })), clip: { type: ['string', 'null'] }, license: { type: ['string', 'null'], description: 'The media license of its video (MediaLicense), null without one' }, attribution: { type: ['string', 'null'], description: 'The attribution of the media license' }, link: { type: ['string', 'null'] }, url: str('Its web address') }),
  args: { positionals: ['id'] },
  run: async (ctx, { id }) => {
    const p = (await sulfurApi<{ post: Post | null }>(ctx, `query($id: ID!) { post(id: $id) ${POST} }`, { id })).post;
    if (!p) throw usageError('POST_NOT_FOUND', `No post ${id}`);
    return { id: p.id, author: `@${p.author.handle}`, universe: p.universe, createdAt: p.createdAt, text: p.display, images: p.images.map((i) => ({ url: i.url, alt: i.alt ?? null })), clip: p.clip?.url ?? null, license: p.clip?.license ?? p.longVideo?.license ?? null, attribution: (p.clip?.license ? p.clip.attribution : p.longVideo?.attribution) ?? null, link: p.link?.url ?? null, url: p.url, replies: p.replyCount, likes: p.likeCount, reposts: p.repostCount };
  },
  text: (r) => [`${r.author} in ${r.universe}, ${r.createdAt}`, '', r.text, ...(r.images.length || r.clip || r.license || r.link ? [''] : []), ...r.images.map((i, n) => `[image ${n + 1}] ${i.url}${i.alt ? ` (${i.alt})` : ''}`), ...(r.clip ? [`[clip] ${r.clip}`] : []), ...(r.license ? [`[media license] ${licenseLine(r)}`] : []), ...(r.link ? [`[link] ${r.link}`] : []), '', `${r.replies} replies, ${r.likes} likes, ${r.reposts} reposts   ${r.url}`].join('\n'),
  quiet: (r) => r.id,
};


