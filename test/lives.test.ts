// Live videos (lot C1): lives start (the ingest of an encoder written once, only when the server answers
// it), end, list, following, watch (each change until the end) and allowance, on a scripted the server.
import { describe, expect, it } from 'vitest';
import { last } from './helpers.js';
import { scripted, UUID_V7 } from './scripted.js';

const POST = 'eu-01a166cb-bfff-7237-81a6-fb564222fe97';
const live = (over: Record<string, unknown> = {}) => ({ state: 'LIVE', startedAt: '2026-12-08T10:00:00.000Z', endedAt: null, viewerCount: 12, viewCount: 40, peakViewerCount: 15, heartCount: 7, replayKept: true, ...over });
const post = (over: Record<string, unknown> = {}) => ({ id: POST, universe: '%france', text: 'Live from the market', author: { handle: 'ada' }, live: live(), ...over });
const KEY = 'sk_us-west-2_SECRETVALUE';
const INGEST = { serverUrl: 'rtmps://ingest.test:443/app/', broadcastKey: KEY, expiresAt: '2026-12-08T10:10:00.000Z' };

describe('lives start', () => {
  it('sends startLive with --encoder and writes the ingest once, in the answer only', async () => {
    const { h, calls } = scripted({ startLive: { post: post({ live: live({ state: 'STARTING' }) }), ingest: INGEST } });
    expect(await h.run('lives', 'start', '%france', 'Live from the market', '--encoder')).toBe(0);
    expect(calls[0].field).toBe('startLive');
    expect(calls[0].variables).toMatchObject({ universe: '%france', text: 'Live from the market', encoder: true });
    expect(calls[0].variables.requestId).toMatch(UUID_V7);
    expect(calls[0].query).toContain('broadcastKey');
    const out = h.lines.join('\n');
    expect(out.split(KEY)).toHaveLength(2);
    expect(out).toContain('rtmps://ingest.test:443/app/');
    expect(out).toContain('Shown once');
    expect(h.errors.join('\n')).not.toContain(KEY);
  });
  it('without an ingest answered, prints none and tells to broadcast from the app', async () => {
    const { h } = scripted({ startLive: { post: post({ live: live({ state: 'STARTING' }) }), ingest: null } });
    expect(await h.run('lives', 'start', '%france', 'Live', '--encoder')).toBe(0);
    expect(h.lines.join('\n')).toContain('No encoder ingest answered: broadcast from the app.');
    expect(h.lines.join('\n')).not.toContain('stream key');
  });
  it('--dry-run sends nothing; --quiet writes the post only', async () => {
    const dry = scripted();
    expect(await dry.h.run('lives', 'start', '%france', 'Live', '--encoder', '--dry-run')).toBe(0);
    expect(dry.calls).toEqual([]);
    const quiet = scripted({ startLive: { post: post(), ingest: INGEST } });
    expect(await quiet.h.run('--quiet', 'lives', 'start', '%france', 'Live', '--encoder')).toBe(0);
    expect(quiet.h.lines).toEqual([POST]);
  });
});

describe('lives end, list, following, allowance', () => {
  it('end asks a confirmation, then sends endLive', async () => {
    const { h, calls } = scripted({ endLive: post({ live: live({ state: 'ENDED', viewerCount: 0 }) }) });
    expect(await h.run('--yes', 'lives', 'end', POST)).toBe(0);
    expect(calls[0]).toMatchObject({ field: 'endLive', variables: { postId: POST } });
    expect(h.lines.join('\n')).toContain(`[${POST}]  ENDED  @ada in %france`);
  });
  it('list reads livesNow, one line a live video', async () => {
    const { h, calls } = scripted({ livesNow: { items: [post()], next: 'n2' } });
    expect(await h.run('lives', 'list', '%france')).toBe(0);
    expect(calls[0]).toMatchObject({ field: 'livesNow', variables: { universe: '%france' } });
    expect(h.lines.join('\n')).toBe(`[${POST}]  LIVE  @ada in %france  12 watching  7 hearts  "Live from the market"\nnext: n2`);
  });
  it('following reads myLivesNow', async () => {
    const { h, calls } = scripted({ myLivesNow: [] });
    expect(await h.run('lives', 'following')).toBe(0);
    expect(calls[0].field).toBe('myLivesNow');
    expect(h.lines.join('\n')).toBe('(none)');
  });
  it('allowance reads myLiveAllowance and tells the time left and how it grows', async () => {
    const allowance = { minutesLeft: 25, dailyMinutes: 30, maxMinutes: 60, nextReturnAt: '2026-12-08T11:00:00.000Z', tier: null, audienceLevel: 1, viewersToNextLevel: 40, nextLevelDailyMinutes: 60, unwatchedEnd: true, unwatchedMinutes: 10, replaysKeptWithoutLimit: false, replayDays: 30 };
    const { h, calls } = scripted({ myLiveAllowance: allowance });
    expect(await h.run('lives', 'allowance')).toBe(0);
    expect(calls[0].field).toBe('myLiveAllowance');
    const out = h.lines.join('\n');
    expect(out).toContain('25 min left of 60 (30 min a day');
    expect(out).toContain('40 more viewers for the next level (60 min a day)');
    expect(out).toContain('replays kept 30 days');
    const json = scripted({ myLiveAllowance: null });
    expect(await json.h.run('lives', 'allowance')).toBe(0);
    expect(json.h.lines.join('\n')).toContain('(none');
  });
});

