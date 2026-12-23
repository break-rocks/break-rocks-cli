// The commands of the sign-in and the sessions (the server's own auth): login, logout, whoami, doctor, operator login and
// agent login.
import { paint } from '../colour.js';
import type { Environment } from '../config.js';
import { EXIT, usageError } from '../errors.js';
import type { Command } from '../registry.js';
import { bool, int, object, openObject, str } from '../schema.js';
import { browserSignIn, canOpenBrowser } from './browser.js';
import { signupLegal, type SignupLegal } from './signup-legal.js';
import { codeMissing, deviceSignIn, emailFinish, emailStart, forgetPendingEmail, pendingEmail, revoke } from './auth.js';
import { ensureApiSession, forgetApiSession, readApiSession, saveApiSession, apiActorOf, callApi, servedBy, type ApiSession } from './session.js';
import { agentFromEnv } from '../session.js';
import type { Context } from '../context.js';
import { VERSION } from '../version.js';
import { mapFailure } from './cells.js';
import { apiBase } from './http.js';
import { describeNetwork, proxyFor, redactUrl, type NetworkSettings } from '../network.js';
import { apiRequest } from '../transport.js';
import { SERVER } from './schema.generated.js';


type SessionView = { kind: string; method: string; signedInAt: string; accessExpiresAt: string; storage: string; note: string };
const sessionView = (s: ApiSession): SessionView => ({
  kind: s.kind, method: s.method, signedInAt: s.signedInAt, accessExpiresAt: s.accessExpiresAt, storage: s.storage,
  note: s.method === 'agent' ? 'an agent: its key signs a new assertion whenever its token ends' : s.kind === 'device' ? 'device code: content only, 7 days from the sign-in, never extended' : s.kind === 'untrusted' ? 'renewed on its own; sign in again after 24 hours unused, or 7 days' : 'renewed on its own',
});
const sessionSchema = openObject({ kind: str('The session kind: untrusted (e-mail code), device (device code)'), method: str('email or device'), signedInAt: str('When'), accessExpiresAt: str('When the access token ends (renewed on its own)'), storage: str('Where its tokens are: keychain or file (0600)'), note: str('How long it lasts') });

// ---- login / logout ----

type LoginInput = { email?: string; code?: string; handle?: string; cell?: string; signUp?: boolean; birthDate?: string; country?: string; browser?: boolean; device?: boolean; open?: boolean; timeout?: number; passwordStdin?: boolean; label?: string };
type LoginResult = { backend: 'api'; env: string; cell: string; accountId?: string; handle?: string; codeSent?: boolean; email?: string; session?: SessionView };

