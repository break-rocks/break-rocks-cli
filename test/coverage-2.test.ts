// 0.18.0: the operations of before specs v83.1.0 that had no command. Every command added is run from
// each of its examples against a scripted API (no network): it sends its operation, in text and in JSON, and is
// an MCP tool (unless it says otherwise). The commands whose input is more than their arguments have tests of
// their own below.
import { describe, expect, it } from 'vitest';
import { billingCommands } from '../src/commands/billing.js';
import { chatCommands } from '../src/commands/chats.js';
import { civicCommands, civicGovernanceCommands } from '../src/commands/civic.js';
import { discussionModerationCommands } from '../src/commands/discussions-moderation.js';
import { favoriteCommands } from '../src/commands/favorites.js';
import { readingCommands, searchCommands } from '../src/commands/search.js';
import { themePersonalSaved } from '../src/commands/themes-online.js';
import { meCommands } from '../src/commands/me.js';
import { privateUniverseCommands } from '../src/commands/private-universes.js';
import { livesAllowance, livesEnd, livesFollowing, livesList, livesStart } from '../src/commands/lives.js';
import { memesAdd, memesCreated, memesDelete, memesForget, memesKeep, memesList, memesPicker } from '../src/commands/memes.js';
import { tools } from '../src/mcp/server.js';
import { findCommand, type AnyCommand } from '../src/registry.js';
import { scripted } from './scripted.js';

export const ADDED: AnyCommand[] = [...meCommands, ...chatCommands, ...privateUniverseCommands, ...civicCommands, ...civicGovernanceCommands, ...discussionModerationCommands, ...billingCommands, ...favoriteCommands, themePersonalSaved, ...searchCommands, ...readingCommands, livesStart, livesEnd, livesList, livesFollowing, livesAllowance, memesList, memesCreated, memesKeep, memesForget, memesDelete, memesAdd, memesPicker];

/** The words of an example, as a shell splits them (quotes kept together), without "breakrocks". */
export function words(example: string): string[] {
  const out: string[] = [];
  for (const m of example.replace(/<[^>]+>/g, 'x').matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g)) out.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2] ?? m[3]);
  return out[0] === 'breakrocks' ? out.slice(1) : out;
}
const opOf = (c: AnyCommand) => c.api;
/** The path of a declared command in the tree. */
const pathOf = (c: AnyCommand) => findCommand(c.name.split(' '))!.command.name;
/** The examples that need more than the command line (a file, the standard input): tested apart. */
const APART = new Set(['breakrocks universes identity %club. --banner-file ./banner.jpg', 'breakrocks me profile set --avatar-file ./me.png']);
/** The commands of the auth routes of the server (no GraphQL operation) and the deletion read back: tested apart (api-native.test.ts). */
const REST = new Set(['me email change', 'me email confirm', 'me delete confirm']);

describe('the commands of the operations of before v83.1.0', () => {
  const titles = new Set(tools().map((t) => t.title));
  for (const command of ADDED.filter((c) => !REST.has(c.name))) {
    const op = opOf(command);
    it(`${command.name}: its examples ${op ? `send ${op}` : 'answer NOT_AVAILABLE'}`, async () => {
      if (command.mcp !== false) expect(titles.has(`breakrocks ${pathOf(command)}`)).toBe(true);
      for (const example of command.examples.filter((e) => !APART.has(e))) {
        for (const json of [false, true]) {
          // The choice of interests is made only while it is offered.
          const { h, calls } = scripted({ myInterestProfile: { chosenFields: [], fieldChoiceOffered: true, consents: [], inferred: [] } });
          const code = await h.run('--yes', ...(json ? ['--json'] : []), ...words(example));
          if (op) {
            expect(code, `${example}${json ? ' --json' : ''}: ${h.all()}`).toBe(0);
            expect(calls.map((c) => c.field)).toContain(op);
          } else {
            // The server does not serve its operation: NOT_AVAILABLE, nothing sent.
            expect(code, `${example}: ${h.all()}`).toBe(1);
            expect(h.all()).toContain('NOT_AVAILABLE');
            expect(calls).toEqual([]);
          }
        }
      }
    });
  }
});

