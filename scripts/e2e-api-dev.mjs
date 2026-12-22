#!/usr/bin/env node
// The journey of the CLI on the server in dev, by hand or in a host-side check (README § The new
// backend): a headless sign-up by e-mail code (an adult's date of birth and country, the code on stdin, the handle taken), whoami, the profile with its avatar, the map avatar (its parts free),
// the map effects (the catalog, wearing and sending refused while none is held, the collections not on sale, a mute read back), the
// universe map effects proposal of a universe without leadership, the
// portrait generator's quota, the universe wardrobe and the outfits, its pin on the map with its portrait and effects,
// posts (two images in the first post of a new universe and its sub-level, a clip when BREAKROCKS_E2E_CLIP names a vertical MP4), a
// reply, a quote and a repost into %root, a like, the thread, the universe feed, join and leave (read back), follow and
// unfollow (read back), a group and a quick poll, its changes (catch-up), delete (read back), another environment refused, the timeline;
// with a second account of the mailbox: a connection asked and accepted, direct messages both ways (read back, one deleted), a
// block and an unblock (read back on both sides), the connection ended; a command not served, sign-out, sign-in again, and both
// accounts deleted (a fresh sign-in: the deletion itself, in its recovery window), signed out.
// Each run makes its own accounts (a handle of the time), so a run never depends on an earlier one; what is waited for (media
// processed, an index written, a reader's side of a block) is read again until a deadline, never after a fixed delay.
// The e-mail codes come from the dev e2e mailbox (*@inbox.dev.break.rocks) through the server's helper
// (tools/e2e-mailbox/cli.ts): BREAKROCKS_SERVER_DIR names the server checkout (default: a sibling checkout named server), AWS_PROFILE its
// credentials (default breakrocks-dev). A fresh configuration folder per account in the system's temporary folder, the tokens in
// a file (no keychain), removed at the end. No address, code nor token is printed. Never run against prod. Exit 0 when every
// step passed, 1 at the first that failed. Usage: npm run build && node scripts/e2e-api-dev.mjs
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const serverDir = resolve(process.env.BREAKROCKS_SERVER_DIR ?? join(root, '..', 'server'));
const started = Date.now();
const configs = [];
/** A person of the journey: its own configuration folder (its profile, its session). */
function person() {
  const config = mkdtempSync(join(tmpdir(), 'breakrocks-e2e-api-'));
  configs.push(config);
  const env = { ...process.env, BREAKROCKS_CONFIG_DIR: config, BREAKROCKS_KEYCHAIN: 'off', NO_COLOR: '1' };
  delete env.BREAKROCKS_PROFILE;
  return { config, env };
}
const cleanUp = () => { for (const c of configs) rmSync(c, { recursive: true, force: true }); };
const first = person();
const config = first.config;
let as = first;

/** Runs the CLI as [as] (or as the person given first) with --env dev and --json: its exit code, its JSON answer, its stderr. */
function cli(...args) {
  const options = typeof args[0] === 'object' && !Array.isArray(args[0]) ? args.shift() : {};
  const who = options.as ?? as;
  const r = spawnSync(process.execPath, [join(root, 'bin', 'breakrocks.js'), '--env', 'dev', ...args, '--json'], { env: who.env, encoding: 'utf8', input: options.input });
  let out;
  try { out = JSON.parse(r.stdout || 'null'); } catch { out = r.stdout; }
  return { code: r.status, out, err: r.stderr };
}
/** [text] with its e-mail addresses masked: no address is printed. */
const masked = (text) => text.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<address>');
function fail(step, detail) {
  console.log(`FAIL ${step}${detail ? `: ${masked(detail)}` : ''}`);
  cleanUp();
  process.exit(1);
}
function expectOk(step, r, check = () => true) {
  const ok = r.code === 0 && check(r.out);
  if (!ok) fail(step, `exit ${r.code} ${JSON.stringify(r.out)} ${r.err.trim()}`);
  console.log(`ok   ${step}`);
  return r.out;
}
/** A refusal expected: the answer's error and its code, whatever the exit code. */
const refusal = (r) => ({ ...r, code: 0 });
/** Waits [ms] without spinning nor starting a process. */
const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/**
 * Runs [run] again until [done] holds for its result or [seconds] have passed (from 0.5 s between tries up to 3 s): the
 * last result, for expectOk to judge. For what the server writes a moment later (media processed, an index, a reader).
 */
