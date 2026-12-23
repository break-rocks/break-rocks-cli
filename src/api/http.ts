// The transport of the server (the server, client port plan § GraphQL transport): one host per cell
// (`<cell>.api.<site>`) serving `/graphql`, `/auth/*` and `/oauth/*` behind CloudFront with origin access control, so every
// POST carries `x-amz-content-sha256` (the SHA-256 of the exact bytes sent) and the token travels in `x-authorization`
// (the function URL's own `Authorization` is CloudFront's signature). BREAKROCKS_CELL_URL replaces the host (a cell not
// on its custom domain yet: its CloudFront address). Refusals: GraphQL `errors[0].extensions {code, reason}`, the
// reason being the contract's code; OAuth `{error, error_description}`.
import { createHash } from 'node:crypto';
import type { Context } from '../context.js';
import type { Environment } from '../config.js';
import type { PhysicalCell } from './cells.js';
import { CELL_REFUSAL_SENTENCE, CliError, EXIT, isCellRefusal, networkError, platformRefusal, refusalText } from '../errors.js';
import { apiRequest } from '../transport.js';
import { envValue } from '../former-names.js';

/** The web site of an environment: the cells' API hosts live under it (`{cell}.api.{site}`, server config/cells.json). */
export const API_SITES: Record<Environment, string> = { dev: 'dev.break.rocks', staging: 'staging.break.rocks', prod: 'break.rocks' };
/** The physical cell called when nothing names one: it names the right one (src/api/cells.ts). */
export const DEFAULT_CELL = 'eu' as PhysicalCell;

/** The base address of the physical cell [cell] in [env] (no trailing slash): never the code of an id (src/api/cells.ts knownHost). */
export function apiBase(ctx: Context, env: Environment, cell: PhysicalCell = DEFAULT_CELL): string {
  const override = envValue(ctx, 'BREAKROCKS_CELL_URL');
  if (override) return override.replace(/\/+$/, '');
  return `https://${cell}.api.${API_SITES[env]}`;
}

export const sha256Hex = (body: string) => createHash('sha256').update(body, 'utf8').digest('hex');

export type ApiAnswer = { status: number; json: Record<string, unknown>; headers?: Headers };

/** The text of an answer; one cut on the way is no answer (exit 3), whatever its status said. */
export async function textOf(res: Response): Promise<string> {
  try { return await res.text(); } catch (error) { throw networkError('NETWORK_ERROR', `The answer was cut on the way: ${(error as Error).message}`, { status: res.status }); }
}

async function bodyOf(res: Response): Promise<Record<string, unknown>> {
  const text = await textOf(res);
  if (!text) return {};
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : { value: v };
  } catch { return { raw: text.slice(0, 300) }; }
}

/** A POST to the server: JSON, or a form for `/oauth/*` ([form]); its answer whatever its status. */
export async function apiPost(ctx: Context, base: string, path: string, payload: Record<string, string | undefined> | Record<string, unknown>, options: { form?: boolean; token?: string } = {}): Promise<ApiAnswer> {
  const body = options.form
    ? new URLSearchParams(Object.entries(payload).filter((e): e is [string, string] => typeof e[1] === 'string')).toString()
    : JSON.stringify(payload);
  const res = await apiRequest(ctx, `${base}${path}`, {
    method: 'POST',
    headers: {
      'content-type': options.form ? 'application/x-www-form-urlencoded' : 'application/json',
      accept: 'application/json',
      'x-amz-content-sha256': sha256Hex(body),
      ...(options.token ? { 'x-authorization': `Bearer ${options.token}` } : {}),
    },
    body,
  });
  return { status: res.status, json: await bodyOf(res), headers: res.headers };
}

/** The refusal of an auth answer (`/auth/*`: GraphQL-like errors or `{error}`; `/oauth/*`: RFC 6749 errors). */
export function authRefusal(answer: ApiAnswer, what: string): CliError {
  const j = answer.json as { error?: unknown; error_description?: string; errors?: { message?: string; extensions?: { code?: string; reason?: string } }[]; code?: string; reason?: string; message?: string };
  if (answer.status === 429) return platformRefusal('TOO_MANY_REQUESTS', `${what}: too many requests, try again later`, { status: 429 });
  const e = j.errors?.[0];
  const code = (e?.extensions?.reason || e?.extensions?.code) ?? j.reason ?? (typeof j.error === 'string' ? (j.error_description && /^[A-Z_]+$/.test(j.error_description) ? j.error_description : j.error) : undefined) ?? j.code;
  if (answer.status >= 500 && !code) return networkError('SERVER_ERROR', `${what}: the server answered ${answer.status}`, { status: answer.status }, 'platform');
  if (answer.status === 403 && !code) return networkError('FORBIDDEN', `${what}: the server refused the request (403; its edge or its origin access)`, { status: 403 }, 'platform');
  if (code && isCellRefusal(code)) return platformRefusal(code, CELL_REFUSAL_SENTENCE, { status: answer.status });
  return (answer.status >= 500 ? networkError : platformRefusal)(code ?? `HTTP_${answer.status}`, `${what}: ${e?.message ?? j.message ?? j.error_description ?? code ?? `HTTP ${answer.status}`}`, { status: answer.status });
}