export const login: Command<LoginInput, LoginResult> = {
  name: 'login', summary: 'Sign in on the server: the browser, a device code, or an e-mail code in the terminal',
  description: 'Without --email, in a terminal with a browser to open (not over SSH, a display on Linux): the browser (--browser): the CLI listens on 127.0.0.1, opens the page /cli/login of the web app, you confirm your e-mail address there with a code, and the browser gives the CLI a code for one use only (PKCE), never a token; the session is renewed on its own and ends after 24 hours unused or 7 days. Without a browser (SSH, no display, no terminal, or --device): a device code (RFC 8628): the CLI writes an address and a code; open the address on a device already signed in, type the code and approve; the session reaches content only and lasts 7 days; a refusal on the other device is DEVICE_CODE_DENIED. --email: a code is sent to the address and typed here (asked in a terminal; else run again with --code: the code lasts 5 minutes). --sign-up creates the account, at 18 years old at least: the date of birth (--birth-date YYYY-MM-DD) and the country (--country, ISO 3166-1 alpha-2) are asked in a terminal, else given on the run that sends the code and again on the one with --code; checked here on the UTC day to fail early, then by the server (MINIMUM_AGE_NOT_MET, LEGAL_BIRTH_DATE_REQUIRED); sent with the completion of the sign-up only, never kept on this computer. When registrations are full, the sign-up asks for a place by itself: admitted, it goes on; else REGISTRATION_WAITING (on the waiting list, with the position and an estimate; an email comes at your turn, then sign up again), REGISTRATIONS_FULL (try again later), TOO_MANY_REQUESTS or EMAIL_VERIFICATION_EXPIRED (exit 1), WAITLIST_UNCONFIRMED or SIGN_UP_UNCONFIRMED (exit 3: nothing confirms the place or the account; a terminal offers to try again). BREAKROCKS_NO_BROWSER=1 chooses the device code, BREAKROCKS_BROWSER=1 the browser. The tokens are kept in the system keychain, else in a file for the user alone (0600), never printed. Not an MCP tool.',
  examples: ['breakrocks --env dev login', 'breakrocks --env dev login --browser --no-open', 'breakrocks --env dev login --device', 'breakrocks --env dev login --email me@example.com', 'breakrocks --env dev login --email me@example.com --code 123456', 'breakrocks --env dev login --email bot@example.com --sign-up --birth-date 1990-04-27 --country FR', 'echo 12345678 | breakrocks --env dev login --email bot@example.com --birth-date 1990-04-27 --country FR --handle my_bot --code -'],
  input: object({
    email: str('Sign in with a code sent to this e-mail address'),
    code: str('The 8-digit code received by e-mail (a second run, without a terminal); spaces allowed; "-": read from the standard input. BREAKROCKS_EMAIL_CODE gives it too, used only when a code was asked by this profile', { pattern: '^(-|[0-9][0-9 -]{6,12}[0-9])$' }),
    handle: str('With --email: the handle to take once signed in (a sign-up gets a handle of its own first; changeHandle)', { pattern: '^@?[A-Za-z0-9_.]{1,40}$' }),
    cell: str('For tests: the entry point of the server to start from (two letters; chosen by the server by default)', { pattern: '^[a-z]{2}$' }),
    signUp: bool('With --email: create the account (the address has none yet); 18 years old at least, your date of birth and your country asked (--birth-date, --country)'),
    birthDate: str('With --sign-up: your date of birth, YYYY-MM-DD (18 years old at least on the UTC day); sent once to the server with the sign-up, never kept by the CLI; given again on the run with --code'),
    country: str('With --sign-up: your country, two letters (ISO 3166-1 alpha-2, e.g. FR or US); given again on the run with --code'),
    label: str('With the device code: the name of this device shown on the approval screen'),
    browser: bool('Sign in through the web app (the default in a terminal with a browser)'),
    device: bool('Sign in with a device code (the default without a browser: SSH, no display)'),
    open: bool('With the browser: open it (--no-open: write the address only)', { default: true }),
    timeout: int('With the browser: seconds to wait for the confirmation (default 300)', { minimum: 30, maximum: 900 }),
    passwordStdin: bool('A password (none on the server)'),
  }),
  output: openObject({ backend: str('api'), env: str('Environment'), cell: str('Internal: where the session is served (for support)'), accountId: str('The account'), handle: str('Its handle'), codeSent: bool('The e-mail code was sent: run again with --code'), session: sessionSchema }),
  mcp: false,
  run: async (ctx, i) => {
    const profile = ctx.profile();
    const env = profile.env as Environment;
    if (i.passwordStdin) throw usageError('NO_PASSWORD', 'the server has no password: login (device code) or login --email');
    if ([i.email !== undefined, !!i.browser, !!i.device].filter(Boolean).length > 1) throw usageError('LOGIN_MODES_CONFLICT', 'Choose one: --email, --browser or --device');
    // Everything checked before a browser opens, a code is asked or an e-mail sent.
    if (i.handle !== undefined && i.email === undefined) throw usageError('INVALID_INPUT', '--handle goes with --email');
    const legalGiven = i.birthDate !== undefined || i.country !== undefined;
    if (legalGiven && i.email === undefined) throw usageError('INVALID_INPUT', '--birth-date and --country go with --email and --sign-up');
    // A person signs in here: never into the profile of an agent, never with an agent's credentials set (they would sign
    // the agent into the person's session file next).
    if (ctx.agentName || profile.kind === 'operator' || profile.kind === 'agent') throw usageError('PROFILE_HOLDS_AGENT_ACCOUNT', `The profile "${ctx.profileName}" holds ${profile.kind === 'operator' ? 'an agent operator' : 'a delegated agent'}: an agent signs in with its key (breakrocks agents login); sign the person in another profile (--profile <name>)`, { profile: ctx.profileName });
    if (agentFromEnv(ctx.env)) throw usageError('PROFILE_HOLDS_HUMAN', `BREAKROCKS_OPERATOR_ID, BREAKROCKS_AGENT_ID and BREAKROCKS_AGENT_KEY are set: a person signs in without them, an agent with breakrocks agents login`, { profile: ctx.profileName });
    // A profile saved with its environment, so that the next commands find it without --env.
    if (!ctx.store.profile(ctx.profileName)) ctx.saveProfile({ env });
    const device = () => deviceSignIn(ctx, env, {
      cell: i.cell, label: i.label,
      onCode: (s) => ctx.notice(`To sign in, open ${s.verification_uri} on a device already signed in and type the code ${paint.bold(s.user_code)} (valid ${Math.round(s.expires_in / 60)} minutes)`),
    });
    let session: ApiSession;
    // The default: the browser when one can be opened here, else the device code.
    const mode: 'email' | 'browser' | 'device' = i.email !== undefined ? 'email' : i.browser ? 'browser' : i.device ? 'device' : canOpenBrowser(ctx) ? 'browser' : 'device';
    const explicit = i.email !== undefined || i.browser || i.device;
    if (mode === 'browser') {
      try { session = await browserSignIn(ctx, env, { cell: i.cell, open: i.open, timeoutSeconds: i.timeout }); }
      catch (e) {
        if (explicit || (e as { code?: string }).code !== 'PORT_UNAVAILABLE') throw e;
        ctx.notice('The browser sign-in could not listen on this computer: using a device code');
        session = await device();
      }
    } else if (mode === 'device') session = await device();
    else {
      const email = (i.email as string).trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw usageError('EMAIL_INVALID', `Not an e-mail address: "${i.email}"`);
      let given = i.code;
      if (given === '-') {
        if (!ctx.io.readStdin) throw usageError('CODE_REQUIRED', '"--code -" needs a standard input');
        given = (await ctx.io.readStdin()).trim();
      }
      let pending = pendingEmail(ctx, email, env);
      // BREAKROCKS_EMAIL_CODE: the code of the flow this profile started (never sent to a flow it did not start).
      if (!given && pending && ctx.env.BREAKROCKS_EMAIL_CODE?.trim()) given = ctx.env.BREAKROCKS_EMAIL_CODE.trim();
      // The date of birth and the country of a sign-up, checked before a code is sent (fail fast: the server decides) and
      // again on the run that completes it, in memory only; a sign-in never takes them.
      let legal: SignupLegal | undefined;
      if (!given || !pending) {
        if (given) throw usageError('NO_CODE_PENDING', 'No code was asked for this address from this profile in the last 15 minutes: run login --email first');
        if (legalGiven && !i.signUp) throw usageError('INVALID_INPUT', '--birth-date and --country go with --sign-up (a sign-in never sends them)');
        if (i.signUp) legal = await signupLegal(ctx, { birthDate: i.birthDate, country: i.country });
        pending = await emailStart(ctx, env, email, { cell: i.cell, signUp: i.signUp });
        ctx.progress(`A code was sent to ${email} (if the address has an account${i.signUp ? '' : '; --sign-up creates one'})`);
      }
      let code = given;
      if (!code) {
        if (!ctx.io.interactive) return { backend: 'api', env, cell: pending.cell, email, codeSent: true };
        code = (await ctx.io.ask('Code received by e-mail: ')).trim();
        if (!code) { forgetPendingEmail(ctx); throw codeMissing(); }
      }
      if (pending.signUp) legal ??= await signupLegal(ctx, { birthDate: i.birthDate, country: i.country });
      else if (legalGiven) throw usageError('INVALID_INPUT', '--birth-date and --country go with a sign-up: this code was asked for a sign-in (a sign-in never sends them)');
      session = await emailFinish(ctx, pending, code, legal);
      if (i.handle) session = await takeHandle(ctx, session, i.handle.replace(/^@/, ''));
    }
    // The profile holds a person from now on: another environment asked with it is ENV_MISMATCH (src/context.ts).
    ctx.saveProfile({ ...ctx.store.profile(ctx.profileName), env, kind: 'human' });
    return { backend: 'api', env, cell: session.cell, accountId: session.accountId, handle: session.handle, session: sessionView(session) };
  },
  text: (r) => (r.codeSent ? `Code sent: run the same command with --code <code> within 5 minutes ${paint.dim(`(${r.env})`)}` : `${paint.ok('Signed in')} on the server: @${r.handle} ${paint.dim(`(${r.accountId})`)}\n${paint.dim(r.env)}\n${r.session?.note}`),
  quiet: (r) => r.accountId,
};