describe('the account', () => {
  it('asks for a confirmation before an erasure or a deletion', async () => {
    const { h, calls } = scripted();
    expect(await h.run('me', 'data', 'erase', 'LOCATION')).toBe(2);
    expect(await h.run('me', 'delete', '@alice')).toBe(2);
    expect(calls).toEqual([]);
    expect(await h.run('--yes', 'me', 'delete', '@alice')).toBe(0);
    expect(calls[0].variables).toMatchObject({ handle: 'alice' });
  });
  it('names what the erasure of the health measures takes and what stays, before it is confirmed', async () => {
    const { h, calls } = scripted();
    expect(await h.run('me', 'data', 'erase', 'HEALTH_MEASURES')).toBe(2);
    expect(calls).toEqual([]);
    const asked = h.all();
    expect(asked).toMatch(/results measured by your steps are hidden at once, with their Feats, cancellable for 24 hours/);
    expect(asked).toMatch(/What stays: the experiences you created, their anonymous totals, your consent/);
    expect(await h.run('--yes', 'me', 'data', 'erase', 'HEALTH_MEASURES')).toBe(0);
    expect(calls[0]).toMatchObject({ field: 'requestBulkErasure', variables: { scope: 'HEALTH_MEASURES' } });
  });
});

describe('connections and private messages', () => {
  it('names the discussion with exactly one target', async () => {
    const { h, calls } = scripted({ accountByHandle: { id: 'a2' }, changeMessage: { id: 'm1', text: 'See you at 8', author: { handle: 'me' }, createdAt: '2026-11-08T10:00:00.000Z' } });
    expect(await h.run('messages', 'edit', 'm1', 'See you at 8', '--with', '@alice')).toBe(0);
    expect(calls.at(-1)).toMatchObject({ field: 'changeMessage', variables: { messageId: 'm1', text: 'See you at 8', discussion: { accountId: 'a2' } } });
    expect(h.lines.at(-1)).toBe('m1  2026-11-08T10:00:00.000Z  @me  See you at 8');
    expect(await h.run('messages', 'edit', 'm1', 'x', '--with', '@alice', '--group', 'g1')).toBe(2);
    expect(await h.run('messages', 'pin', 'm1')).toBe(2);
  });
  it('sets and clears the meeting point of a group chat', async () => {
    const { h, calls } = scripted();
    expect(await h.run('groups', 'meeting-point', 'g1', '--name', 'Bastille', '--point', '48.8532,2.3691')).toBe(0);
    expect(calls[0].variables).toMatchObject({ groupChatId: 'g1', place: { name: 'Bastille', point: { lat: 48.8532, lon: 2.3691 } } });
    expect(await h.run('groups', 'meeting-point', 'g1', '--clear')).toBe(0);
    expect(calls[1].variables).toMatchObject({ place: null });
    expect(await h.run('groups', 'meeting-point', 'g1', '--name', 'x')).toBe(2);
  });
  it('mutes, unmutes, silences and pins with fixed values', async () => {
    const { h, calls } = scripted();
    for (const argv of [['groups', 'mute', 'g1', '--mentions'], ['groups', 'unmute', 'g1'], ['messages', 'silence', '--group', 'g1', '--hours', '8'], ['messages', 'unsilence', '--group', 'g1'], ['messages', 'unpin', 'm1', '--group', 'g1']]) expect(await h.run(...argv)).toBe(0);
    expect(calls.map((c) => c.variables)).toMatchObject([{ muted: true, mentions: true }, { muted: false }, { silenced: true, hours: 8, discussion: { groupChatId: 'g1' } }, { silenced: false }, { pinned: false, messageId: 'm1' }]);
  });
});

describe('private universes', () => {
  it('answers join requests one by one or all at once, and the decline of all asks first', async () => {
    const { h, calls } = scripted({ accountByHandle: { id: 'a1' }, answerJoinRequest: { answered: 1, waiting: 2 }, answerAllJoinRequests: { answered: 2, waiting: 0 } });
    expect(await h.run('universes', 'join-requests', 'accept', '%club.', '@alice')).toBe(0);
    expect(calls.at(-1)).toMatchObject({ field: 'answerJoinRequest', variables: { accept: true, accountId: 'a1', universe: '%club.' } });
    expect(h.lines.at(-1)).toBe('answered 1, waiting 2');
    expect(await h.run('universes', 'join-requests', 'decline-all', '%club.')).toBe(2);
    expect(await h.run('--yes', 'universes', 'join-requests', 'decline-all', '%club.')).toBe(0);
    expect(calls.at(-1)).toMatchObject({ field: 'answerAllJoinRequests', variables: { accept: false } });
  });
  it('subscribes to a tier: the payment page', async () => {
    const { h, calls } = scripted({ startTierSubscription: { url: 'https://pay.test/x', expiresAt: '2026-11-08T11:00:00.000Z', accessFrom: null } });
    expect(await h.run('universes', 'tiers', 'subscribe', '%club.', 't1', '--interval', 'MONTH', '--automatic-renewal', '--immediate-access-consent', '--conditions-version', '1')).toBe(0);
    expect(calls[0].variables).toMatchObject({ universe: '%club.', input: { tierId: 't1', interval: 'MONTH', automaticRenewal: true, immediateAccessConsent: true, conditionsVersion: 1 } });
    expect(h.lines.at(-1)).toContain('open to pay: https://pay.test/x');
  });
});

