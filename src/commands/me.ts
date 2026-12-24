// The account itself (the operations of before specs v83.1.0 still without a command): its profile
// and its links, its avatar, its handle and its email address, the deletion of the account, its data
// requests (a copy, a bulk erasure, a rectification: GDPR art. 15 to 17), the onboarding, the personal invitation
// link, what it did (its interactions, its liked and reposted posts, its reports) and the exceptions of who may
// invite it.
import { apiCommand } from '../api/command.js';
import type { Context } from '../context.js';
import { platformRefusal, usageError } from '../errors.js';
import { checkImage, uploadAvatar } from '../media.js';
import { pageText } from './shared.js';
import type { Command } from '../registry.js';
import { bool, object, str } from '../schema.js';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { readJson, writePrivate } from '../config.js';
import { outputSchema, selection } from '../api/graphql.js';
import { readApiSession, callApi, apiAuthPost } from '../api/session.js';
import { currentSessionFile } from '../former-names.js';

const AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

type Profile = { id?: string; handle?: string; name?: string | null; bio?: string | null; links?: { label?: string | null; url: string }[] };
const profileText = (r: unknown) => {
  const p = r as Profile | null;
  if (!p) return '(none)';
  return [`@${p.handle ?? '?'}  ${p.name ?? ''}`, ...(p.bio ? [p.bio] : []), ...(p.links ?? []).map((l) => `link: ${l.label ? `${l.label} ` : ''}${l.url}`)].join('\n');
};

export const meProfileShow: Command<Record<string, never>, Profile> = {
  name: 'me profile show', summary: 'Show the profile card: handle, name, bio, links', api: 'me',
  examples: ['breakrocks me profile show', 'breakrocks me profile show --json'],
  input: object({}),
  output: outputSchema('Card!', 1),
  run: async (ctx) => (await callApi<{ me: { card: Profile } }>(ctx, `{ me { card ${selection('Card', 1)} } }`)).me.card,
  text: profileText, quiet: (p) => p.id,
};

export const meProfileSet = apiCommand({
  name: 'me profile set', summary: 'Change the profile: display name, bio, links, avatar (updateProfile; --avatar-file: an image sent first)',
  description: 'Only the fields given change; the answer is the card of the account. --links: [{ "label", "url" }] (JSON), the whole list. --avatar-file: a JPEG, PNG or WebP image sent first, then set as the avatar; --clear AVATAR removes it (BIO, DISPLAY_NAME empty them).',
  kind: 'mutation', op: 'updateProfile', dry: true, rename: { 'input.name': 'displayName' },
  descriptions: { displayName: 'The display name', bio: 'The bio', links: 'The links: [{ "label", "url" }] (JSON)', avatar: 'The upload id of an avatar already sent' },
  extra: { avatarFile: { type: 'string', description: 'An image file for the avatar: JPEG, PNG or WebP, 10 MB at most' }, clear: { type: 'array', items: { type: 'string', enum: ['AVATAR', 'BIO', 'DISPLAY_NAME'] }, description: 'Parts to remove (AVATAR, BIO, DISPLAY_NAME)' } },
  prepare: async (i, ctx: Context) => {
    const { avatarFile, clear, ...rest } = i;
    for (const part of (clear as string[] | undefined) ?? []) {
      if (part === 'AVATAR') rest.avatar = null;
      else if (part === 'BIO') rest.bio = '';
      else if (part === 'DISPLAY_NAME') rest.displayName = '';
    }
    if (avatarFile === undefined) return rest;
    if (rest.avatar !== undefined) throw usageError('INVALID_INPUT', '--avatar or --avatar-file, one of them');
    const image = checkImage(ctx, String(avatarFile), undefined, undefined, AVATAR_TYPES);
    if (rest.dryRun) return { ...rest, avatar: `<upload of ${image.name}>` };
    return { ...rest, avatar: await uploadAvatar(ctx, image) };
  },
  text: profileText,
  examples: ['breakrocks me profile set --display-name "Alice" --bio "Cyclist in Paris"', 'breakrocks me profile set --avatar-file ./me.png', 'breakrocks me profile set --links \'[{"label":"Site","url":"https://example.com"}]\''],
});