/** The handle [handle] taken by the account just signed in (changeHandle), the session's handle updated; kept when it is already its. */
async function takeHandle(ctx: Context, session: ApiSession, handle: string): Promise<ApiSession> {
  if (session.handle?.toLowerCase() === handle.toLowerCase()) return session;
  const card = (await callApi<{ changeHandle: { handle: string } }>(ctx, 'mutation($h: String!) { changeHandle(handle: $h) { handle } }', { h: handle })).changeHandle;
  return saveApiSession(ctx, { ...session, handle: card.handle });
}

type LogoutResult = { backend: 'api'; profile: string; signedOut: boolean; everywhere: boolean; revoked: boolean; note?: string };
export const logout: Command<{ everywhere?: boolean }, LogoutResult> = {
  name: 'logout', summary: 'Sign out of the server on this device, or everywhere',
  examples: ['breakrocks logout', 'breakrocks logout --everywhere'],
  input: object({ everywhere: bool('End every session of the account (endAllSessions)') }),
  output: openObject({ backend: str('api'), profile: str('The profile'), signedOut: bool('A session was closed here'), everywhere: bool('Every session ended'), revoked: bool('The platform ended the session'), note: str('What to know') }),
  mcp: false,
  run: async (ctx, { everywhere = false }) => {
    const session = readApiSession(ctx);
    if (!session) return { backend: 'api', profile: ctx.profileName, signedOut: false, everywhere: false, revoked: false, note: 'No session on this device' };
    if (everywhere) {
      await callApi<{ endAllSessions: boolean }>(ctx, 'mutation { endAllSessions }');
      forgetApiSession(ctx);
      return { backend: 'api', profile: ctx.profileName, signedOut: true, everywhere: true, revoked: true };
    }
    let revoked = false, note: string | undefined;
    try { await revoke(ctx, session); revoked = !!session.refresh; } catch (e) {
      note = `The session could not be ended on the platform (${(e as { code?: string }).code ?? 'error'}): it ends by itself`;
      ctx.notice(note);
    }
    forgetApiSession(ctx);
    return { backend: 'api', profile: ctx.profileName, signedOut: true, everywhere: false, revoked, ...(note ? { note } : {}) };
  },
  text: (r) => (r.signedOut ? `${paint.ok(`Signed out${r.everywhere ? ' everywhere' : ''}`)} ${paint.dim(`(profile ${r.profile})`)}${r.note ? `\n${r.note}` : ''}` : `${r.note} (profile ${r.profile})`),
};

