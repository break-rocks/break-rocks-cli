// Live videos (D-890, D-897; contracts/api-v2/lives.graphql; lot C1 of the live videos): go live in a universe (from the
// app, or from an encoder such as OBS with --encoder), end it, list the live videos in progress, follow one, and read
// one's time of live video. Only the operations native-sulfur serves (lot B1a and D-897): the live chat, the cut, the
// effects, the gems and the replay's download come with their server lots.
// The ingest of an encoder (its server and its stream key) is answered once, to its broadcaster only (the server decides):
// written once in the answer, never in a progress line, a notice or a --dry-run.
// lives watch and lives allowance are written against the schema the server serves, sent as they are. lives start, end,
// list and following still go through the translation of the former API layer: their answer is a post, whose former type
// has fields, formats and enumerations the served one lacks (docs/former-api-layer-removal.md).
import { apiCommand } from '../api/command.js';
import type { Context } from '../context.js';
import { CliError } from '../errors.js';
import type { Command } from '../registry.js';
import { object, str } from '../schema.js';
import { sulfurApi } from '../sulfur/session.js';
import { WATCH_PROPERTIES, watchItems, type WatchInput } from '../watch.js';
import { listText, pageText } from './shared.js';

type LiveVideo = { state?: string; startedAt?: string; endedAt?: string | null; viewerCount?: number; viewCount?: number; peakViewerCount?: number | null; heartCount?: number; replayKept?: boolean };
type LivePost = { id?: string; universe?: string; text?: string; display?: string; author?: { handle?: string } | null; live?: LiveVideo | null };
type LiveStart = { post?: LivePost | null; ingest?: { serverUrl?: string; broadcastKey?: string; expiresAt?: string } | null };

/** One line a live video: its post, its state, who, where, its viewers and hearts, its title. */
export const liveLine = (p: LivePost) => {
  const l = p.live ?? {};
  return [`[${p.id}]`, l.state ?? '', `@${p.author?.handle ?? '?'}${p.universe ? ` in ${p.universe}` : ''}`, `${l.viewerCount ?? 0} watching`, `${l.heartCount ?? 0} hearts`, JSON.stringify(p.text ?? p.display ?? '')].filter(Boolean).join('  ');
};

/** The answer of startLive: the post, then the ingest of an encoder when the server gives one (shown once). */
export function startText(r: unknown, input: Record<string, unknown>): string {
  const s = (r ?? {}) as LiveStart;
  const lines = [`Live video ${s.post?.id ?? ''}: ${s.post?.live?.state ?? 'STARTING'} (published at its first image)${s.post?.universe ? ` in ${s.post.universe}` : ''}`];
  if (s.ingest) {
    lines.push(
      'Encoder ingest (OBS: Settings > Stream > Custom). Shown once: keep the stream key secret, anyone with it broadcasts as you.',
      `  server:     ${s.ingest.serverUrl}`,
      `  stream key: ${s.ingest.broadcastKey}`,
      `  expires:    ${s.ingest.expiresAt} (start the encoder before)`,
    );
  } else if (input.encoder) lines.push('No encoder ingest answered: broadcast from the app.');
  else lines.push('Broadcast from the app (--encoder: an ingest for OBS or another encoder).');
  lines.push(`End it: breakrocks lives end ${s.post?.id ?? '<post>'}`);
  return lines.join('\n');
}

export const livesStart = apiCommand<LiveStart>({
  name: 'lives start', summary: 'Go live in a universe, from the app or an encoder',
  description: 'startLive: the post of the live video is published at its first image (STARTING until then). --encoder asks the ingest of an encoder (OBS…): its server and its stream key, answered once to the broadcaster when the server gives one, and never written anywhere else. Refusals: LIVES_NOT_OPEN, LIVES_TESTERS_ONLY, LIVES_HUMANS_ONLY, LIVE_ALREADY_RUNNING, LIVE_DAILY_LIMIT (lives allowance: the time left), LIVE_STARTS_LIMIT, LIVES_CAPACITY, BROADCAST_SUSPENDED.',
  kind: 'mutation', op: 'startLive', positionals: ['universe', 'text'], dry: true,
  descriptions: { universe: 'The universe (%name, %name/sub)', text: 'The title of the live video (1 to 100 characters)', encoder: 'Broadcast from an encoder (OBS…): its ingest answered once' },
  text: startText, quiet: (r) => r?.post?.id ?? undefined,
  examples: ['breakrocks lives start %france "Live from the market"', 'breakrocks lives start %paris/velo "Morning ride" --encoder'],
});

export const livesEnd = apiCommand<LivePost>({
  name: 'lives end', summary: 'End a live video of mine',
  description: 'endLive, by its broadcaster or its delegated agent (LIVE_BROADCASTER_ONLY); an ended live video is answered unchanged.',
  kind: 'mutation', op: 'endLive', positionals: ['postId'], descriptions: { postId: 'The post of the live video' },
  confirm: (i) => `End the live video ${String(i.postId)}?`,
  text: (r) => (r ? `${liveLine(r)}${r.live?.peakViewerCount != null ? `  peak ${r.live.peakViewerCount}` : ''}${r.live?.replayKept === false ? '  replay not kept' : ''}` : '(none)'),
  examples: ['breakrocks lives end 01a166cb-bfff-7237-81a6-fb564222fe97 --yes'],
});

