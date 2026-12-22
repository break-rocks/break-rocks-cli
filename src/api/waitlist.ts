// The registration waiting list (specs v218.0.0; contracts auth.md § The registration waiting list,
// features/accounts/registration-waiting-list.feature): what a sign-up does when `/auth/complete` holds it
// (`GRANT_REQUIRED`). The entry is `waitlist` of the environment's client configuration (`client/cells.json`), used as
// given; `admitRegistration` answers a grant (a place today, or the person's turn) and the sign-up goes on unnoticed, or
// the place on the list. "On the waiting list" is said after REGISTRATION_WAITING only: any other answer, or none, is not
// known to be on it. The admission ticket (10 minutes, one use) and the grant stay in the memory of the run: never
// written, printed, nor put in an address. Leaving the list is done on the web, by the link of its emails.
import type { Context } from '../context.js';
import type { Environment } from '../config.js';
import { CliError, asCliError, networkError, platformRefusal } from '../errors.js';
import { redactText } from '../network.js';
import { MAX_RETRY_SECONDS, apiRequest } from '../transport.js';
import { API_SITES, apiPost, type ApiAnswer } from './http.js';

export const ADMISSION_TICKET_MS = 10 * 60_000;
/** The wait after a throttled answer that gives no delay. */
const DEFAULT_WAIT_SECONDS = 60;
const CONFIG_SCHEMA = 1;
const ADMIT = 'mutation($t:String!,$p:String){admitRegistration(admissionTicket:$t,priorityInvitation:$p){grant kind}}';
const SIGN_UP_AGAIN = 'breakrocks login --email <address> --sign-up';

/** The address of the client configuration of [env] (BREAKROCKS_CELLS_URL replaces it). */
export const clientMapUrl = (ctx: Context, env: Environment) => ctx.env.BREAKROCKS_CELLS_URL?.trim() || `https://id.${API_SITES[env]}/client/cells.json`;

/** The public entry of the waiting list of [env], undefined when it has none. Every other field of the file is ignored. */
export async function waitlistUrl(ctx: Context, env: Environment): Promise<string | undefined> {
  const res = await apiRequest(ctx, clientMapUrl(ctx, env), { method: 'GET', headers: { accept: 'application/json' } });
  if (!res.ok) throw networkError('CLIENT_CONFIG_UNAVAILABLE', `The client configuration answered ${res.status}`, {}, 'platform');
  const map = await res.json().catch(() => { throw networkError('CLIENT_CONFIG_INVALID', 'The client configuration is not JSON', {}, 'platform'); }) as { schema?: unknown; waitlist?: unknown } | null;
  if (typeof map?.schema === 'number' && map.schema > CONFIG_SCHEMA) throw networkError('CLIENT_CONFIG_UNSUPPORTED', 'This version of the CLI does not read this client configuration: update it (breakrocks update)');
  if (map?.schema !== CONFIG_SCHEMA) throw networkError('CLIENT_CONFIG_INVALID', 'The client configuration has no known schema', {}, 'platform');
  if (map.waitlist === undefined) return undefined;
  // The ticket travels in the body: never to an address that is not https.
  if (typeof map.waitlist !== 'string' || !URL.canParse(map.waitlist) || new URL(map.waitlist).protocol !== 'https:') throw networkError('CLIENT_CONFIG_INVALID', 'The waiting list address of the client configuration is not valid', {}, 'platform');
  return map.waitlist;
}

type Refusal = { code?: string; reason?: string; errorInfo?: Record<string, unknown> | null };
type Outcome = { grant: string } | { waiting: Refusal } | { throttledSeconds: number } | { ticketInvalid: true } | { unknown: string };

/** What an answer of the entry says; anything not of the contract is unknown. */
function outcomeOf(answer: ApiAnswer): Outcome {
  const body = answer.json as { data?: { admitRegistration?: { grant?: unknown } | null } | null; errors?: { extensions?: Refusal }[] };
  const e = body.errors?.[0]?.extensions;
  const reason = e?.reason ?? e?.code;
  if (reason === 'REGISTRATION_WAITING') return { waiting: e! };
  if (reason === 'ADMISSION_TICKET_INVALID') return { ticketInvalid: true };
  if (reason === 'TOO_MANY_REQUESTS' || answer.status === 429) {
    const seconds = e?.errorInfo?.retryAfterSeconds;
    return { throttledSeconds: typeof seconds === 'number' && seconds >= 0 ? Math.ceil(seconds) : DEFAULT_WAIT_SECONDS };
  }
  const grant = body.data?.admitRegistration?.grant;
  if (!body.errors?.length && answer.status === 200 && typeof grant === 'string' && grant) return { grant };
  return { unknown: reason ?? (answer.status === 200 ? 'UNEXPECTED_ANSWER' : `HTTP_${answer.status}`) };
}