// ---- whoami / profile ----

type Card = { handle: string; name: string | null };

type WhoamiResult = { backend: 'api'; actor: 'human' | 'delegated-agent' | 'operator'; agentId?: string; profile: string; env: string; cell: string; account: { id: string; handle: string; name: string | null; tier: string }; session: SessionView };
export const whoami: Command<Record<string, never>, WhoamiResult> = {
  name: 'whoami', summary: 'The account signed in on the server',
  examples: ['breakrocks whoami', 'breakrocks whoami --json'],
  input: object({}),
  output: openObject({ backend: str('api'), actor: str('human'), profile: str('The profile'), env: str('Environment'), cell: str('Internal: where the session is served (for support)'), account: openObject({ id: str('The account'), handle: str('Its handle'), name: { type: ['string', 'null'] }, tier: str('Its tier') }), session: sessionSchema }),
  run: async (ctx) => {
    const me = (await callApi<{ me: { id: string; tier: string; card: Card } }>(ctx, '{ me { id tier card { handle name } } }')).me;
    const s = await ensureApiSession(ctx);
    // An agent's token acts for its owner (`act.sub`: the agent); an agent operator's is its own (no `act`).
    const { actor, agentId } = apiActorOf(s);
    return { backend: 'api', actor, ...(agentId ? { agentId } : {}), profile: ctx.profileName, env: s.env, cell: servedBy(ctx, s), account: { id: me.id, handle: me.card.handle, name: me.card.name, tier: me.tier }, session: sessionView(s) };
  },
  text: (r) => [`${paint.address(`@${r.account.handle}`)} ${paint.dim(`(${r.account.id})`)}${r.account.name ? ` ${r.account.name}` : ''}`, paint.dim(`${r.env}, profile ${r.profile}`), `tier ${r.account.tier}`, `session ${r.session.kind}: ${r.session.note}`].join('\n'),
  quiet: (r) => r.account.id,
};