export const meHandleCheck = apiCommand({
  name: 'me handle check', summary: 'Whether a handle is free to take (handleAvailability)', kind: 'query', op: 'handleAvailability', positionals: ['handle'], descriptions: { handle: 'The handle, without @' },
  text: (r) => { const a = r as { handle: string; available: boolean; reason?: string | null } | null; return a ? `@${(a.handle ?? '').replace(/^@/, '')}  ${a.available ? 'available' : `taken${a.reason ? ` (${a.reason})` : ''}`}` : '(none)'; },
  examples: ['breakrocks me handle check alice'],
});
export const meHandleChange = apiCommand({
  name: 'me handle change', summary: 'Change the handle of the account (changeHandle)', kind: 'mutation', op: 'changeHandle', positionals: ['handle'], descriptions: { handle: 'The new handle, without @' }, depth: 1,
  confirm: (i) => `Change the handle to @${String(i.handle)}? The old one is no longer yours.`, text: profileText,
  examples: ['breakrocks me handle change alice2 --yes'],
});


// ---- The change of the e-mail address: the auth routes of the server, on a fresh sign-in (10 minutes at most) ----

/** The change started by this profile (`me email change`), for `me email confirm`: the server keeps one pending 10 minutes. */
type PendingChange = { email: string; accountId: string; startedAt: number; confirmFormer: boolean };
const EMAIL_CHANGE_MS = 10 * 60_000;
const changeFile = (ctx: Context) => currentSessionFile(ctx, join(ctx.store.dir, 'sessions', `${ctx.profileName}.email-change.json`));
const signedInId = (ctx: Context): string => {
  const s = readApiSession(ctx);
  if (!s) throw platformRefusal('SIGN_IN_REQUIRED', 'Not signed in on the server');
  return s.accountId;
};

export const meEmailChange: Command<{ email: string }, boolean> = {
  name: 'me email change', summary: 'Ask to change the email address: a code is sent to the new one (POST /auth/email/change/start)',
  description: 'A fresh sign-in (within 10 minutes) is needed; an account signed in by e-mail gets a second code at its former address (me email confirm --former-code).',
  examples: ['breakrocks me email change new@example.com'],
  input: object({ email: str('The new email address') }, ['email']), output: bool('A code was sent'), args: { positionals: ['email'] },
  run: async (ctx, i) => {
    const email = i.email.trim();
    const out = await apiAuthPost(ctx, '/auth/email/change/start', { newEmail: email }, 'The change of the e-mail address');
    const confirmFormer = out.confirmFormer === true;
    writePrivate(changeFile(ctx), JSON.stringify({ email, accountId: signedInId(ctx), startedAt: ctx.now(), confirmFormer } satisfies PendingChange));
    if (confirmFormer) ctx.progress('A second code was sent to the former address: breakrocks me email confirm <code> --former-code <code of the former address>');
    return true;
  },
  text: (r) => (r ? 'code sent: breakrocks me email confirm <code>' : 'nothing changed'),
};
export const meEmailConfirm: Command<{ code: string; formerCode?: string }, boolean> = {
  name: 'me email confirm', summary: 'Confirm the change of the email address with the code received (POST /auth/email/change/verify)',
  description: 'The change started by me email change from this profile within 10 minutes, on a fresh sign-in; an account signed in by e-mail gets a second code at its former address: --former-code.',
  examples: ['breakrocks me email confirm 123456', 'breakrocks me email confirm 12345678 --former-code 87654321'],
  input: object({ code: str('The code received at the new address'), formerCode: str('The code sent to the former address, when the change asks for it') }, ['code']), output: bool('The address changed'), args: { positionals: ['code'] },
  run: async (ctx, i) => {
    const pending = readJson<PendingChange>(changeFile(ctx));
    if (!pending || pending.accountId !== signedInId(ctx) || ctx.now() - pending.startedAt > EMAIL_CHANGE_MS) throw usageError('EMAIL_CHANGE_NOT_STARTED', 'No change of the e-mail address started by this profile within 10 minutes: breakrocks me email change <new address>');
    const codeOld = i.formerCode?.trim();
    if (pending.confirmFormer && !codeOld) throw usageError('FORMER_CODE_REQUIRED', 'The former address got a code too: breakrocks me email confirm <code> --former-code <code of the former address>');
    await apiAuthPost(ctx, '/auth/email/change/verify', { newEmail: pending.email, codeNew: i.code.trim(), ...(codeOld ? { codeOld } : {}) }, 'The confirmation of the e-mail address');
    rmSync(changeFile(ctx), { force: true });
    return true;
  },
  text: (r) => (r ? 'email address changed' : 'nothing changed'),
};

