// The backend: the API of the server (its own OAuth endpoints and GraphQL runtime per cell) is the only one since the
// former backend ("legacy": Cognito, AppSync API v2, the agents host) was retired on 2026-11-28. --backend api and
// BREAKROCKS_BACKEND=api are taken (and useless: scripts and pages that name a backend keep working), the former name of
// the API too (deprecated, src/former-names.ts); legacy is refused.
import type { Context } from './context.js';
import { usageError } from './errors.js';
import { isFormerBackend } from './former-names.js';

/** A backend named by a person ([where]: the option or the variable): api, else BACKEND_REMOVED (exit 2). */
export function checkBackend(ctx: Context, value: string, where: string): 'api' {
  const v = value.trim().toLowerCase();
  if (v === 'api' || isFormerBackend(ctx, v, where)) return 'api';
  throw usageError('BACKEND_REMOVED', `${where}: the former backend (legacy) was retired; the API is the only backend (${where} can be left out), not "${value}"`, { backend: value });
}