function poll(run, done, seconds = 60) {
  const deadline = Date.now() + seconds * 1000;
  let delay = 500;
  let r = run();
  while (!done(r) && Date.now() < deadline) { wait(Math.min(delay, Math.max(0, deadline - Date.now()))); delay = Math.min(delay * 2, 3000); r = run(); }
  return r;
}
function mailCode(step, address, since) {
  const r = spawnSync('npx', ['tsx', 'tools/e2e-mailbox/cli.ts', 'code', address, '--since', String(since), '--timeout', '90'], { cwd: serverDir, env: { ...process.env, AWS_PROFILE: process.env.AWS_PROFILE ?? 'breakrocks-dev' }, encoding: 'utf8', shell: process.platform === 'win32' });
  const code = r.stdout.trim();
  // Neither the address nor the code is printed: the helper's message only (fail masks its addresses).
  if (r.status !== 0 || !/^[0-9]{8}$/.test(code)) fail(`${step}: the e-mail code`, r.stderr.trim());
  // As the e-mail shows it: two groups of four.
  return `${code.slice(0, 4)} ${code.slice(4)}`;
}
// The date of birth and the country of every sign-up (specs v214.0.0: 18 years to register), given on both runs: an
// adult's, the server refusing a registration without them (LEGAL_BIRTH_DATE_REQUIRED). A sign-in sends none.
const ADULT = ['--birth-date', '2000-01-01', '--country', 'FR'];
function signIn(step, address, signUp) {
  const since = Date.now() - 2000;
  expectOk(`${step}: code sent`, cli('login', '--email', address, ...(signUp ? ['--sign-up', ...ADULT] : [])), (o) => o?.codeSent === true);
  return expectOk(`${step}: code typed`, cli('login', '--email', address, '--code', mailCode(step, address, since), ...(signUp ? ADULT : [])), (o) => o?.session?.kind === 'untrusted');
}

/** A PNG of [w]×[h] pixels of one colour (no file in git, no dependency). */
function png(path, w, h, rgb) {
  const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type, data) => { const t = Buffer.from(type); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, sum]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgb).flat())]);
  writeFileSync(path, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk('IEND', Buffer.alloc(0))]));
  return path;
}