export const meDelete = apiCommand({
  name: 'me delete', summary: 'Ask to delete the account: a confirmation link is sent by email (requestAccountDeletion; --handle: the handle typed again)',
  description: '--successors: who takes over the universes owned, [{ "accountId", "universe" }] (JSON). The deletion is done by me delete confirm with the token of the email.',
  kind: 'mutation', op: 'requestAccountDeletion', positionals: ['handle'],
  descriptions: { handle: 'The handle of the account, typed again (without @)', successors: 'Who takes over each universe owned: [{ "accountId", "universe" }] (JSON)', locale: 'The language of the email (BCP 47)' },
  confirm: (i) => `Ask to delete the account @${String(i.handle).replace(/^@/, '')}?`,
  prepare: (i) => ({ ...i, handle: String(i.handle).replace(/^@/, '') }),
  text: (r) => { const d = r as { expiresAt?: string } | null; return d ? `confirmation sent by email, valid until ${d.expiresAt}` : '(none)'; },
  examples: ['breakrocks me delete alice --yes'],
});
type Deletion = { requestedAt: string; effectiveAt: string; expiresAt?: string; successors?: unknown[] };
export const meDeleteConfirm: Command<{ token?: string }, Deletion> = {
  name: 'me delete confirm', summary: 'The deletion of the account asked by me delete, read back: when it takes effect (me.deletion)', api: 'me',
  description: 'There is no e-mailed token: me delete on a fresh sign-in is the deletion itself, in its recovery window until effectiveAt. A token given is ignored. ACCOUNT_DELETION_NOT_REQUESTED when none was asked.',
  examples: ['breakrocks me delete confirm'],
  input: object({ token: str('Ignored: there is no e-mailed token') }), output: outputSchema('AccountDeletion!', 1), args: { positionals: ['token'] },
  run: async (ctx) => {
    const deletion = (await callApi<{ me: { deletion: Deletion | null } }>(ctx, `{ me { deletion ${selection('AccountDeletion', 1)} } }`)).me.deletion;
    if (!deletion) throw platformRefusal('ACCOUNT_DELETION_NOT_REQUESTED', 'No deletion asked: breakrocks me delete <handle> (on a fresh sign-in) is the deletion itself');
    return deletion;
  },
  text: (d) => `deletion asked ${d.requestedAt}, takes effect ${d.effectiveAt}`,
};

type DataRequest = { id: string; kind: string; status: string; scope?: string | null; requestedAt?: string; dueAt?: string; cancellableUntil?: string | null; confirmBy?: string | null; parts?: unknown[] | null };
const dataRequestLine = (d: DataRequest) => `${d.id}  ${d.kind}${d.scope ? ` ${d.scope}` : ''}  ${d.status}  asked ${d.requestedAt ?? '-'}  due ${d.dueAt ?? '-'}${d.cancellableUntil ? `  cancellable until ${d.cancellableUntil}` : ''}${d.status === 'AWAITING_CONFIRMATION' || d.confirmBy ? `  confirm by ${d.confirmBy ?? '-'}` : ''}${d.status === 'NOT_CONFIRMED' ? '  not confirmed: closed without running' : ''}${d.parts?.length ? `  ${d.parts.length} part(s)` : ''}`;
const dataRequestText = (r: unknown) => (r ? dataRequestLine(r as DataRequest) : '(none)');
const dataRequestId = { dataRequestId: 'The data request (me data requests)' };