// ---- session ----

type SessionResult = { profile: string; signedIn: boolean; actor?: string; accountId?: string; agentId?: string; cell?: string; session?: SessionView };
export const sessionCommand: Command<{ renew?: boolean }, SessionResult> = {
  name: 'session', summary: 'Show the session of the profile and when its token ends (--renew: renew it now)',
  description: 'The session of the profile on this device: who it acts as, how it was signed in, when its access token ends (every command renews it on its own) and where its tokens are kept. Never shows a token. --renew renews it now (an agent signs a new assertion with its key).',
  examples: ['breakrocks me session', 'breakrocks me session --renew --json'],
  input: object({ renew: bool('Renew the session now') }),
  output: openObject({ profile: str('The profile'), signedIn: bool('A session is open'), actor: str('human, operator or delegated-agent'), accountId: str('The account it acts as'), agentId: str('The delegated agent'), cell: str('Internal: where the session is served (for support)'), session: sessionSchema }),
  run: async (ctx, { renew }) => {
    const s = renew ? await ensureApiSession(ctx, { renew: true }) : readApiSession(ctx);
    if (!s) return { profile: ctx.profileName, signedIn: false };
    const { actor, agentId } = apiActorOf(s);
    return { profile: ctx.profileName, signedIn: true, actor, accountId: s.accountId, ...(agentId ? { agentId } : {}), cell: servedBy(ctx, s), session: sessionView(s) };
  },
  text: (r) => (r.signedIn ? `${r.actor} ${r.accountId}${r.agentId ? ` (agent ${r.agentId})` : ''}
token until ${r.session?.accessExpiresAt} (${r.session?.storage}): ${r.session?.note}` : `Not signed in (profile ${r.profile})`),
  quiet: (r) => r.accountId,
};

// ---- operator login / agents login ----