const stamp = Date.now();
const address = `cli-e2e-${stamp}@inbox.dev.break.rocks`;
const handle = `cli_e2e_${String(stamp).slice(-8)}`;
const text = `CLI e2e ${new Date().toISOString()}`;
const red = png(join(config, 'red.png'), 64, 48, [200, 30, 30]);
const blue = png(join(config, 'blue.png'), 48, 64, [30, 30, 200]);
// The sign-up: the code given on the standard input, the handle taken.
const since = Date.now() - 2000;
expectOk('sign-up: code sent', cli('login', '--email', address, '--sign-up', ...ADULT), (o) => o?.codeSent === true);
const account = expectOk('sign-up: code typed (stdin), handle taken', cli({ input: mailCode('sign-up', address, since) }, 'login', '--email', address, '--code', '-', ...ADULT, '--handle', handle), (o) => o?.session?.kind === 'untrusted' && o.handle === handle);
expectOk('whoami', cli('whoami'), (o) => o.account?.id === account.accountId && o.account.handle === handle);
// The answer is the card (api/identity.graphql, type Card): the display name in name, the avatar a string.
expectOk('profile set (name, bio, avatar)', cli('me', 'profile', 'set', '--display-name', 'CLI E2E', '--bio', 'The CLI journey', '--avatar-file', red), (o) => o.name === 'CLI E2E' && typeof o.avatar === 'string' && o.avatar.length > 0);
expectOk('profile show', cli('me', 'profile', 'show'), (o) => o.name === 'CLI E2E' && typeof o.avatar === 'string' && o.bio === 'The CLI journey');
// Every part of the avatar catalog is free: a part comes without a price, a currency nor whether it is owned.
expectOk('map avatar: parts without a price', cli('map', 'avatar'), (o) => o === null || (Array.isArray(o.parts) && o.parts.every((p) => !!p.id && !['priceMinor', 'currency', 'free', 'owned'].some((k) => k in p))));
const post = expectOk('post in %root', cli('posts', 'create', `${text} #clie2e`, '--in', '%root'), (o) => !!o.id && o.tags?.includes('clie2e'));
const universe = `%clie2e${String(stamp).slice(-6)}`;
// A public universe and its levels are created by their first post, which carries its images (the upload names the posting
// address, no universe is looked up).
const images = expectOk('a new universe and its sub-level, by a first post with two images', cli('posts', 'create', 'Two images', '--in', `${universe}/sub`, '--image', red, '--alt', 'Red', '--image', blue, '--alt', 'Blue'), (o) => o.universe === `${universe}/sub` && o.images?.length === 2);
expectOk('resolve an address (resolveAddress)', cli('explore', 'resolve', `${universe}/sub`), (o) => typeof o?.address === 'string' && typeof o.url === 'string');
if (process.env.BREAKROCKS_E2E_CLIP) expectOk('post with a vertical clip', cli('posts', 'create', 'A clip', '--in', universe, '--video', process.env.BREAKROCKS_E2E_CLIP), (o) => !!o.clip?.id);
// The first post carried images: its universe is placed once the media are processed, a moment later.
expectOk('the new universe (placed when its first post is published)', poll(() => cli('universes', 'show', universe), (r) => r.out?.universe?.exists === true), (o) => o.universe?.exists === true);
// A post is published once its media are processed: replies wait for it (NOT_PUBLISHED meanwhile).
const reply = poll(() => cli('posts', 'reply', images.id, 'A reply', '--image', blue), (r) => r.out?.error?.code !== 'NOT_PUBLISHED');
expectOk('reply with an image (once the post is published)', reply, (o) => o.parentId === images.id);
expectOk('quote into %root', cli('posts', 'quote', images.id, 'A quote', '--in', '%root'), (o) => o.universe === '%root');
expectOk('repost into %root', cli('posts', 'repost', images.id, '--universe', '%root'), (o) => o.universe === '%root');
expectOk('like', cli('posts', 'like', images.id), (o) => o.likedByMe === true);
expectOk('thread', cli('posts', 'thread', images.id), (o) => Array.isArray(o.items));
expectOk('universe feed', cli('posts', 'list', `${universe}/sub`), (o) => o.items?.some((p) => p.id === images.id));
const readerRole = () => cli('universes', 'show', universe).out?.universe?.myReaderRole;
expectOk('join', cli('universes', 'join', universe), (o) => o !== null && typeof o === 'object');
expectOk('joined: a resident', { code: 0, out: readerRole(), err: '' }, (role) => role === 'RESIDENT');
// The universe map effects proposal in this public universe without leadership (map effects open in dev). Without a
// value it is refused; with one it is filed, or refused by the voting requirement of a new account, never by a map effects code.
const MAP_EFFECTS_CODES = ['PROPOSAL_UNIVERSE_MAP_EFFECTS_REQUIRED', 'UNIVERSE_MAP_EFFECTS_PROPOSAL_NOT_OFFERED', 'MAP_EFFECTS_NOT_OPEN'];
expectOk('map effects proposal: no value, refused', { ...cli('proposals', 'file', universe, '--kind', 'UNIVERSE_MAP_EFFECTS', '--title', 'Map effects'), code: 0 }, (o) => o?.error?.code === 'PROPOSAL_UNIVERSE_MAP_EFFECTS_REQUIRED');
expectOk('map effects proposal: STILL, filed or refused by the voting requirement', { ...cli('proposals', 'file', universe, '--kind', 'UNIVERSE_MAP_EFFECTS', '--title', 'Still map effects', '--map-effects', 'STILL'), code: 0 },
  (o) => (o?.error ? !!o.error.code && !MAP_EFFECTS_CODES.includes(o.error.code) : o?.kind === 'UNIVERSE_MAP_EFFECTS' && o.change?.mapEffects === 'STILL'));