export const meDataRequests = apiCommand({
  name: 'me data requests', summary: 'The data requests of the account: copies, bulk erasures, rectifications (myDataRequests)', kind: 'query', op: 'myDataRequests', text: pageText(dataRequestLine),
  examples: ['breakrocks me data requests', 'breakrocks me data requests --json'],
});
export const meDataCopy = apiCommand({
  name: 'me data copy', summary: 'Ask for a copy of the data of the account, prepared apart and announced by email (requestDataCopy)', kind: 'mutation', op: 'requestDataCopy',
  descriptions: { locale: 'The language of its viewer and of the email (BCP 47)' }, text: dataRequestText, examples: ['breakrocks me data copy --locale fr'],
});
export const meDataDownload = apiCommand({
  name: 'me data download', summary: 'The download address of a part of a data copy (dataCopyDownload)', kind: 'query', op: 'dataCopyDownload', positionals: ['dataRequestId', 'part'],
  descriptions: { ...dataRequestId, part: 'The part (1 for the first)' },
  text: (r) => { const d = r as { url?: string; expiresAt?: string } | null; return d ? `${d.url}\nexpires ${d.expiresAt}` : '(none)'; },
  examples: ['breakrocks me data download <data request id> 1'],
});
/** What the erasure of the health measures takes and what it leaves, told before it is confirmed. */
const HEALTH_ERASURE = 'Your results measured by your steps are hidden at once, with their Feats, cancellable for 24 hours, then erased for good, along with your opinions on these experiences if no other result allows them. What stays: the experiences you created, their anonymous totals, your consent to the use of your health data as long as you do not withdraw it, the steps kept in the health app of your phone, and what a legal obligation keeps.';
export const meDataErase = apiCommand({
  name: 'me data erase', summary: 'Ask for the bulk erasure of a scope: hidden at once, cancellable 24 hours, then erased for good (requestBulkErasure)', kind: 'mutation', op: 'requestBulkErasure', positionals: ['scope'],
  descriptions: { scope: 'What to erase (BulkErasureScope)' }, confirm: (i) => `Erase ${String(i.scope)}? ${i.scope === 'HEALTH_MEASURES' ? HEALTH_ERASURE : 'Cancellable for 24 hours, then for good.'}`, text: dataRequestText,
  description: `HEALTH_MEASURES: ${HEALTH_ERASURE}`,
  examples: ['breakrocks me data erase LIKES_AND_REPOSTS --yes', 'breakrocks me data erase HEALTH_MEASURES --yes'],
});
export const meDataEraseCancel = apiCommand({
  name: 'me data erase-cancel', summary: 'Cancel a bulk erasure within its 24 hours (cancelBulkErasure)', kind: 'mutation', op: 'cancelBulkErasure', positionals: ['dataRequestId'], descriptions: dataRequestId, text: dataRequestText,
  examples: ['breakrocks me data erase-cancel <data request id>'],
});
export const meDataConfirm = apiCommand({
  name: 'me data confirm', summary: 'Confirm a data copy or a bulk erasure recorded from a contact message, within its 30 days (confirmDataRequest)', kind: 'mutation', op: 'confirmDataRequest', positionals: ['dataRequestId'],
  description: 'A data request AWAITING_CONFIRMATION (me data requests shows it with its "confirm by") runs as if asked here once confirmed; it needs a recent sign-in (RECENT_SIGN_IN_REQUIRED: sign in again, then retry). A bulk erasure stays cancellable for 24 hours.',
  descriptions: dataRequestId, confirm: () => 'Confirm this data request? A bulk erasure it holds is cancellable for 24 hours, then for good.', text: dataRequestText,
  examples: ['breakrocks me data confirm <data request id> --yes'],
});
export const meDataRectify = apiCommand({
  name: 'me data rectify', summary: 'Ask for the rectification of data of the account, in a text (requestRectification)', kind: 'mutation', op: 'requestRectification', positionals: ['text'],
  descriptions: { text: 'What is wrong and what it should be' }, text: dataRequestText, examples: ['breakrocks me data rectify "My birth year is 1990, not 1909"'],
});

