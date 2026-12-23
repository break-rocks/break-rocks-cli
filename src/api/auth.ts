// Signing in on the server (server src/core/auth; contracts/auth.md), as the client `cli`, without a browser on this
// device:
// - the device code (RFC 8628, H-9): the CLI asks a code, writes the address and the code (never a prefilled link), the
//   person types the code on a device already signed in, the CLI polls every 5 s (slower when told); the session is fixed
//   7 days and reaches content only;
// - the e-mail code, in the terminal: `/auth/email/start` (the code sent, the answer the same whether the address has an
//   account or not), `/auth/email/verify` (the 8 digits → a proof ticket naming the home cell), `/auth/complete` at that cell
//   (→ an authorization code for `cli`, PKCE S256), `/oauth/token`. No device key in Node: the session is untrusted,
//   24 h idle and 7 days at most. Without a terminal, `login --email` starts and keeps the flow (0600, 15 minutes; the code itself lasts 5), and
//   `login --email --code` finishes it.
// - the browser (src/api/browser.ts): the web page `/cli/login`, a loopback redirect `/cb`, PKCE S256.
import { createHash, randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import type { Context } from '../context.js';
import type { Environment } from '../config.js';
import { readJson, writePrivate } from '../config.js';
import { CliError, EXIT, cliRefusal, networkError, platformRefusal } from '../errors.js';
import { callCell, physicalCell, virtualCell, type CellRoute, type PhysicalCell } from './cells.js';
import { authRefusal, expectAuthOk, graphqlData, DEFAULT_CELL, apiPost } from './http.js';
import { CLIENT_ID, readApiSession, routeOf, saveApiSession, sessionFromTokens, type ApiSession } from './session.js';
import { currentSessionFile } from '../former-names.js';
import { legalRefusal, type SignupLegal } from './signup-legal.js';
import { admitRegistration, failureOf, offered, verifyAgain } from './waitlist.js';

export const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
export const PENDING_EMAIL_MS = 15 * 60_000;

const b64url = (b: Buffer) => b.toString('base64url');
export const newVerifier = () => b64url(randomBytes(32));
export const s256 = (verifier: string) => b64url(createHash('sha256').update(verifier, 'ascii').digest());

/** The claims of a JWT, unverified (the CLI only reads its own token's account and cell; the API verifies it). */
export function claimsOf(token: string): Record<string, unknown> {
  // best-effort: a token without readable claims; the API judges the token.
  try { return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<string, unknown>; } catch { return {}; }
}

/** A POST of a sign-in, to [first] or to the cell that answers in its place. */
export const signInPost = (ctx: Context, env: Environment, first: PhysicalCell, path: string, payload: Record<string, unknown>, form = false) => callCell(ctx, { env, first }, (base) => apiPost(ctx, base, path, payload, { form }));

export type SignedIn = { session: ApiSession; created?: boolean };

/** The account behind fresh tokens (me), the session saved. */
export async function finish(ctx: Context, env: Environment, cell: PhysicalCell, tokens: Record<string, unknown>, method: 'email' | 'device' | 'browser'): Promise<ApiSession> {
  const claims = claimsOf(String(tokens.access_token ?? ''));
  // `cel` is the virtual cell of the account; [cell], the host that gave its tokens.
  const route: CellRoute = { env, virtual: virtualCell(claims.cel), first: cell };
  const read = await callCell(ctx, route, (base) => apiPost(ctx, base, '/graphql', { query: '{ me { id card { handle } } }', variables: {} }, { token: String(tokens.access_token) }));
  const me = graphqlData<{ me: { id: string; card: { handle: string } } }>(read).me;
  const before = readApiSession(ctx);
  // A session of this profile signed in before: ended first (its refresh token revoked), never two on one profile.
  if (before?.refresh) await revoke(ctx, before).catch((e: unknown) => ctx.notice(`NOT ENDED: the former session of the profile "${ctx.profileName}" (${(e as { code?: string }).code ?? 'error'}): it ends by itself, or with breakrocks logout --everywhere`));
  const session = sessionFromTokens(ctx, tokens, { backend: 'api', env, cell: read.cell, accountId: me.id, handle: me.card.handle, method, signedInAt: new Date(ctx.now()).toISOString() });
  return saveApiSession(ctx, session);
}

/** Ends [session] on the platform (`/oauth/revoke`: 200 even for a token it does not know). */
export async function revoke(ctx: Context, session: ApiSession): Promise<void> {
  if (!session.refresh) return;
  const answer = await callCell(ctx, routeOf(session), (base) => apiPost(ctx, base, '/oauth/revoke', { token: session.refresh, client_id: CLIENT_ID }, { form: true }));
  expectAuthOk(answer, 'Sign-out');
}

// ---- Device code ----

export type DeviceStart = { device_code: string; user_code: string; verification_uri: string; expires_in: number; interval: number };

/** RFC 8628: the code asked, the address and the code written (stderr), the poll until approved, denied or expired. */
export async function deviceSignIn(ctx: Context, env: Environment, options: { cell?: string; label?: string; onCode?: (start: Omit<DeviceStart, 'device_code'>) => void } = {}): Promise<ApiSession> {
  const first = physicalCell(options.cell) ?? DEFAULT_CELL;
  const label = (options.label ?? `breakrocks on ${safeHostname()}`).slice(0, 64);
  const opened = await signInPost(ctx, env, first, '/oauth/device_authorization', { client_id: CLIENT_ID, device_name: label }, true);
  const start = expectAuthOk(opened, 'The device code') as unknown as DeviceStart;
  const { cell } = opened;
  const { device_code: deviceCode, ...shown } = start;
  options.onCode?.(shown);
  let interval = Math.max(1, Number(start.interval) || 5);
  const deadline = ctx.now() + (Number(start.expires_in) || 600) * 1000;
  for (;;) {
    await ctx.io.sleep(interval * 1000);
    if (ctx.now() > deadline) throw cliRefusal('DEVICE_CODE_EXPIRED', 'The code expired before it was approved: run login again');
    const answer = await signInPost(ctx, env, cell, '/oauth/token', { grant_type: DEVICE_GRANT, device_code: deviceCode, client_id: CLIENT_ID }, true);
    if (answer.status === 200) return finish(ctx, env, answer.cell, answer.json, 'device');
    const error = String((answer.json as { error?: unknown }).error ?? '');
    if (error === 'authorization_pending') continue;
    if (error === 'slow_down' || answer.status === 429) { interval += 5; continue; }
    if (error === 'expired_token') throw cliRefusal('DEVICE_CODE_EXPIRED', 'The code expired before it was approved: run login again');
    if (error === 'access_denied') throw platformRefusal('DEVICE_CODE_DENIED', 'The sign-in was refused on the other device: nothing was connected, run login again if it was a mistake');
    throw authRefusal(answer, 'The device code');
  }
}

const safeHostname = () => { try { return hostname().replace(/[^\w.-]/g, '').slice(0, 40) || 'this device'; } catch { return 'this device'; } };

// ---- E-mail code ----

// `signUp`: the flow was started to create the account (its completion carries the date of birth and the country, given
// again on that run: they are never written here).
type PendingEmail = { email: string; cell: PhysicalCell; env: Environment; flowId: string; verifier: string; startedAt: number; signUp?: boolean };
const pendingFile = (ctx: Context) => currentSessionFile(ctx, join(ctx.store.dir, 'sessions', `${ctx.profileName}.sign-in-pending.json`));

/** `/auth/email/start`, followed to the address's OTP cell when the first cell names another one. */
export async function emailStart(ctx: Context, env: Environment, email: string, options: { cell?: string; signUp?: boolean } = {}): Promise<PendingEmail> {
  const verifier = newVerifier();
  let cell = physicalCell(options.cell) ?? DEFAULT_CELL;
  const body = { email, intent: options.signUp ? 'sign-up' : 'sign-in', challenge: s256(verifier) };
  const start = async () => { const answer = await signInPost(ctx, env, cell, '/auth/email/start', body); cell = answer.cell; return expectAuthOk(answer, 'Sending the code') as { otpCell?: string; flowId?: string }; };
  let out = await start();
  const otpCell = physicalCell(out.otpCell);
  if (!out.flowId && otpCell && otpCell !== cell) { cell = otpCell; out = await start(); }
  if (!out.flowId) throw networkError('EMAIL_START_FAILED', 'the server did not start the e-mail code', {}, 'platform');
  const pending: PendingEmail = { email, cell, env, flowId: out.flowId, verifier, startedAt: ctx.now(), ...(options.signUp ? { signUp: true } : {}) };
  writePrivate(pendingFile(ctx), JSON.stringify(pending));
  return pending;
}

/** The e-mail flow started by this profile (≤ 15 minutes ago, for [email]), if any. */
export function pendingEmail(ctx: Context, email: string, env: Environment): PendingEmail | undefined {
  const p = readJson<PendingEmail>(pendingFile(ctx));
  if (!p || p.email.toLowerCase() !== email.toLowerCase() || p.env !== env || ctx.now() - p.startedAt > PENDING_EMAIL_MS) return undefined;
  return p;
}
export const forgetPendingEmail = (ctx: Context) => rmSync(pendingFile(ctx), { force: true });

type Completed = { code?: string; status?: string; admissionTicket?: string; flowId?: string };

/**
 * A held sign-up ([held], the answer GRANT_REQUIRED) completed with the grant of the waiting list (within 15 minutes): the
 * same flow, verifier and host; no proof ticket, no date of birth nor country (kept with the flow by the server). The same
 * request may be sent again after a failure: a person in a terminal is offered to.
 */
async function completeHeld(ctx: Context, pending: PendingEmail, home: PhysicalCell, held: Completed, codeChallenge: string): Promise<Completed> {
  if (!held.admissionTicket) throw networkError('SIGN_UP_FAILED', 'The server held the sign-up without a way to go on: no account was created, sign up again later', {}, 'platform');
  const grant = await admitRegistration(ctx, pending.env, held.admissionTicket);
  for (;;) {
    let failure: { reason: string; cause?: string };
    try {
      const answer = await signInPost(ctx, pending.env, home, '/auth/complete', { flowId: held.flowId ?? pending.flowId, grant, verifier: pending.verifier, clientId: CLIENT_ID, codeChallenge, locale: 'en' });
      if (answer.status >= 200 && answer.status < 300) return answer.json as Completed;
      const refusal = authRefusal(answer, 'The sign-up');
      if (refusal.code === 'GRANT_INVALID' || refusal.code === 'TICKET_INVALID') throw verifyAgain(refusal.code);
      if (refusal.code === 'SIGN_IN_METHOD_NOT_LINKED') throw platformRefusal(refusal.code, 'This email address got an account meanwhile: sign in with it (breakrocks login --email <address>, without --sign-up)', { status: answer.status });
      if (answer.status < 500) throw refusal;
      failure = { reason: refusal.code };
    } catch (error) {
      if (error instanceof CliError && error.exit !== EXIT.NETWORK) throw error;
      failure = failureOf(error);
    }
    const unconfirmed = `Nothing confirms that your account was created (${failure.reason}${failure.cause ? `: ${failure.cause}` : ''})`;
    if (await offered(ctx, `${unconfirmed}. Try again now?`)) continue;
    throw networkError('SIGN_UP_UNCONFIRMED', `${unconfirmed}: sign in with breakrocks login --email <address>; if no code comes, sign up again (--sign-up)`, { reason: failure.reason });
  }
}

/**
 * The code checked, the flow completed for `cli` at the home cell, the tokens, the session saved. A sign-up's completion
 * carries [legal] (its date of birth and country, checked by the server); a sign-in's never does.
 */
export async function emailFinish(ctx: Context, pending: PendingEmail, typed: string, legal?: SignupLegal): Promise<ApiSession> {
  if (pending.signUp && !legal) throw new CliError('LEGAL_BIRTH_DATE_REQUIRED', 'A sign-up needs your date of birth and your country', EXIT.USAGE);
  // The e-mail shows the code in two groups ("4321 8765"); the server takes its 8 digits.
  const code = typed.replace(/[\s-]/g, '');
  if (!/^[0-9]{8}$/.test(code)) throw new CliError('CODE_INVALID', 'The code has 8 digits', EXIT.USAGE);
  const verified = expectAuthOk(await signInPost(ctx, pending.env, pending.cell, '/auth/email/verify', { email: pending.email, flowId: pending.flowId, code, verifier: pending.verifier }), 'The code') as { ticket?: string; cell?: string; otpCell?: string };
  if (!verified.ticket) throw networkError('EMAIL_VERIFY_FAILED', 'The code was not checked: run login --email again for a new code', {}, 'platform');
  const home = physicalCell(verified.cell) ?? pending.cell;
  const codeVerifier = newVerifier();
  const answer = await signInPost(ctx, pending.env, home, '/auth/complete', { ticket: verified.ticket, verifier: pending.verifier, clientId: CLIENT_ID, codeChallenge: s256(codeVerifier), locale: 'en', ...(pending.signUp && legal ? { legal: { birthDate: legal.birthDate, country: legal.country } } : {}) });
  if (answer.status < 200 || answer.status >= 300) throw legalRefusal(answer) ?? authRefusal(answer, pending.signUp ? 'The sign-up' : 'The sign-in');
  let completed = answer.json as Completed;
  forgetPendingEmail(ctx);
  // A sign-up held (never a sign-in): the waiting list gives the grant that completes it, or tells the place on the list.
  if (pending.signUp && completed.status === 'GRANT_REQUIRED') completed = await completeHeld(ctx, pending, answer.cell, completed, s256(codeVerifier));
  if (!completed.code) throw networkError('SIGN_IN_FAILED', 'the server gave no authorization code', {}, 'platform');
  const tokens = await signInPost(ctx, pending.env, answer.cell, '/oauth/token', { grant_type: 'authorization_code', client_id: CLIENT_ID, code: completed.code, code_verifier: codeVerifier }, true);
  if (tokens.status !== 200) throw authRefusal(tokens, 'The token');
  return finish(ctx, pending.env, tokens.cell, tokens.json, 'email');
}

export const codeMissing = () => new CliError('CODE_REQUIRED', 'The code was sent by e-mail: run the same command with --code <code> within 5 minutes', EXIT.USAGE);