type AgentLoginResult = { backend: 'api'; actor: string; accountId: string; agentId?: string; session: SessionView };
const agentLogin = (name: 'operator login' | 'agent login'): Command<Record<string, never>, AgentLoginResult> => ({
  name, summary: name === 'operator login' ? 'Sign the agent operator in on the server with its key (RFC 7523)' : 'Sign a delegated agent in on the server with its key (RFC 7523)',
  description: 'The key of the profile (or of --agent, or BREAKROCKS_OPERATOR_ID, BREAKROCKS_AGENT_ID, BREAKROCKS_AGENT_KEY) signs an assertion exchanged at the server\'s token endpoint for an access token; a new assertion renews it whenever it ends (no refresh token). Every command signs in this way by itself: this one only checks it.',
  examples: [`breakrocks ${name}`, 'breakrocks --agent herald whoami'],
  input: object({}), output: openObject({ backend: str('api'), actor: str('delegated-agent or operator'), accountId: str('The account it acts as'), agentId: str('The delegated agent'), session: sessionSchema }),
  run: async (ctx) => {
    const { agentCredentials, agentSignIn } = await import('./agent.js');
    const creds = agentCredentials(ctx);
    if (!creds) throw usageError('AGENT_CREDENTIALS_REQUIRED', 'No key here: --agent <local agent>, a profile of an operator or of a delegated agent, or BREAKROCKS_OPERATOR_ID, BREAKROCKS_AGENT_ID and BREAKROCKS_AGENT_KEY');
    const s = await agentSignIn(ctx, creds);
    const { actor, agentId } = apiActorOf(s);
    return { backend: 'api', actor, accountId: s.accountId, ...(agentId ? { agentId } : {}), session: sessionView(s) };
  },
  text: (r) => `${paint.ok('Signed in')} on the server as ${r.actor}${r.agentId ? ` ${r.agentId}` : ''} for ${r.accountId}`,
  quiet: (r) => r.accountId,
});

// ---- doctor ----

type Check = { name: string; status: 'ok' | 'warn' | 'fail' | 'skip'; detail: string; code?: string };
type DoctorResult = { ok: boolean; version: string; backend: 'api'; serverSchema?: string; profile: string; env: string; checks: Check[] };