type Onboarding = { status?: string | null; offered?: boolean; skipped?: boolean; startedAt?: string | null; endsAt?: string | null; completedAt?: string | null; steps?: { kind?: string; done?: boolean }[] };
const onboardingText = (r: unknown) => {
  const o = r as Onboarding | null;
  if (!o) return '(none)';
  return [`${o.status ?? (o.skipped ? 'SKIPPED' : o.offered ? 'OFFERED' : 'NOT OFFERED')}${o.endsAt ? `  ends ${o.endsAt}` : ''}${o.completedAt ? `  completed ${o.completedAt}` : ''}`, ...(o.steps ?? []).map((s) => `${s.done ? '[x]' : '[ ]'} ${s.kind ?? JSON.stringify(s)}`)].join('\n');
};
export const meOnboarding = apiCommand({ name: 'me onboarding', summary: 'The onboarding of the account: its status and its steps (onboarding)', kind: 'query', op: 'onboarding', text: onboardingText, examples: ['breakrocks me onboarding'] });
export const meOnboardingStart = apiCommand({ name: 'me onboarding start', summary: 'Start the onboarding (startOnboarding)', kind: 'mutation', op: 'startOnboarding', text: onboardingText, examples: ['breakrocks me onboarding start'] });
export const meOnboardingSkip = apiCommand({ name: 'me onboarding skip', summary: 'Skip the onboarding (skipOnboarding)', kind: 'mutation', op: 'skipOnboarding', text: onboardingText, examples: ['breakrocks me onboarding skip'] });
export const meOnboardingRecord = apiCommand({
  name: 'me onboarding record', summary: 'Record an activity of the onboarding: an address visited, the help opened (recordOnboardingActivity)', kind: 'mutation', op: 'recordOnboardingActivity', positionals: ['kind', 'address'],
  descriptions: { kind: 'The activity (OnboardingActivity)', address: 'The address visited (ADDRESS_VISITED)' }, text: onboardingText,
  examples: ['breakrocks me onboarding record ADDRESS_VISITED %paris'],
});

type InvitationLink = { url?: string; code?: string; credited24h?: number; creditedTotal?: number };
const linkText = (r: unknown) => { const l = r as InvitationLink | null; return l ? `${l.url}  credited ${l.credited24h ?? 0} in 24 h, ${l.creditedTotal ?? 0} in all` : '(none)'; };
export const meInvitationLink = apiCommand({ name: 'me invitation-link', summary: 'The personal invitation link of the account and who joined through it (personalInvitationLink)', kind: 'query', op: 'personalInvitationLink', text: linkText, examples: ['breakrocks me invitation-link'] });
export const meInvitationLinkRenew = apiCommand({
  name: 'me invitation-link renew', summary: 'Renew the personal invitation link: the old one stops working (renewPersonalInvitationLink)', kind: 'mutation', op: 'renewPersonalInvitationLink',
  confirm: () => 'Renew the invitation link? The old one stops working.', text: linkText, examples: ['breakrocks me invitation-link renew --yes'],
});
export const meInvitationLinkRead = apiCommand({
  name: 'me invitation-link read', summary: 'What an invitation link of someone shows: whether it works, and who invites (publicInvitationLink)', kind: 'query', op: 'publicInvitationLink', positionals: ['code'], descriptions: { code: 'The code of the link (the end of its address)' },
  text: (r) => { const l = r as { works?: boolean; inviter?: { handle?: string } | null } | null; return l ? `${l.works ? 'works' : 'does not work'}${l.inviter?.handle ? `  invited by @${l.inviter.handle}` : ''}` : '(none)'; },
  examples: ['breakrocks me invitation-link read <code>'],
});