// The living map avatars: the map effects (open in dev, nothing sold there: no effect is held, so wearing and sending one are
// refused), the portrait generator's quota, the universe wardrobe and its universe map effects, the outfits, and the map read
// back with each person's portrait and effects. Nothing paid: the effect collections are not on sale (EFFECT_SALES_NOT_OPEN).
const refusedWith = (code) => (o) => o?.error?.code === code;
const catalog = expectOk('map effects: the catalog', cli('map', 'effects', 'catalog', '--limit', '100'), (o) => Array.isArray(o?.items) && o.items.length > 0 && o.items.every((e) => e.id && ['RING', 'AURA', 'EMOTE'].includes(e.kind)));
const ring = catalog.items.find((e) => e.kind === 'RING');
const emote = catalog.items.find((e) => e.kind === 'EMOTE');
expectOk('map effects: none held, none worn', cli('map', 'effects', 'show'), (o) => Array.isArray(o?.held) && o.held.length === 0 && o.shown?.ring === null && o.shown?.aura === null && o.shown?.emote === null);
if (ring) expectOk('map effects: wearing a ring effect not held, refused', { ...cli('map', 'effects', 'wear', '--ring', ring.id), code: 0 }, refusedWith('MAP_EFFECT_NOT_HELD'));
if (emote) expectOk('map effects: a map emote not held, refused', { ...cli('map', 'effects', 'emote', emote.id), code: 0 }, refusedWith('MAP_EFFECT_NOT_HELD'));
const included = catalog.items.find((e) => e.included);
if (included) expectOk('map effects: an included effect without Plus, refused', { ...cli('map', 'effects', 'add-included', included.id), code: 0 }, refusedWith('INCLUDED_EFFECTS_TIER_REQUIRED'));
expectOk('map effects: the effect collections are not on sale', { ...cli('map', 'effects', 'collections'), code: 0 }, refusedWith('EFFECT_SALES_NOT_OPEN'));
expectOk('map effects: wear none', cli('map', 'effects', 'wear'), (o) => o?.shown?.ring === null && o.shown.aura === null);
expectOk('map portrait: the free generations of the month', cli('map', 'portrait', 'quota'), (o) => Number.isInteger(o?.freePerMonth) && Number.isInteger(o.freeLeft) && o.freeLeft <= o.freePerMonth);
expectOk('map portrait: no generated portrait', cli('map', 'portrait', 'show'), (o) => o === null);
expectOk('universe wardrobe: empty, its universe map effects ALL', cli('universes', 'wardrobe', universe), (o) => o?.universe === universe && Array.isArray(o.pieces) && o.pieces.length === 0 && /^#[0-9A-F]{6}$/i.test(o.ringColor) && o.mapEffects === 'ALL');
expectOk('universe outfits: none', cli('map', 'outfits'), (o) => Array.isArray(o?.outfits) && o.outfits.length === 0 && o.exploreUniverse === null);
// The map read back: locatable in the universe, its own pin carries its portrait (its profile photo) and no map effect.
expectOk('locatable in the universe', cli('map', 'locatable', 'on', universe, '--activity', 'CLI journey', '--point', '48.8566,2.3522', '--minutes', '15'), (o) => o?.universe === universe);
const pinOf = (o) => (Array.isArray(o) ? o.find((l) => l.universe === universe) : undefined);
expectOk('the map: its pin with its portrait and no map effect', cli('map', 'locatable'), (o) => { const pin = pinOf(o); return !!pin && ['PHOTO', 'INITIAL', 'PARTS'].includes(pin.portrait?.source) && pin.effects === null; });
expectOk('no longer locatable', cli('map', 'locatable', 'off', universe), () => true);
expectOk('leave', cli('universes', 'leave', universe, '--yes'), (o) => o?.name === universe);
expectOk('left: no longer a resident', { code: 0, out: readerRole(), err: '' }, (role) => !!role && role !== 'RESIDENT');
// Follow an author of %root other than this account (an account, or an account in a universe: a universe alone is not followed).
const other = (cli('posts', 'list', '%root').out?.items ?? []).map((p) => p.author?.handle).find((h) => h && h !== handle);
if (other) {
  // follow answers a Following (api/graph.graphql: account, everywhere, universes), unfollow a Boolean, is-following
  // the Relation of the account (relations).
  expectOk(`follow @${other}`, cli('accounts', 'follow', `@${other}`), (o) => o?.account?.handle === other && o.everywhere === true);
  expectOk('is following', cli('accounts', 'is-following', `@${other}`), (o) => o?.follows === true);
  expectOk('unfollow', cli('accounts', 'unfollow', `@${other}`), (o) => o === true);
  expectOk('no longer following', cli('accounts', 'is-following', `@${other}`), (o) => o?.follows === false);
  // Muting another person's map effects (never told), read back, then seen again.
  expectOk(`map effects: mute @${other}`, cli('map', 'effects', 'mute', `@${other}`), (o) => o === true);
  expectOk('map effects: muted, read back', cli('map', 'effects', 'muted'), (o) => o?.items?.some((a) => a.handle === other));
  expectOk(`map effects: unmute @${other}`, cli('map', 'effects', 'unmute', `@${other}`), (o) => o === false);
  expectOk('map effects: no longer muted', cli('map', 'effects', 'muted'), (o) => Array.isArray(o?.items) && !o.items.some((a) => a.handle === other));
  // A group with an account not connected: the group made, the invitation refused told beside it (or, on a server
  // without partial answers yet, left out).
  const group = expectOk('a group with an account not connected', cli('messages', 'groups', 'create', `CLI e2e ${stamp}`, `@${other}`), (o) => !!o?.group?.id && Array.isArray(o.refused) && o.refused.every((r) => r.accountId && r.code));
  expectOk('a quick poll in the group (its discussion by its id)', cli('messages', 'quick-poll', 'Ride on Sunday?', '--choices', 'yes,no', '--group', group.group.id), (o) => !!o?.id);
  const said = expectOk('a message in the group', cli('messages', 'groups', 'send', group.group.id, 'Catching up'), (o) => !!o?.id);
  // The catch-up: the new messages since a time, the pages followed to the end (messageChanges; its index lags a moment).
  const sinceHour = new Date(Date.now() - 3600_000).toISOString();
  const changes = poll(() => cli('messages', 'changes', '--group', group.group.id, '--since', sinceHour), (r) => r.code !== 0 || r.out?.items?.some((m) => m.id === said.id), 30);
  expectOk('the changes of the group since an hour (the catch-up)', changes, (o) => o?.items?.some((m) => m.id === said.id) && !o.next);
}
const gone = expectOk('a post to delete', cli('posts', 'create', 'To delete', '--in', '%root'), (o) => !!o.id);
expectOk('delete', cli('posts', 'delete', gone.id, '--yes'), (o) => o?.id === gone.id && o.deleted === true);
expectOk('deleted: no longer read', cli('posts', 'show', gone.id), (o) => o?.post === null);
// A session of dev is never used for another environment (nothing sent).
expectOk('another environment refused', refusal(cli('--env', 'prod', 'whoami')), (o) => o?.error?.code === 'ENV_MISMATCH');
// The home feed (the timeline) is written after the post (asynchronously): read again for up to 30 s.
const inFeed = (o) => o?.items?.some((p) => p.id === post.id);
expectOk('the home feed: the post in it', poll(() => cli('posts', 'feed', '--limit', '20'), (r) => r.code !== 0 || inFeed(r.out), 30), inFeed);
// A second person of the mailbox (its own configuration folder): a connection, direct messages, a block. Each run makes its
// own two accounts, so nothing is left from an earlier run to read.
const second = person();
const address2 = `cli-e2e-${stamp}-b@inbox.dev.break.rocks`;
const handle2 = `cli_e2e_${String(stamp).slice(-8)}b`;
as = second;
const since2 = Date.now() - 2000;
expectOk('second account: sign-up, code sent', cli('login', '--email', address2, '--sign-up', ...ADULT), (o) => o?.codeSent === true);
const account2 = expectOk('second account: code typed, handle taken', cli('login', '--email', address2, '--code', mailCode('second account', address2, since2), ...ADULT, '--handle', handle2), (o) => o?.session?.kind === 'untrusted' && o.handle === handle2);
as = first;
const A = { as: first };
const B = { as: second };
// A handle just taken is found a moment later (the handles' index): read again until it is, then each account by its id.
expectOk('second account: found by its handle', poll(() => cli('accounts', 'show', `@${handle2}`), (r) => r.code === 0 && r.out?.id === account2.accountId, 60), (o) => o?.id === account2.accountId);
const idA = account.accountId;
const idB = account2.accountId;
const relation = (who, of) => cli(who, 'accounts', 'is-following', of);
// The connection: asked with a message, seen by the other, accepted, read back on both sides.
expectOk('connection: it can be asked', cli('connections', 'state', idB), (o) => o?.accountId === account2.accountId && o.connected === false && o.canRequest === true);
expectOk('connection: asked', cli('connections', 'request', idB, 'Hello from the CLI journey'), (o) => o?.accountId === account2.accountId && o.requestSent === true);
expectOk('connection: the request received', poll(() => cli(B, 'connections', 'requests'), (r) => r.code !== 0 || r.out?.items?.some((q) => q.account?.id === account.accountId), 30), (o) => o.items.some((q) => q.account?.id === account.accountId));
expectOk('connection: accepted', cli(B, 'connections', 'accept', idA), (o) => o?.accountId === account.accountId);
expectOk('connection: connected, read back', poll(() => relation(A, idB), (r) => r.code !== 0 || r.out?.connected === true, 30), (o) => o?.connected === true);
// Direct messages both ways, read back by the other, one deleted for both (read back).
const dm = expectOk('direct message: sent', cli('messages', 'direct', 'send', idB, `Hello ${stamp}`), (o) => !!o?.id && o.text === `Hello ${stamp}`);
const hasMessage = (id) => (r) => r.code !== 0 || r.out?.items?.some((m) => m.id === id);
expectOk('direct message: read by the other', poll(() => cli(B, 'messages', 'direct', 'read', idA), hasMessage(dm.id), 30), (o) => o.items.some((m) => m.id === dm.id && m.author?.id === account.accountId));
expectOk('direct message: the conversation in the inbox of the other', poll(() => cli(B, 'messages', 'inbox'), (r) => r.code !== 0 || r.out?.items?.some((x) => x.account?.id === account.accountId), 30), (o) => o.items.some((x) => x.account?.id === account.accountId));
const answer = expectOk('direct message: answered', cli(B, 'messages', 'direct', 'send', idA, 'Hello back'), (o) => !!o?.id);
expectOk('direct message: the answer read', poll(() => cli('messages', 'direct', 'read', idB), hasMessage(answer.id), 30), (o) => o.items.some((m) => m.id === answer.id));
expectOk('direct message: deleted for both', cli('messages', 'direct', 'delete', dm.id, '--with', idB, '--yes'), (o) => o?.id === dm.id);
const goneFor = (id) => (o) => !o?.items?.some((m) => m.id === id && !m.deleted);
expectOk('direct message: deleted, read back by the other', poll(() => cli(B, 'messages', 'direct', 'read', idA), (r) => r.code !== 0 || goneFor(dm.id)(r.out), 30), goneFor(dm.id));
// A block and its unblock: read back on both sides (the other side is written by the relations reader, a moment later).
expectOk('block', cli('accounts', 'block', idB), (o) => o === true);
expectOk('blocked, read back', relation(A, idB), (o) => o?.blocked === true);
expectOk('blocked: the other side', poll(() => relation(B, idA), (r) => r.code !== 0 || r.out?.blockedBy === true, 30), (o) => o?.blockedBy === true);
expectOk('unblock', cli('accounts', 'unblock', idB), (o) => o === true || o === false);
expectOk('unblocked, read back', relation(A, idB), (o) => o?.blocked === false);
expectOk('unblocked: the other side', poll(() => relation(B, idA), (r) => r.code !== 0 || r.out?.blockedBy === false, 30), (o) => o?.blockedBy === false);
// The connection ended when the block left it standing (a block may end it), read back.
if (relation(A, idB).out?.connected) expectOk('connection: ended', cli('connections', 'remove', idB, '--yes'), (o) => o?.accountId === account2.accountId);
expectOk('connection: no longer connected, read back', poll(() => relation(A, idB), (r) => r.code !== 0 || r.out?.connected === false, 30), (o) => o?.connected === false);
// The second account deleted (a fresh sign-up: the request is the deletion itself, in its recovery window), signed out.
const deletion = (o) => typeof o?.requestedAt === 'string' && Date.parse(o.effectiveAt) > Date.now();
expectOk('second account: deleted', cli(B, 'me', 'delete', handle2, '--yes'), deletion);
expectOk('second account: its deletion read back', cli(B, 'me', 'delete', 'confirm'), deletion);
expectOk('second account: logout', cli(B, 'logout'), (o) => o.signedOut);
// A command the CLI keeps for a service no longer served: refused by the CLI itself, nothing sent (src/errors.ts notServed).
expectOk('not served there', refusal(cli('look', 'personal', 'saved')), (o) => o?.error?.code === 'NOT_AVAILABLE' && o.error.source === 'cli' && o.error.operation === 'the personal themes saved');
expectOk('logout', cli('logout'), (o) => o.signedOut && o.revoked);
expectOk('signed out', refusal(cli('whoami')), (o) => o?.error?.code === 'SIGN_IN_REQUIRED');
signIn('sign-in again', address, false);
expectOk('whoami again', cli('whoami'), (o) => o.account?.id === account.accountId && o.account?.name === 'CLI E2E');
// The first account deleted on this fresh sign-in, read back, signed out.
expectOk('deleted', cli('me', 'delete', handle, '--yes'), deletion);
expectOk('its deletion read back', cli('me', 'delete', 'confirm'), deletion);
expectOk('logout again', cli('logout'), (o) => o.signedOut);
cleanUp();
console.log(`journey done on dev in ${Math.round((Date.now() - started) / 1000)} s: ${account.accountId} @${handle}, ${account2.accountId} @${handle2}`);