export const doctor: Command<Record<string, never>, DoctorResult> = {
  name: 'doctor', summary: 'Check what keeps the CLI from working: the profile, the network, the session, the API',
  examples: ['breakrocks doctor', 'breakrocks doctor --json'],
  input: object({}),
  output: openObject({ ok: bool('Nothing fails'), version: str('The CLI'), backend: str('api'), serverSchema: str('The server commit of the schema the CLI is built on'), profile: str('The profile'), env: str('Environment'), checks: { type: 'array', items: openObject({ name: str('What'), status: str('ok, warn, fail or skip'), detail: str('Why') }) }}),
  run: async (ctx) => {
    const checks: Check[] = [];
    const profile = ctx.profile();
    const env = profile.env as Environment;
    checks.push({ name: 'backend', status: 'ok', detail: `api (${apiBase(ctx, env)})` });
    checks.push({ name: 'configuration', status: 'ok', detail: ctx.store.dir });
    // The network: the proxy and the CA bundle in effect (credentials hidden), then whether the server answers through them.
    let network: NetworkSettings | undefined;
    try {
      network = ctx.network();
      const d = describeNetwork(network);
      const ca = d.caFile ? `; CA bundle ${d.caFile} (${d.caSource})` : '';
      checks.push(d.proxy || d.httpProxy ? { name: 'proxy', status: 'ok', detail: `${[d.proxy && `https through ${d.proxy}`, d.httpProxy && `http through ${d.httpProxy}`].filter(Boolean).join(', ')} (${d.proxySource})${d.noProxy ? `; directly: ${d.noProxy}` : ''}${ca}` }
        : { name: 'proxy', status: d.caFile ? 'ok' : 'skip', detail: `no proxy (--proxy, config set proxy, HTTPS_PROXY)${ca}` });
    } catch (e) { checks.push({ name: 'proxy', status: 'fail', code: (e as { code?: string }).code, detail: (e as Error).message }); }
    const graphqlUrl = `${apiBase(ctx, env)}/graphql`;
    const proxy = network && proxyFor(network, graphqlUrl);
    const via = proxy ? ` through the proxy ${redactUrl(proxy)}` : '';
    try {
      const res = await apiRequest(ctx, graphqlUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: '{ __typename }' }) });
      checks.push(res.status < 500 ? { name: 'reach', status: 'ok', detail: `${new URL(graphqlUrl).host} answers (${res.status})${via}` } : { name: 'reach', status: 'fail', code: 'SERVER_ERROR', detail: `${new URL(graphqlUrl).host} answered ${res.status}${via}` });
    } catch (e) {
      checks.push({ name: 'reach', status: 'fail', code: (e as { code?: string }).code, detail: `${(e as Error).message}${via}${proxy ? ': check the proxy (breakrocks config show)' : ''}` });
    }
    // An agent (a local agent, a profile of an operator or a delegated agent, the BREAKROCKS_* variables) has no session
    // file before its first command: it signs in with its key here, as every command does.
    let session = readApiSession(ctx);
    const { agentCredentials, mayActAsAgent } = await import('./agent.js');
    if (mayActAsAgent(ctx, profile)) {
      try {
        if (!agentCredentials(ctx)) checks.push({ name: 'agent', status: 'fail', code: 'AGENT_CREDENTIALS_REQUIRED', detail: 'the key of the agent is not here' });
        else { session = await ensureApiSession(ctx); checks.push({ name: 'agent', status: 'ok', detail: `signed in with its key (RFC 7523): ${apiActorOf(session).actor}` }); }
      } catch (e) {
        checks.push({ name: 'agent', status: 'fail', code: (e as { code?: string }).code, detail: (e as Error).message });
      }
    }
    if (!session) checks.push({ name: 'session', status: 'fail', code: 'SIGN_IN_REQUIRED', detail: mayActAsAgent(ctx, profile) ? 'the agent could not sign in (above)' : 'not signed in: breakrocks login' });
    else checks.push({ name: 'session', status: 'ok', detail: `@${session.handle ?? '?'} (${session.accountId}), ${session.method}, ${session.kind}, token until ${session.accessExpiresAt} (${session.storage})` });
    if (session) {
      try {
        const h = (await callApi<{ health: { ok: boolean; cell: string } }>(ctx, '{ health { ok cell } }')).health;
        checks.push({ name: 'api', status: h.ok ? 'ok' : 'fail', detail: `health ${h.ok ? 'ok' : 'not ok'}` });
      } catch (e) {
        checks.push({ name: 'api', status: 'fail', code: (e as { code?: string }).code, detail: (e as Error).message });
      }
    } else checks.push({ name: 'api', status: 'skip', detail: 'no session' });
    const failure = mapFailure(ctx, env);
    if (failure) checks.push({ name: 'client configuration', status: 'warn', code: failure.code, detail: `could not be read at ${failure.at} (${failure.code}): tried again later, the commands work without it` });
    return { ok: !checks.some((c) => c.status === 'fail'), version: VERSION, backend: 'api', ...(SERVER.version ? { serverSchema: SERVER.version } : {}), profile: ctx.profileName, env, checks };
  },
  text: (r) => [...r.checks.map((c) => `${c.status === 'ok' ? paint.ok('ok  ') : c.status === 'fail' ? paint.error('fail') : paint.dim(c.status.padEnd(4))} ${c.name}: ${c.detail}`), r.ok ? paint.ok('Nothing keeps the CLI from working on the server') : paint.error('Something keeps the CLI from working on the server')].join('\n'),
  quiet: (r) => (r.ok ? 'ok' : 'fail'),
  // A check that fails: exit 1 (README § MCP, doctor), the report written all the same.
  exitCode: (r) => (r.ok ? EXIT.OK : EXIT.REFUSED),
};

export const operatorLogin = agentLogin('operator login');
export const agentsLogin = agentLogin('agent login');