describe('governance', () => {
  it('chooses a backup delegate or none', async () => {
    const { h, calls } = scripted({ accountByHandle: { id: 'a1' } });
    expect(await h.run('governance', 'backup-delegate', '%paris', '@alice')).toBe(0);
    expect(calls.at(-1)).toMatchObject({ field: 'setBackupDelegate', variables: { universe: '%paris', accountId: 'a1' } });
    expect(await h.run('governance', 'backup-delegate', '%paris', '--clear')).toBe(0);
    expect(calls.at(-1)!.variables).toMatchObject({ accountId: null });
    expect(await h.run('governance', 'backup-delegate', '%paris')).toBe(2);
  });
  it('changes an event by its id, the input flattened', async () => {
    const { h, calls } = scripted();
    expect(await h.run('events', 'change', 'e1', '--title', 'Night ride', '--clear', 'ROUTE', '--point', '{"lat":48.85,"lon":2.35}')).toBe(0);
    expect(calls[0].variables).toMatchObject({ input: { eventId: 'e1', title: 'Night ride', clear: ['ROUTE'], point: { lat: 48.85, lon: 2.35 } } });
  });
  it('has no command for a jury of an appeal: the leadership decides, else the platform team', async () => {
    const { h, calls } = scripted();
    for (const command of [['jury', 'accept', 's1'], ['jury', 'vote', 's1'], ['governance', 'duties']]) expect(await h.run('--yes', ...command), command.join(' ')).toBe(2);
    expect(calls).toEqual([]);
    await h.run('help', 'governance');
    expect(h.lines.at(-1)).not.toMatch(/\bjur(y|ies|or)/i);
    expect(tools().filter((t) => /jury/.test(t.name))).toEqual([]);
  });
  it('decides an appeal as the leadership, after a confirmation', async () => {
    const { h, calls } = scripted();
    const decide = ['moderation', 'decide-appeal', 's1', '--in', '%paris', '--outcome', 'REDUCED', '--reduced-to-days', '2', '--reasons', 'A first time'];
    expect(await h.run(...decide)).toBe(2);
    expect(calls).toEqual([]);
    expect(await h.run('--yes', ...decide)).toBe(0);
    expect(calls[0]).toMatchObject({ field: 'decideUniverseAppeal', variables: { universe: '%paris', sanctionId: 's1', outcome: 'REDUCED', reducedToDays: 2, reasons: 'A first time' } });
  });
  it('never requests the juries of an appeal, nor the reviews written for them', async () => {
    const { h, calls } = scripted({ universeAppeals: { items: [], next: null }, moderationLog: { items: [], next: null } });
    expect(await h.run('moderation', 'appeals', '%paris')).toBe(0);
    expect(await h.run('moderation', 'log', '%paris')).toBe(0);
    expect(calls.map((c) => c.field)).toEqual(['universeAppeals', 'moderationLog']);
    expect(calls[0].query).toMatch(/\bdecider\b/);
    expect(calls[1].query).toMatch(/\bappealOutcome\b/);
    for (const c of calls) expect(c.query).not.toMatch(/\bjuries\b|\bappealReviews\b/);
  });
});

describe('the moderation of universe discussions', () => {
  it('names a universe discussion by its address, resolved to its id', async () => {
    const { h, calls } = scripted({ universeDiscussion: (v: Record<string, unknown>) => ({ id: v.a === '%paris&velo' ? 'd1' : 'd2' }), moveUniverseDiscussion: { id: 'd1', address: '%paris&velo', lifetime: 'PERMANENT', status: 'OPEN' } });
    expect(await h.run('discussions', 'move', '%paris&velo', '--before', '%paris&general')).toBe(0);
    expect(calls.at(-1)).toMatchObject({ field: 'moveUniverseDiscussion', variables: { id: 'd1', before: 'd2' } });
    expect(h.lines.at(-1)).toBe('%paris&velo  PERMANENT OPEN');
    expect(await h.run('discussions', 'slow-mode', 'd9', '30')).toBe(0);
    expect(calls.at(-1)).toMatchObject({ field: 'setUniverseDiscussionSlowMode', variables: { id: 'd9', seconds: 30 } });
  });
  it('bans after a confirmation, lifts without', async () => {
    const { h, calls } = scripted({ accountByHandle: { id: 'a1' } });
    expect(await h.run('discussions', 'ban', 'd1', '@spammer', '--hours', '24')).toBe(2);
    expect(await h.run('--yes', 'discussions', 'ban', 'd1', '@spammer', '--hours', '24', '--article', '3')).toBe(0);
    expect(calls.at(-1)!.variables).toMatchObject({ id: 'd1', accountId: 'a1', banned: true, hours: 24, article: 3 });
    expect(await h.run('discussions', 'unban', 'd1', '@spammer')).toBe(0);
    expect(calls.at(-1)!.variables).toMatchObject({ banned: false });
  });
});