export const meInteractions = apiCommand({
  name: 'me interactions', summary: 'What the account did, counted: posts, replies, likes, reposts, follows, residences, votes, reports… (myInteractions)', kind: 'query', op: 'myInteractions',
  text: (r) => (r ? Object.entries(r as Record<string, unknown>).filter(([, v]) => v != null).map(([k, v]) => `${k}: ${String(v)}`).join('\n') : '(none)'),
  examples: ['breakrocks me interactions'],
});
type PostLine = { id: string; createdAt?: string; author?: { handle?: string } | null; text?: string | null; universe?: string | null; meme?: { id: string; removed?: boolean } | null };
/** A reply with a meme tells it after its text: meme: <id>, or meme removed. */
const postLine = (p: PostLine) => `${p.id}  ${p.createdAt ?? ''}  ${p.author?.handle ? `@${p.author.handle}` : '(deleted)'}${p.universe ? `  ${p.universe}` : ''}  ${(p.text ?? '').replace(/\s+/g, ' ').slice(0, 80)}${p.meme ? (p.meme.removed ? '  meme removed' : `  meme: ${p.meme.id}`) : ''}`;
export const mePosts = apiCommand({
  name: 'me posts', summary: 'The posts the account liked or reposted (myPosts LIKED or REPOSTED)', kind: 'query', op: 'myPosts', positionals: ['kind'], descriptions: { kind: 'LIKED or REPOSTED' },
  text: pageText(postLine), examples: ['breakrocks me posts LIKED', 'breakrocks me posts REPOSTED --all --json'],
});
export const meReports = apiCommand({
  name: 'me reports', summary: 'The reports the account sent, and what became of them (myReports)', kind: 'query', op: 'myReports',
  text: pageText((x: { id: string; status?: string; reason?: string; createdAt?: string; appealableUntil?: string | null; appeal?: { status?: string } | null }) => `${x.id}  ${x.status ?? ''}  ${x.reason ?? ''}  ${x.createdAt ?? ''}${x.appeal ? `  appeal ${x.appeal.status ?? ''}` : x.appealableUntil ? `  contestable until ${x.appealableUntil}` : ''}`),
  examples: ['breakrocks me reports', 'breakrocks me reports --json'],
});
/** The reporter contests a decision of no action of the platform team on its report, once, within 6 months. */
export const meReportsAppeal = apiCommand({
  name: 'me reports appeal', summary: 'Contest a decision of no action of the platform team on one of your reports, once, within 6 months (appealReportDecision)', kind: 'mutation', op: 'appealReportDecision',
  positionals: ['reportId'], descriptions: { reportId: 'The report (its id, from me reports)', text: 'Why the decision is wrong (optional, 2,000 characters at most)' },
  description: 'Only a decision of the platform team that kept the content (status NO_ACTION, appealableUntil set) can be contested; at most 20 in 30 days. The break.rocks team answers within 14 days.',
  text: (r) => { const x = r as { id: string; appeal?: { status?: string; openedAt?: string } | null } | null; return x?.appeal ? `${x.id}: contested on ${x.appeal.openedAt ?? ''} (${x.appeal.status ?? ''})` : '(none)'; },
  examples: ['breakrocks me reports appeal p.a.eu_0193… --text "The cards sold are stolen"'],
});
const inviteException = (excepted: boolean) => apiCommand({
  name: `me invite-exceptions ${excepted ? 'add' : 'remove'}`, summary: excepted ? 'Add an account to the exceptions of who may invite the account to a universe (setInviteException; invite policy "except", 1,000 at most)' : 'Remove an account from the exceptions of who may invite the account (setInviteException)',
  kind: 'mutation', op: 'setInviteException', fixed: { excepted }, select: '{ id handle displayName kind }', positionals: ['accountId'], rename: { accountId: 'account' }, descriptions: { account: 'The account: @handle or its id' },
  text: (r) => { const a = r as { handle?: string } | null; return a ? `@${a.handle} ${excepted ? 'added to' : 'removed from'} the exceptions` : '(none)'; },
  examples: [`breakrocks me invite-exceptions ${excepted ? 'add' : 'remove'} @alice`],
});
export const meInviteExceptionsAdd = inviteException(true);
export const meInviteExceptionsRemove = inviteException(false);

export const meCommands = [
  meReportsAppeal,
  meProfileShow, meProfileSet, meHandleCheck, meHandleChange, meEmailChange, meEmailConfirm, meDelete, meDeleteConfirm,
  meDataRequests, meDataCopy, meDataDownload, meDataErase, meDataEraseCancel, meDataConfirm, meDataRectify,
  meOnboarding, meOnboardingStart, meOnboardingSkip, meOnboardingRecord, meInvitationLink, meInvitationLinkRenew, meInvitationLinkRead,
  meInteractions, mePosts, meReports, meInviteExceptionsAdd, meInviteExceptionsRemove,
];
