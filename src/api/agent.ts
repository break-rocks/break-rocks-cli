// A delegated agent (or an agent operator) signing in on the server (the server, server src/core/auth/grants.ts):
// RFC 7523, a JWT assertion signed with its Ed25519 private key (header `alg: EdDSA`, `kid`: the SHA-256, hex, of its raw
// public key; claims `iss` = `sub` = its account id, `aud` = the cell's token endpoint, `iat`, `exp` within 5 minutes, a
// `jti` used once) exchanged at `/oauth/token` (`grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer`) for an access token
// acting for its owner, without a refresh token: a new assertion renews it. Its credentials are the CLI's own (a local agent,
// `--agent`, or BREAKROCKS_OPERATOR_ID, BREAKROCKS_AGENT_ID and BREAKROCKS_AGENT_KEY): the private key never leaves the
// device, the token is kept as a session of the server (src/api/session.ts), never printed.
import { createHash, randomUUID, sign, type KeyObject, createPublicKey } from 'node:crypto';
import type { Context } from '../context.js';
import type { Environment, Profile } from '../config.js';
import { usageError } from '../errors.js';
import { agentFromEnv, credentialsOf } from '../session.js';
import { callCell, physicalCell, virtualCellOf } from './cells.js';
import { authRefusal, graphqlData, API_SITES, apiPost } from './http.js';
import { readApiSession, sessionFromTokens, saveApiSession, type ApiSession } from './session.js';
import { envValue } from '../former-names.js';

export const JWT_BEARER = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
/** The life of an assertion (the server takes 5 minutes at most). */
export const ASSERTION_SECONDS = 120;
/** How far back `iat` is set: a clock of this device a little ahead of the server's never makes an assertion "not yet valid". */
export const IAT_BACKDATE_SECONDS = 30;

const b64url = (v: Buffer | string) => Buffer.from(v).toString('base64url');

/** The `kid` of a key: the SHA-256 (hex) of its raw Ed25519 public key. */
export function keyIdOf(key: KeyObject): string {
  const jwk = createPublicKey(key).export({ format: 'jwk' }) as { x?: string };
  return createHash('sha256').update(Buffer.from(jwk.x ?? '', 'base64url')).digest('hex');
}

/** The assertion of [agentId] for [audience], signed with [key]. */
export function assertionOf(agentId: string, key: KeyObject, audience: string, nowMs: number): string {
  const now = Math.floor(nowMs / 1000);
  const header = b64url(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid: keyIdOf(key) }));
  const payload = b64url(JSON.stringify({ iss: agentId, sub: agentId, aud: audience, iat: now - IAT_BACKDATE_SECONDS, exp: now + ASSERTION_SECONDS, jti: randomUUID() }));
  const signature = sign(null, Buffer.from(`${header}.${payload}`), key);
  return `${header}.${payload}.${b64url(signature)}`;
}

/** Whether this run may act as an agent (the BREAKROCKS_* variables, a local agent, a profile of an operator or a delegated agent), its key not read yet. */
export function mayActAsAgent(ctx: Context, profile: Profile = ctx.profile()): boolean {
  return !!(ctx.env.BREAKROCKS_OPERATOR_ID?.trim() && ctx.env.BREAKROCKS_AGENT_ID?.trim() && ctx.env.BREAKROCKS_AGENT_KEY) || !!profile.localAgent || profile.kind === 'agent' || profile.kind === 'operator';
}

/**
 * Agent credentials beside a human (as the former backend's src/session.ts ensureSession): a profile holding a human
 * account, or a human's session on the server, is never signed into by an agent (PROFILE_HOLDS_HUMAN).
 */
export function refuseAgentIntoHuman(ctx: Context, profile: Profile = ctx.profile(), current: ApiSession | undefined = readApiSession(ctx)): void {
  if (profile.kind !== 'human' && (!current || current.method === 'agent')) return;
  const what = agentFromEnv(ctx.env) ? 'BREAKROCKS_OPERATOR_ID, BREAKROCKS_AGENT_ID and BREAKROCKS_AGENT_KEY are set' : 'This run acts as an agent';
  throw usageError('PROFILE_HOLDS_HUMAN', `${what}, but the profile "${ctx.profileName}" holds a human account${profile.kind === 'human' ? '' : ' (its session on the server)'}: use another profile (--profile <name>)`, { profile: ctx.profileName });
}

/** Whether this run acts as an agent with credentials of its own (a local agent, a profile of an agent, the BREAKROCKS_* variables). */
export function agentCredentials(ctx: Context): { agentId: string; operatorId: string; key: KeyObject } | undefined {
  const c = credentialsOf(ctx, ctx.profile());
  return c ? { agentId: c.kind === 'agent' ? c.agentId : c.operatorId, operatorId: c.operatorId, key: c.key } : undefined;
}

/** Signs the agent of this run in (RFC 7523) and keeps its session. */
export async function agentSignIn(ctx: Context, creds: { agentId: string; operatorId: string; key: KeyObject }): Promise<ApiSession> {
  const profile = ctx.profile();
  refuseAgentIntoHuman(ctx, profile);
  const env = profile.env as Environment;
  const route = { env, virtual: virtualCellOf(creds.agentId), first: physicalCell(profile.cell) };
  // The audience is the token endpoint of the cell called, on its domain, whatever host is reached: an assertion per try.
  const audience = (cell: string) => envValue(ctx, 'BREAKROCKS_TOKEN_ENDPOINT') || `https://${cell}.api.${API_SITES[env]}/oauth/token`;
  const answer = await callCell(ctx, route, (base, cell) => apiPost(ctx, base, '/oauth/token', { grant_type: JWT_BEARER, assertion: assertionOf(creds.agentId, creds.key, audience(cell), ctx.now()) }, { form: true }));
  if (answer.status !== 200) throw authRefusal(answer, 'The agent sign-in');
  const access = String(answer.json.access_token ?? '');
  const read = await callCell(ctx, { ...route, first: answer.cell }, (base) => apiPost(ctx, base, '/graphql', { query: '{ me { id card { handle } } }', variables: {} }, { token: access }));
  const me = graphqlData<{ me: { id: string; card: { handle: string } } }>(read).me;
  const session = sessionFromTokens(ctx, answer.json, { backend: 'api', env, cell: read.cell, accountId: me.id, handle: me.card.handle, method: 'agent', agentId: creds.agentId, signedInAt: new Date(ctx.now()).toISOString(), kind: 'agent' });
  return saveApiSession(ctx, session);
}