describe('the paid tiers', () => {
  it('gives the payment page of a subscription, never pays, and asks first', async () => {
    const { h, calls } = scripted({ startSubscription: { url: 'https://checkout.test/s', expiresAt: '2026-11-08T11:00:00.000Z' } });
    expect(await h.run('subscription', 'start', 'X2', '--interval', 'YEAR', '--automatic-renewal')).toBe(2);
    expect(await h.run('--yes', 'subscription', 'start', 'X2', '--interval', 'YEAR', '--automatic-renewal')).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0].variables).toMatchObject({ tier: 'X2', interval: 'YEAR', automaticRenewal: true });
    expect(h.lines.at(-1)).toContain('open: https://checkout.test/s');
  });
  it('sends the billing day with its subscription', async () => {
    const { h, calls } = scripted({ billingDayOffer: { amount: 120, currency: 'EUR' } });
    expect(await h.run('subscription', 'billing-day', 'offer', '15', '--kind', 'TIER_SUBSCRIPTION', '--universe', '%club.', '--settle-now')).toBe(0);
    expect(calls[0].variables).toEqual({ input: { day: 15, settleNow: true }, subscription: { kind: 'TIER_SUBSCRIPTION', universe: '%club.' } });
  });
});

describe('favorite universes and their alerts', () => {
  it('lists them and turns the alerts of one on', async () => {
    const favorites = { offered: false, items: [{ universe: '%paris', alerts: true, private: false }, { universe: '%lyon', alerts: false, private: false }] };
    const { h, calls } = scripted({ favoriteUniverses: favorites, setUniverseAlerts: favorites });
    expect(await h.run('universes', 'favorite', 'list')).toBe(0);
    expect(h.lines.at(-1)).toBe('%paris  alerts on\n%lyon');
    expect(await h.run('universes', 'favorite', 'alerts-on', '%paris')).toBe(0);
    expect(calls.at(-1)).toMatchObject({ field: 'setUniverseAlerts', variables: { universe: '%paris', alerts: true } });
  });
});

describe('search, clips and interests', () => {
  it('adds interests from --tags, --universes and --fields', async () => {
    const { h, calls } = scripted({ addInterests: { chosenFields: [], fieldChoiceOffered: false, consents: [], inferred: [] } });
    expect(await h.run('interests', 'add', '--tags', '#football,velo', '--universes', '%paris', '--universe-fields', 'POLITICS', '--consent')).toBe(0);
    expect(calls[0].variables.interests).toEqual([{ tag: 'football' }, { tag: 'velo' }, { universe: '%paris' }, { field: 'POLITICS', consent: true }]);
    expect(await h.run('interests', 'add')).toBe(2);
    expect(await h.run('interests', 'add', '--interests', '[{"tag":"x"}]')).toBe(0);
    expect(calls[1].variables.interests).toEqual([{ tag: 'x' }]);
  });
  it('forgets some interests, or the whole profile (null)', async () => {
    const { h, calls } = scripted();
    expect(await h.run('--yes', 'interests', 'forget', '--all')).toBe(0);
    expect(calls[0].variables).toMatchObject({ interests: null });
    expect(await h.run('--yes', 'interests', 'forget', '--tags', 'x')).toBe(0);
    expect(calls[1].variables).toMatchObject({ interests: [{ tag: 'x' }] });
    expect(await h.run('--yes', 'interests', 'forget')).toBe(2);
    expect(await h.run('--yes', 'interests', 'forget', '--all', '--tags', 'x')).toBe(2);
  });
  it('searches and writes what it found', async () => {
    const { h, calls } = scripted({ search: { addresses: ['%paris'], tags: ['velo'], accounts: [{ handle: 'alice' }], universeResults: [], posts: [{ id: 'p1', createdAt: '2026-11-08T10:00:00.000Z', author: { handle: 'bob' }, text: 'Velo in Paris', universe: '%paris' }], postsStatus: 'OK', next: 'n1' } });
    expect(await h.run('search', 'velo paris', '--order', 'DATE')).toBe(0);
    expect(calls[0].variables).toMatchObject({ query: 'velo paris', order: 'DATE' });
    expect(h.lines.at(-1)).toBe('addresses: %paris\ntags: #velo\naccounts: @alice\np1  2026-11-08T10:00:00.000Z  @bob  %paris  Velo in Paris\nnext: n1');
  });
});