/** The answer of an auth call that must succeed (2xx), its body. */
export function expectAuthOk(answer: ApiAnswer, what: string): Record<string, unknown> {
  if (answer.status < 200 || answer.status >= 300) throw authRefusal(answer, what);
  return answer.json;
}

/** A GraphQL error of the server: its reason is the code of the contract, empty when the kind says it all (CONFLICT, UNAVAILABLE). */
type GqlError = { message?: string; path?: unknown; extensions?: { code?: string; reason?: string; errorInfo?: unknown; partial?: boolean } };

/** A token refused by the API: the caller renews it once and tries again. */
export const isTokenRefused = (e: unknown) => e instanceof CliError && e.code === 'TOKEN_REFUSED';

/**
 * A GraphQL request with [token]: its data, or the refusal of its first error (the reason, the contract's code, before the
 * kind). 401 is TOKEN_REFUSED (the session renewed by the caller), a 403 CREDENTIAL_ACT_REQUIRES_HUMAN or INSUFFICIENT_SCOPE
 * says what the session may not do.
 */
export async function apiGraphql<T>(ctx: Context, base: string, token: string, query: string, variables: Record<string, unknown> = {}, options: { partial?: boolean } = {}): Promise<T> {
  return graphqlData<T>(await apiPost(ctx, base, '/graphql', { query, variables }, { token }), options);
}

/**
 * The kinds that are no refusal (contracts/api/errors.md § Retries): the platform could not answer, and what was asked may
 * be done all the same (its deadline passed while it worked, a refund throttled half way).
 */
const OUTAGES: ReadonlySet<unknown> = new Set(['UNAVAILABLE', 'INTERNAL', 'THROTTLED']);

/**
 * The data of a GraphQL [answer], or its refusal (apiGraphql). A 5xx, a 429, a kind of [OUTAGES] and an answer without data
 * nor error are no answer (exit 3): a payment keeps its idempotency key (src/idempotency.ts).
 */
export function graphqlData<T>(answer: ApiAnswer, options: { partial?: boolean } = {}): T {
  const body = answer.json as { data?: T; errors?: GqlError[] };
  const first = body.errors?.[0];
  if (answer.status === 401) throw new CliError('TOKEN_REFUSED', first?.message ?? 'The access token is refused', EXIT.NETWORK, {}, 'platform');
  // A partial answer (the server's `answerPartially`: every error marked `partial`, the data standing), when asked: the
  // data, the refusals beside it in the former API's shape (src/transport.ts graphql, the former backend's partial answers).
  if (options.partial && first && body.data && body.errors!.every((e) => e.extensions?.partial === true)) {
    // A refusal of the cell family keeps its code only: its message and its errorInfo name the cell (src/errors.ts).
    const errors = body.errors!.map((e) => {
      const errorType = e.extensions?.reason || e.extensions?.code;
      if (errorType && isCellRefusal(errorType)) return { errorType, message: CELL_REFUSAL_SENTENCE, ...(e.path ? { path: e.path } : {}) };
      return { errorType, message: e.message, ...(e.extensions?.errorInfo !== undefined ? { errorInfo: e.extensions.errorInfo } : {}), ...(e.path ? { path: e.path } : {}) };
    });
    return { ...(body.data as object), _errors: errors } as T;
  }
  if (first) {
    const code = (first.extensions?.reason || first.extensions?.code) ?? 'GRAPHQL_ERROR';
    if (code === 'CREDENTIAL_ACT_REQUIRES_HUMAN') throw platformRefusal(code, 'This session may not do that (a device-code session reaches content only): sign in with the email code (login --email) for account changes');
    // The facts of the refusal (`extensions.errorInfo`: a bound, a date…) kept for --json, and told when they say more.
    const errorInfo = isCellRefusal(code) ? undefined : first.extensions?.errorInfo;
    const text = refusalText(code, first.message && first.message !== code ? first.message : code, errorInfo);
    const details = { ...(first.extensions?.code ? { kind: first.extensions.code } : {}), ...(errorInfo ? { errorInfo } : {}) };
    if (answer.status >= 500 || answer.status === 429 || OUTAGES.has(first.extensions?.code)) throw networkError(code, text, { ...details, status: answer.status }, 'platform');
    throw platformRefusal(code, text, details);
  }
  if (answer.status >= 500) throw networkError('SERVER_ERROR', `the server answered ${answer.status}`, { status: answer.status }, 'platform');
  if (answer.status === 429) throw networkError('TOO_MANY_REQUESTS', 'The API: too many requests, try again later', { status: 429 }, 'platform');
  if (answer.status >= 400) throw authRefusal(answer, 'The API');
  if (!body.data || typeof body.data !== 'object') throw networkError('ANSWER_INVALID', 'The platform gave no readable answer: what was asked may be done', { status: answer.status }, 'platform');
  return body.data;
}
