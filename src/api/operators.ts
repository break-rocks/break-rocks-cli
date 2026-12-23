// An agent operator's REST routes on the server (server src/features/billing/operators.ts): one POST to the cell's API
// host (`/v1/operators/*`, JSON, `x-amz-content-sha256`), each proved by a JWT signed with a key of the operator — `EdDSA`,
// `kid` the SHA-256 (hex) of its raw public key, `iss` = `sub` = the operator's id (`registration` before it has one), `aud`
// the route's exact URL on the cell's domain, `iat`, `exp` within 5 minutes, a `jti` used once — instead of the former
// backend's signed challenges. The registration and the renewal are paid with x402 (402, then PAYMENT-SIGNATURE). Ed25519
// keys only (ML-DSA-65 is not accepted yet). A refusal is `{ error: { code, message } }` with its HTTP status.
import { createPublicKey, randomUUID, sign, type KeyObject } from 'node:crypto';
import type { Context } from '../context.js';
import type { Environment } from '../config.js';
import { CELL_REFUSAL_SENTENCE, CliError, EXIT, isCellRefusal, networkError, platformRefusal } from '../errors.js';
import { apiRequest, type HttpAnswer } from '../transport.js';
import { keyIdOf, IAT_BACKDATE_SECONDS } from './agent.js';
import { callCell, type CellRoute, type PhysicalCell } from './cells.js';
import { sha256Hex, API_SITES, textOf } from './http.js';
import { envValue } from '../former-names.js';

/** The life of a proof (the server takes 5 minutes at most). */
export const PROOF_SECONDS = 120;

const b64url = (v: Buffer | string) => Buffer.from(v).toString('base64url');

/**
 * The base of the proofs' audience: the cell's API host on its domain, whatever host is reached (BREAKROCKS_CELL_URL);
 * BREAKROCKS_API_AUDIENCE replaces it (a sandbox whose server names another base).
 */
export const audienceBase = (ctx: Context, env: Environment, cell: PhysicalCell) => (envValue(ctx, 'BREAKROCKS_API_AUDIENCE') || `https://${cell}.api.${API_SITES[env]}`).replace(/\/+$/, '');

/** A proof signed with [key] for [issuer] and the route [path] (its claims beside: rk, npk, nrk). */
export function proofOf(ctx: Context, key: KeyObject, issuer: string, audience: string, claims: Record<string, string> = {}): string {
  const now = Math.floor(ctx.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid: keyIdOf(key) }));
  const payload = b64url(JSON.stringify({ iss: issuer, sub: issuer, aud: audience, iat: now - IAT_BACKDATE_SECONDS, exp: now + PROOF_SECONDS, jti: randomUUID(), ...claims }));
  return `${header}.${payload}.${b64url(sign(null, Buffer.from(`${header}.${payload}`), key))}`;
}

/** The SHA-256 (hex) of a key's raw Ed25519 public key: what the server names a key by. */
export const fingerprintOfKey = (key: KeyObject) => keyIdOf(key);

/** A key's public half as SPKI PEM (what the routes take). */
export const publicPem = (key: KeyObject) => createPublicKey(key).export({ type: 'spki', format: 'pem' }).toString();

/**
 * A POST to an operator route of the cell that serves [route]: its answer whatever its status, headers included (402,
 * PAYMENT-RESPONSE). [bodyFor] makes the body for the audience of the route at the cell called (a proof is signed for it).
 */
export const operatorsPost = (ctx: Context, route: CellRoute, path: string, bodyFor: (audience: string) => Record<string, unknown>, headers: Record<string, string> = {}): Promise<HttpAnswer & { cell: PhysicalCell }> =>
  callCell(ctx, route, (base, cell) => post(ctx, `${base}${path}`, bodyFor(`${audienceBase(ctx, route.env, cell)}${path}`), headers));

async function post(ctx: Context, url: string, body: Record<string, unknown>, headers: Record<string, string>): Promise<HttpAnswer> {
  const text = JSON.stringify(body);
  const res = await apiRequest(ctx, url, {
    method: 'POST', body: text,
    headers: { 'content-type': 'application/json', accept: 'application/json', 'x-amz-content-sha256': sha256Hex(text), ...headers },
  });
  let json: Record<string, unknown> = {};
  const raw = await textOf(res);
  if (raw) { try { const v = JSON.parse(raw) as unknown; json = v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : { value: v }; } catch { json = { raw: raw.slice(0, 300) }; } }
  return { status: res.status, json, headers: res.headers };
}

/** The refusal of an operator route: its code and message, the status kept; a 5xx is no answer (exit 3), with its code or not. */
export function operatorsRefusal(answer: HttpAnswer, what: string): CliError {
  const e = answer.json.error as { code?: string; message?: string } | undefined;
  if (!e?.code) {
    if (answer.status >= 500) return networkError('SERVER_ERROR', `${what}: the server answered ${answer.status}`, { status: answer.status }, 'platform');
    if (answer.status === 403) return networkError('FORBIDDEN', `${what}: the server refused the request (403; its edge or its origin access)`, { status: 403 }, 'platform');
    return platformRefusal(`HTTP_${answer.status}`, `${what}: the server answered ${answer.status}`, { status: answer.status });
  }
  // The payment being confirmed (503 PAYMENT_PENDING): try again later, nothing charged twice.
  if (e.code === 'PAYMENT_PENDING') return new CliError(e.code, `${what}: ${e.message ?? e.code}`, EXIT.NETWORK, { status: answer.status }, 'platform');
  if (isCellRefusal(e.code)) return platformRefusal(e.code, CELL_REFUSAL_SENTENCE, { status: answer.status });
  const extra = Object.fromEntries(Object.entries(answer.json).filter(([k]) => k !== 'error'));
  return (answer.status >= 500 ? networkError : platformRefusal)(e.code, `${what}: ${e.message && e.message !== e.code ? e.message : e.code}`, { status: answer.status, ...extra });
}

/** The answer of a route that must succeed ([ok] statuses), its body. */
export function expectOperatorsOk(answer: HttpAnswer, what: string, ok: readonly number[] = [200]): Record<string, unknown> {
  if (!ok.includes(answer.status)) throw operatorsRefusal(answer, what);
  return answer.json;
}