/** A question answered yes by a person in a terminal; without one, no (a script runs the sign-up again). */
export const offered = async (ctx: Context, question: string): Promise<boolean> => ctx.io.interactive && /^(y|yes|o|oui)$/i.test((await ctx.io.ask(`${question} [y/N] `)).trim());

/** The address must be verified again ([reason]: the platform's code, for programs). */
export const verifyAgain = (reason: string) => platformRefusal('EMAIL_VERIFICATION_EXPIRED', `The verification of your email address is no longer valid: sign up again for a new code (${SIGN_UP_AGAIN}); it also tells where you stand if you already asked for a place`, { reason });

/** The code and the text of a failure without a usable answer. */
export function failureOf(error: unknown): { reason: string; cause: string } {
  if (error instanceof CliError) return { reason: error.code, cause: error.message };
  return { reason: 'NETWORK_ERROR', cause: redactText(asCliError(error).message) };
}

/** On the list (REGISTRATION_WAITING): the position and the estimate, or that registrations are paused, without one. */
function waiting({ code, errorInfo }: Refusal): CliError {
  const position = typeof errorInfo?.position === 'number' ? errorInfo.position : null;
  const paused = errorInfo?.paused === true;
  const estimatedDays = !paused && typeof errorInfo?.estimatedDays === 'number' ? errorInfo.estimatedDays : null;
  const on = `you are on the waiting list${position === null ? '' : `, at position ${position.toLocaleString('en-US')}`}`;
  const estimate = estimatedDays === null ? '' : ` Your turn is estimated ${estimatedDays < 1 ? 'within a day' : `in ${estimatedDays.toLocaleString('en-US')} day${estimatedDays === 1 ? '' : 's'}`}.`;
  return platformRefusal('REGISTRATION_WAITING',
    `${paused ? 'Registrations are paused for now' : 'Registrations are full for today'}: ${on}.${estimate} An email comes at your turn: sign up again then with the same address, within 7 days (${SIGN_UP_AGAIN}). To leave the list, use the link in its emails`,
    { ...(code ? { kind: code } : {}), errorInfo: { position, estimatedDays, ...(paused ? { paused } : {}) } });
}

const registrationsFull = () => platformRefusal('REGISTRATIONS_FULL', 'Registrations are full for now: try again later. No account was created');

/**
 * The grant of a held sign-up, from its [admissionTicket]. Refuses: REGISTRATIONS_FULL (no entry), REGISTRATION_WAITING (on
 * the list), TOO_MANY_REQUESTS (not on it), EMAIL_VERIFICATION_EXPIRED (exit 1); WAITLIST_UNCONFIRMED (exit 3: no usable
 * answer). A short delay is waited once; a person in a terminal is offered to try again with the same ticket.
 */
export async function admitRegistration(ctx: Context, env: Environment, admissionTicket: string): Promise<string> {
  const deadline = ctx.now() + ADMISSION_TICKET_MS;
  let entry: string | undefined;
  let waited = false;
  for (;;) {
    let outcome: Outcome;
    let cause: string | undefined;
    try {
      entry ??= await waitlistUrl(ctx, env);
      if (!entry) throw registrationsFull();
      outcome = outcomeOf(await apiPost(ctx, entry, '', { query: ADMIT, variables: { t: admissionTicket, p: null } }));
    } catch (error) {
      if (error instanceof CliError && error.code === 'REGISTRATIONS_FULL') throw error;
      const failure = failureOf(error);
      outcome = { unknown: failure.reason };
      cause = failure.cause;
    }
    if ('grant' in outcome) return outcome.grant;
    if ('waiting' in outcome) throw waiting(outcome.waiting);
    if ('ticketInvalid' in outcome) throw verifyAgain('ADMISSION_TICKET_INVALID');
    if ('throttledSeconds' in outcome) {
      const seconds = outcome.throttledSeconds;
      const inTime = ctx.now() + seconds * 1000 < deadline;
      if (inTime && ((!waited && seconds <= MAX_RETRY_SECONDS) || await offered(ctx, `Too many requests: you are not on the waiting list yet. Wait ${seconds} s and try again?`))) {
        waited = true;
        ctx.progress(`Too many requests: trying again in ${seconds} s`);
        await ctx.io.sleep(seconds * 1000);
        continue;
      }
      throw platformRefusal('TOO_MANY_REQUESTS', `Too many requests: you are not on the waiting list yet. Sign up again in ${seconds} s or later (${SIGN_UP_AGAIN})`, { errorInfo: { retryAfterSeconds: seconds } });
    }
    const unconfirmed = `Nothing confirms that you are on the waiting list (${outcome.unknown}${cause ? `: ${cause}` : ''})`;
    if (await offered(ctx, `${unconfirmed}. Try again now?`)) continue;
    throw networkError('WAITLIST_UNCONFIRMED', `${unconfirmed}: sign up again in a moment (${SIGN_UP_AGAIN})`, { reason: outcome.unknown });
  }
}
