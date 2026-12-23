// The session of a person on the server: no device key in Node, so the session is
// untrusted (24 hours idle, 7 days at most: sign in again then) or, signed in by a device code, fixed 7 days and content
// only. Its two tokens are secrets: kept in the system keychain when there is one (account `session:<profile>`), else in a
// file of the configuration folder for the user alone (0600); what is not secret (the account, the cell, the dates) in
// `sessions/<profile>.session.json` either way. Never printed.
// The refresh token rotates at each renewal and a token presented twice ends the session (server: refresh reuse): so the
// renewal is single-flight, within the process (one promise per profile) and across processes (a lock file created
// exclusively; whoever waited reads the renewed tokens instead of renewing again).
import { closeSync, existsSync, mkdirSync, openSync, rmSync, statSync, utimesSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import type { Context } from '../context.js';
import { configDir, readJson, writePrivate, type Environment } from '../config.js';
import { systemKeychain } from '../keychain.js';
import { CELL_REFUSAL_SENTENCE, CliError, EXIT, networkError, platformRefusal, usageError } from '../errors.js';
import { newId, redateIds, serverClockEpoch } from '../ids.js';
import { currentSessionMeta } from '../former-names.js';
import { MOVING_MS, callCell, knownHost, physicalCell, targetsOf, virtualCellOf, type CellRoute, type PhysicalCell } from './cells.js';
import { expectAuthOk, graphqlData, isTokenRefused, apiPost } from './http.js';

export const CLIENT_ID = 'cli';
/** An access token is renewed when it ends within this. */
export const RENEW_BEFORE_MS = 60_000;
/** A lock older than this was left by a process that died. */
export const LOCK_STALE_MS = 30_000;
/** Longer than a renewal sent again while its account changes host (src/api/cells.ts). */
const LOCK_WAIT_MS = MOVING_MS + 15_000;
const LOCK_STEP_MS = 100;

export type SessionKind = 'untrusted' | 'device' | 'cli' | 'trusted' | string;

/** What is kept of a session, the secrets apart. */
export type ApiMeta = {
  backend: 'api';
  env: string;
  /** The physical cell that served it last: a hint, the host being the one of the account's virtual cell now ([routeOf]). */
  cell: string;
  accountId: string;
  handle?: string;
  /** The session kind the token endpoint gave (untrusted: e-mail code; device: device code). */
  kind: SessionKind;
  /** How it was signed in: email, device, browser, or agent (RFC 7523: renewed by a new assertion, no refresh token). */
  method: 'email' | 'device' | 'browser' | 'agent';
  /** An agent's session: the id that signed it in (the delegated agent, or the operator itself), compared with the credentials of each run. */
  agentId?: string;
  signedInAt: string;
  /** When the access token ends. */
  accessExpiresAt: string;
  /** Where the secrets are. */
  storage: 'keychain' | 'file';
  /** The secrets, only when storage is "file". */
  secrets?: ApiSecrets;
};
export type ApiSecrets = { access: string; refresh?: string };
export type ApiSession = Omit<ApiMeta, 'secrets'> & ApiSecrets;

/** The session file of [profile], one saved under the former names moved to it first (src/former-names.ts). */
const metaFile = (ctx: Context, profile = ctx.profileName) => currentSessionMeta(ctx, join(ctx.store.dir, 'sessions', `${profile}.session.json`), keychainAccount(ctx, profile), () => keychainOf(ctx));
const lockFile = (ctx: Context) => join(ctx.store.dir, 'sessions', `${ctx.profileName}.session.lock`);
/**
 * The keychain entry of the profile's tokens: `session:<profile>` for the default configuration folder, followed by a hash
 * of the folder for any other (BREAKROCKS_CONFIG_DIR, BREAKROCKS_CLI_DIR: personas side by side never share an entry).
 */
const keychainAccount = (ctx: Context, profile = ctx.profileName) => {
  const dir = resolve(ctx.store.dir);
  return dir === resolve(configDir({ HOME: ctx.env.HOME, APPDATA: ctx.env.APPDATA, XDG_CONFIG_HOME: ctx.env.XDG_CONFIG_HOME })) ? `session:${profile}` : `session:${profile}@${createHash('sha256').update(dir).digest('hex').slice(0, 12)}`;
};
const keychainOf = (ctx: Context) => ctx.io.keychain ?? systemKeychain(ctx.env);

/** The session of the profile on the server, or none. */
export function readApiSession(ctx: Context): ApiSession | undefined {
  const meta = readJson<ApiMeta>(metaFile(ctx));
  if (!meta || meta.backend !== 'api' || !meta.accountId) return undefined;
  let secrets: ApiSecrets | undefined = meta.secrets;
  if (meta.storage === 'keychain') {
    const raw = keychainOf(ctx).get(keychainAccount(ctx));
    try { secrets = raw ? JSON.parse(raw) as ApiSecrets : undefined; } catch { secrets = undefined; }
  }
  if (!secrets?.access) return undefined;
  const { secrets: _s, ...rest } = meta;
  return { ...rest, ...secrets };
}

/** Saves [session]: its secrets in the keychain when one takes them, else in its private file. */
export function saveApiSession(ctx: Context, session: ApiSession): ApiSession {
  const { access, refresh, ...meta } = session;
  const secrets: ApiSecrets = { access, ...(refresh ? { refresh } : {}) };
  const keychain = keychainOf(ctx);
  const inKeychain = keychain.available() && keychain.set(keychainAccount(ctx), JSON.stringify(secrets));
  const saved: ApiMeta = { ...meta, storage: inKeychain ? 'keychain' : 'file', ...(inKeychain ? {} : { secrets }) };
  writePrivate(metaFile(ctx), `${JSON.stringify(saved, null, 2)}\n`);
  return { ...meta, storage: saved.storage, ...secrets };
}

/** Forgets the session of [profile] (the one in use by default) on this device: its file and its keychain entry. */
export function forgetApiSession(ctx: Context, profile = ctx.profileName): void {
  const meta = readJson<ApiMeta>(metaFile(ctx, profile));
  if (meta?.storage === 'keychain') keychainOf(ctx).delete(keychainAccount(ctx, profile));
  rmSync(metaFile(ctx, profile), { force: true });
}

/** A session from a token endpoint answer ([previous]: a renewal, its account and dates kept). */
export function sessionFromTokens(ctx: Context, tokens: Record<string, unknown>, base: Omit<ApiSession, 'access' | 'refresh' | 'accessExpiresAt' | 'kind' | 'storage'> & { kind?: SessionKind }, previous?: ApiSession): ApiSession {
  const access = String(tokens.access_token ?? '');
  if (!access) throw networkError('TOKEN_MISSING', 'The token endpoint gave no access token', {}, 'platform');
  const expiresIn = Number(tokens.expires_in ?? 900);
  const refresh = typeof tokens.refresh_token === 'string' ? tokens.refresh_token : previous?.refresh;
  return {
    ...base, kind: String(tokens.session_kind ?? base.kind ?? previous?.kind ?? 'untrusted'), storage: previous?.storage ?? 'file',
    access, ...(refresh ? { refresh } : {}), accessExpiresAt: new Date(ctx.now() + expiresIn * 1000).toISOString(),
  };
}

const sessionEnded = (ctx: Context, why: string) => {
  forgetApiSession(ctx);
  return new CliError('SESSION_EXPIRED', `The session on the server ended (${why}): sign in again (breakrocks login)`, EXIT.NETWORK, {}, 'platform');
};

/** Where the requests of [session] go: to the host of its account's virtual cell. */
export const routeOf = (session: { env: string; cell: string; accountId: string }): CellRoute => ({ env: session.env as Environment, virtual: virtualCellOf(session.accountId), first: physicalCell(session.cell) });
/** The physical cell that serves [session], as far as this device knows. */
export const servedBy = (ctx: Context, session: ApiSession): PhysicalCell => { const r = routeOf(session); return knownHost(ctx, r.env, r.virtual, r.first); };

/** The renewals in flight in this process, by profile (single-flight). */
const RENEWING = new Map<string, Promise<ApiSession>>();

/** Takes the cross-process lock of the profile's renewal; answers its release and what keeps it from looking stale. Waits for another holder (≤ LOCK_WAIT_MS). */
async function lock(ctx: Context): Promise<{ release: () => void; touch: () => void }> {
  const file = lockFile(ctx);
  mkdirSync(join(ctx.store.dir, 'sessions'), { recursive: true, mode: 0o700 });
  for (let waited = 0; ; waited += LOCK_STEP_MS) {
    try {
      closeSync(openSync(file, 'wx', 0o600));
      return { release: () => rmSync(file, { force: true }), touch: () => { const t = new Date(); utimesSync(file, t, t); } };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      let age = 0;
      try { age = Date.now() - statSync(file).mtimeMs; } catch { continue; }
      if (age > LOCK_STALE_MS) { rmSync(file, { force: true }); continue; }
      if (waited >= LOCK_WAIT_MS) throw networkError('SESSION_BUSY', 'Another breakrocks process is renewing the session: try again in a moment');
      await ctx.io.sleep(LOCK_STEP_MS);
    }
  }
}

/** Renews [current] once for every caller of this process and every process of this profile. */
export function renewApiSession(ctx: Context, current: ApiSession): Promise<ApiSession> {
  const key = `${ctx.store.dir}|${ctx.profileName}`;
  const running = RENEWING.get(key);
  if (running) return running;
  const p = (async () => {
    const { release, touch } = await lock(ctx);
    try {
      // Another process may have renewed it while this one waited: its tokens are the ones to use.
      const now = readApiSession(ctx);
      if (!now) throw sessionEnded(ctx, 'signed out meanwhile');
      if (now.access !== current.access && Date.parse(now.accessExpiresAt) - ctx.now() > RENEW_BEFORE_MS) return now;
      if (!now.refresh) throw sessionEnded(ctx, 'a device-code session is not renewed: 7 days, or its access token, at most');
      const answer = await callCell(ctx, { ...routeOf(now), onRetry: touch }, (base) => apiPost(ctx, base, '/oauth/token', { grant_type: 'refresh_token', client_id: CLIENT_ID, refresh_token: now.refresh }, { form: true }));
      if (answer.status === 400 || answer.status === 401) throw sessionEnded(ctx, String((answer.json as { error_description?: string; error?: string }).error_description ?? (answer.json as { error?: string }).error ?? 'refused'));
      if (answer.status !== 200) throw networkError('SESSION_RENEWAL_FAILED', `The token endpoint answered ${answer.status}: try again`, { status: answer.status }, 'platform');
      const { access: _a, refresh: _r, accessExpiresAt: _e, storage: _st, ...keep } = now;
      return saveApiSession(ctx, sessionFromTokens(ctx, answer.json, { ...keep, cell: answer.cell }, now));
    } finally { release(); }
  })();
  RENEWING.set(key, p);
  return p.finally(() => RENEWING.delete(key));
}

/**
 * The session of the profile, its access token renewed when it ends within a minute; SIGN_IN_REQUIRED without one.
 * Refused: a session of another environment than the one asked (ENV_MISMATCH: a dev command never reaches prod), and the
 * agent credentials of this run (the BREAKROCKS_* variables, a key of the profile) beside a human's session or profile
 * (PROFILE_HOLDS_HUMAN: an agent is never signed into a human's session file). An agent's session signed by another agent
 * than the one of this run is replaced by a new sign-in.
 */
export async function ensureApiSession(ctx: Context, options: { renew?: boolean } = {}): Promise<ApiSession> {
  const profile = ctx.profile();
  const current = readApiSession(ctx);
  if (current && current.env !== profile.env) {
    throw usageError('ENV_MISMATCH', `The session of the profile "${ctx.profileName}" on the server is of ${current.env}, not ${profile.env}: use another profile for ${profile.env} (breakrocks config add <name> --env ${profile.env}), or sign out first`, { profile: ctx.profileName, env: current.env, requested: profile.env });
  }
  const { agentCredentials, agentSignIn, mayActAsAgent, refuseAgentIntoHuman } = await import('./agent.js');
  if (mayActAsAgent(ctx, profile)) {
    refuseAgentIntoHuman(ctx, profile, current);
    // A delegated agent (or an agent operator) with its own credentials: an assertion signed with its key
    // (src/api/agent.ts), again whenever its token ends; never a refresh token.
    const creds = agentCredentials(ctx);
    if (creds) {
      const same = current?.method === 'agent' && current.agentId === creds.agentId && current.accountId !== '';
      if (!same || !current || options.renew || Date.parse(current.accessExpiresAt) - ctx.now() <= RENEW_BEFORE_MS) return agentSignIn(ctx, creds);
      return current;
    }
  }
  if (!current) throw networkError('SIGN_IN_REQUIRED', `The profile "${ctx.profileName}" is not signed in on the server: breakrocks login`, { profile: ctx.profileName });
  if (!options.renew && Date.parse(current.accessExpiresAt) - ctx.now() > RENEW_BEFORE_MS) return current;
  // An agent's session without its key here: used until its token ends, never renewed (no refresh token).
  if (current.method === 'agent') throw networkError('SIGN_IN_REQUIRED', `The agent session of the profile "${ctx.profileName}" ended and its key is not here: --agent <name>, or the BREAKROCKS_* variables`, { profile: ctx.profileName });
  return renewApiSession(ctx, current);
}

/** Who acts in [session]: a human, a delegated agent (its token's `act.sub`), or an agent operator (an agent session without `act`). */
export function apiActorOf(session: ApiSession): { actor: 'human' | 'delegated-agent' | 'operator'; agentId?: string } {
  if (session.method !== 'agent') return { actor: 'human' };
  let act: string | undefined;
  try { act = (JSON.parse(Buffer.from(session.access.split('.')[1] ?? '', 'base64url').toString('utf8')) as { act?: { sub?: string } }).act?.sub; } catch { act = undefined; }
  return act ? { actor: 'delegated-agent', agentId: act } : { actor: 'operator' };
}

/**
 * A GraphQL request with the profile's session; a token refused renews the session once and tries again. [partial]: an
 * answer with its data and refusals beside it (`extensions.partial`: createGroupChat's GROUP_INVITATIONS_REFUSED) gives
 * the data, the refusals under `_errors` (the former API's shape: errorType, errorInfo, path).
 */
export async function callApi<T>(ctx: Context, query: string, variables: Record<string, unknown> = {}, options: { partial?: boolean; redate?: string } = {}): Promise<T> {
  const epoch = serverClockEpoch();
  const send = (values: Record<string, unknown>) => untilDone(ctx, values, () => callApiOnce<T>(ctx, query, values, options));
  try { return await send(variables); } catch (error) {
    if (!(error instanceof CliError)) throw error;
    // Refused CLOCK_SKEW with an offset of the server's clock learnt meanwhile (its answer's Date): sent once more, the ids
    // made now dated again on the server's clock (the ids given are kept). Never a second time.
    if (error.code === 'CLOCK_SKEW' && serverClockEpoch() !== epoch) {
      const redated = redateIds(variables, ctx);
      if (JSON.stringify(redated) !== JSON.stringify(variables)) return send(redated);
    }
    if (!options.redate || error.code !== 'MESSAGE_ID_INVALID') throw error;
    ctx.progress('The identifier of the message is too old for the platform: sending it again with a new one');
    return send({ ...variables, [options.redate]: newId(ctx) });
  }
}

/** The waits before a request still being applied is sent again (contracts/api/README.md § Request ids): 2 minutes in all. */
export const IN_PROGRESS_WAITS_S = [2, 4, 8, 16, 30, 30, 30];

/**
 * Sends a request again, the same ids in it, while the platform answers that another one is applying it (CONFLICT with
 * `requestInProgress`): nothing is lost nor done twice. Beyond 2 minutes the act is not confirmed yet (exit 3, as no answer:
 * a key kept is sent again by the next run), its id told, so that the next try is never another act.
 */
async function untilDone<T>(ctx: Context, variables: Record<string, unknown>, send: () => Promise<T>): Promise<T> {
  const waits = [...IN_PROGRESS_WAITS_S];
  for (;;) {
    try { return await send(); } catch (error) {
      if (!(error instanceof CliError) || error.code !== 'CONFLICT' || (error.details.errorInfo as { requestInProgress?: unknown } | undefined)?.requestInProgress !== true) throw error;
      const wait = waits.shift();
      if (wait === undefined) {
        const requestId = typeof variables.requestId === 'string' ? variables.requestId : undefined;
        throw networkError('CONFLICT', `Not confirmed yet: the platform is still working on this request. Nothing is lost: send it again later${requestId ? ` with the same request id (${requestId})` : ''}`, { errorInfo: { requestInProgress: true }, ...(requestId ? { requestId } : {}) }, 'platform');
      }
      ctx.progress(`The platform is still working on this request: asking again in ${wait} s`);
      await ctx.io.sleep(wait * 1000);
    }
  }
}

/**
 * The operations that send a message: their requestId is its id, a UUIDv7 the server dates (MESSAGE_ID_INVALID beyond a
 * minute). Sent with `redate` naming the variable of that id, a message refused so (its id made before a long media upload
 * or a slow turn) is sent again once with an id of now: the server answers a message stored already whatever the age of
 * its id, so a refused one was never stored and nothing is made twice.
 */
export const MESSAGE_SENDS: ReadonlySet<string> = new Set(['sendMessage', 'requestConnection', 'replyInThread', 'sendQuickPoll']);

async function callApiOnce<T>(ctx: Context, query: string, variables: Record<string, unknown>, options: { partial?: boolean }): Promise<T> {
  const session = await ensureApiSession(ctx);
  const route = { ...routeOf(session), targets: targetsOf(query, variables) };
  let cell: PhysicalCell | undefined;
  const send = async (token: string) => {
    const answer = await callCell(ctx, route, (base) => apiPost(ctx, base, '/graphql', { query, variables }, { token }));
    cell = answer.cell;
    return graphqlData<T>(answer, options);
  };
  try {
    return await send(session.access);
  } catch (e) {
    if (!isTokenRefused(e)) throw e;
    const renewed = await ensureApiSession(ctx, { renew: true });
    try { return await send(renewed.access); } catch (again) {
      if (!isTokenRefused(again)) throw again;
      // Sent to the cell of what it aims at, which takes no token of this account: the session, renewed just now, goes on.
      if (cell !== servedBy(ctx, renewed)) throw platformRefusal('WRONG_CELL', CELL_REFUSAL_SENTENCE);
      throw sessionEnded(ctx, 'the token was refused again');
    }
  }
}

/**
 * A POST to an auth route of the account's cell with its session (`/auth/email/change/*`): its body, or the refusal it
 * answered; a token refused (401) renews the session once and tries again. [what] names the act in a refusal.
 */
export async function apiAuthPost(ctx: Context, path: string, body: Record<string, unknown>, what: string): Promise<Record<string, unknown>> {
  const session = await ensureApiSession(ctx);
  const send = (token: string) => callCell(ctx, routeOf(session), (base) => apiPost(ctx, base, path, body, { token }));
  let answer = await send(session.access);
  if (answer.status === 401) answer = await send((await ensureApiSession(ctx, { renew: true })).access);
  if (answer.status === 401) throw sessionEnded(ctx, 'the token was refused again');
  return expectAuthOk(answer, what);
}

/** Whether a session file exists (for doctor-like checks). */
export const hasApiSession = (ctx: Context) => existsSync(metaFile(ctx));