export const livesList = apiCommand({
  name: 'lives list', summary: 'The live videos in progress of a universe',
  description: 'livesNow: the most recently started first, 1 to 20 a page; a private universe\'s to its members only. Those of the accounts I follow and of my favorite universes: lives following.',
  kind: 'query', op: 'livesNow', positionals: ['universe'], text: pageText(liveLine),
  examples: ['breakrocks lives list %france', 'breakrocks lives list %france --all --json'],
});

export const livesFollowing = apiCommand({
  name: 'lives following', summary: 'Live videos of my follows and favorite universes',
  description: 'myLivesNow: 10 at most, the row of Home.', kind: 'query', op: 'myLivesNow', text: listText(liveLine),
  examples: ['breakrocks lives following'],
});

type Allowance = { minutesLeft?: number; dailyMinutes?: number; maxMinutes?: number; nextReturnAt?: string | null; tier?: string | null; audienceLevel?: number; viewersToNextLevel?: number | null; nextLevelDailyMinutes?: number | null; unwatchedEnd?: boolean; unwatchedMinutes?: number | null; replaysKeptWithoutLimit?: boolean; replayDays?: number };
export function allowanceText(r: unknown): string {
  const a = r as Allowance | null;
  if (!a) return '(none: a delegated agent of an agent operator has no time of live video)';
  return [
    `${a.minutesLeft} min left of ${a.maxMinutes} (${a.dailyMinutes} min a day; over the current hour and the 24 before)${a.nextReturnAt ? `, time back from ${a.nextReturnAt}` : ''}`,
    `audience level ${a.audienceLevel}${a.viewersToNextLevel != null ? `: ${a.viewersToNextLevel} more viewers for the next level${a.nextLevelDailyMinutes != null ? ` (${a.nextLevelDailyMinutes} min a day)` : ''}` : ''}${a.tier ? `  tier ${a.tier}` : ''}`,
    ...(a.unwatchedEnd ? [`a live video without viewers ends after ${a.unwatchedMinutes ?? '?'} min`] : []),
    `replays kept ${a.replaysKeptWithoutLimit ? 'without limit' : `${a.replayDays} days`}`,
  ].join('\n');
}
export const livesAllowance = apiCommand({
  name: 'lives allowance', summary: 'My time of live video and how it grows',
  description: 'myLiveAllowance (D-897): the minutes left over the current clock hour and the 24 before it, the daily minutes, when time comes back, the audience level and what makes it grow; a delegated agent reads its human\'s; null for a delegated agent of an agent operator.',
  kind: 'query', op: 'myLiveAllowance', served: true, text: allowanceText, examples: ['breakrocks lives allowance', 'breakrocks lives allowance --json'],
});

const { watch: _watch, realtime: _realtime, ...WATCHING } = WATCH_PROPERTIES;
export const livesWatch: Command<{ postId: string } & WatchInput, unknown> = {
  name: 'lives watch', summary: 'Follow a live video: its state, viewers and hearts',
  description: 'Reads the live video of the post again every --interval seconds (15 at least) and writes each change of its state, its viewers or its hearts, until it ends (ENDED, CUT), --duration or Ctrl-C. The live chat and the video itself are the app\'s.',
  api: 'post', examples: ['breakrocks lives watch 01a166cb-bfff-7237-81a6-fb564222fe97', 'breakrocks lives watch 01a166cb-bfff-7237-81a6-fb564222fe97 --jsonl --duration 600'],
  input: object({ postId: str('The post of the live video'), ...WATCHING, interval: { ...WATCHING.interval, default: 15 } }, ['postId']),
  output: { description: 'The summary of the watch (each change written as it comes)' }, args: { positionals: ['postId'] },
  run: async (ctx, input) => watchItems(ctx, { ...input, interval: input.interval ?? 15 }, async () => [await liveMoment(ctx, input.postId)], (m) => `${m.state}|${m.viewerCount}|${m.heartCount}`, undefined, { showFirst: true, until: (items) => items.some((m) => OVER.has(m.state)) }),
  text: (r) => { const s = r as { reads?: number; items?: number; seconds?: number; stoppedBy?: string } | undefined; return s ? `Watched: ${s.reads} reads, ${s.items} change(s) in ${s.seconds} s (${s.stoppedBy})` : ''; },
};

const LIVE_FIELDS = 'state startedAt endedAt viewerCount viewCount peakViewerCount heartCount replayKept';
/** A moment of a live video followed: its state, its counts. */
export type LiveMoment = { postId: string; state: string; viewerCount: number; viewCount: number; heartCount: number; at: string };
const OVER = new Set(['ENDED', 'CUT']);

async function liveMoment(ctx: Context, postId: string): Promise<LiveMoment> {
  const { post } = await sulfurApi<{ post: LivePost | null }>(ctx, `query($id: ID!) { post(id: $id) { id live { ${LIVE_FIELDS} } } }`, { id: postId });
  if (!post) throw new CliError('POST_NOT_FOUND', `No post ${postId}`, 1, { postId });
  if (!post.live) throw new CliError('LIVE_NOT_FOUND', `${postId} is not a live video`, 1, { postId });
  const l = post.live;
  return { postId, state: l.state ?? '?', viewerCount: l.viewerCount ?? 0, viewCount: l.viewCount ?? 0, heartCount: l.heartCount ?? 0, at: new Date(ctx.now()).toISOString() };
}

export const livesCommands = [livesStart, livesEnd, livesList, livesFollowing, livesWatch, livesAllowance];