describe('lives watch', () => {
  it('writes the first state, each change, and stops when the live video ends', async () => {
    const states = [live(), live(), live({ viewerCount: 20, heartCount: 9 }), live({ state: 'ENDED', viewerCount: 0 })];
    let n = 0;
    const { h, calls } = scripted({ post: () => ({ id: POST, live: states[Math.min(n++, states.length - 1)] }) });
    expect(await h.run('--json', 'lives', 'watch', POST, '--jsonl')).toBe(0);
    expect(calls).toHaveLength(4);
    expect(calls[0].query).toContain('live {');
    const moments = h.lines.map((l) => JSON.parse(l) as { state: string; viewerCount: number });
    expect(moments.map((m) => `${m.state}:${m.viewerCount}`)).toEqual(['LIVE:12', 'LIVE:20', 'ENDED:0']);
    expect(h.slept).toEqual([15000, 15000, 15000]);
    expect(h.errors.join('\n')).toContain('(ended)');
  });
  it('a post that is not a live video is refused', async () => {
    const { h } = scripted({ post: { id: POST, live: null } });
    expect(await h.run('lives', 'watch', POST)).toBe(1);
    expect(h.all()).toContain('LIVE_NOT_FOUND');
  });
  it('--json without --jsonl answers the summary', async () => {
    const { h } = scripted({ post: { id: POST, live: live({ state: 'CUT' }) } });
    expect(await h.run('--json', 'lives', 'watch', POST)).toBe(0);
    expect(last(h)).toMatchObject({ watched: true, stoppedBy: 'ended', reads: 1, items: 1 });
  });
});

// The answers of lives start, end, list and following follow the schema the server serves: a Post as the server types
// it (its counts, its live video's chat and gems), never the fields of the former API that the server lacks.
describe('the output of the live videos follows the served schema', () => {
  /** The properties of an object schema, through a nullable union. */
  const props = (s: Record<string, unknown> | undefined): Record<string, Record<string, unknown>> => {
    const o = (s?.anyOf as Record<string, unknown>[] | undefined)?.find((x) => x.properties) ?? s;
    return (o?.properties ?? (o?.items as Record<string, unknown> | undefined)?.properties ?? {}) as Record<string, Record<string, unknown>>;
  };
  const postOf: Record<string, (o: Record<string, unknown>) => Record<string, unknown> | undefined> = {
    'lives start': (o) => props(o).post, 'lives end': (o) => o, 'lives list': (o) => props(o).items, 'lives following': (o) => o,
  };
  for (const [command, post] of Object.entries(postOf)) {
    it(`${command}: a served Post, without the former fields`, async () => {
      const { h } = scripted();
      expect(await h.run('schema', ...command.split(' '), '--json')).toBe(0);
      const fields = props(post(last<{ output: Record<string, unknown> }>(h).output));
      expect(Object.keys(fields)).toEqual(expect.arrayContaining(['id', 'universe', 'universeId', 'counts', 'state', 'live']));
      for (const gone of ['affinityPlacement', 'discussionCard', 'announcementPinnedUntil']) expect(fields).not.toHaveProperty(gone);
      expect(Object.keys(props(fields.live))).toEqual(expect.arrayContaining(['chatOpen', 'chatMessageCount', 'gemsAccepted', 'replayGone']));
    });
  }
  it('lives start takes the ingest kinds the server serves, not the former studio options', async () => {
    const { h } = scripted();
    expect(await h.run('schema', 'lives', 'start', '--json')).toBe(0);
    const input = props(last<{ input: Record<string, unknown> }>(h).input);
    expect(input).toHaveProperty('ingestKinds');
    expect(input).not.toHaveProperty('studio');
  });
  it('--json writes the served answer as it comes, the fields the former API lacked included', async () => {
    const served = post({ universeId: 'u1', counts: { likes: 2 }, live: live({ chat: { id: 'c1' }, chatOpen: true, gemTotals: [] }) });
    const { h, calls } = scripted({ livesNow: { items: [served], next: null } });
    expect(await h.run('lives', 'list', '%france', '--json')).toBe(0);
    expect(calls[0].query).not.toContain('affinityPlacement');
    expect(last(h)).toMatchObject({ items: [{ id: POST, universeId: 'u1', counts: { likes: 2 }, live: { chat: { id: 'c1' }, chatOpen: true } }] });
  });
});
