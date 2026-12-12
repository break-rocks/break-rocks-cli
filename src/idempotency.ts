// The idempotency key of a payment (gems send, gems topup, gems limit): given with --idempotency-key, else derived
// from the intention (the command, its arguments, the profile and the account) and remembered in the configuration
// folder (cache/idempotency.json, for the user alone) for IDEMPOTENCY_WINDOW_MS. A run again of the same command
// after an answer that never came (a network failure, exit 3) sends the same key, so the platform makes the payment
// once; once the platform answered (done or refused), the key is forgotten and the next identical command is a new
// payment.
import { createHash } from 'node:crypto';
import { writePrivate, readJson } from './config.js';
import type { Context } from './context.js';
import { CliError, EXIT } from './errors.js';
import { uuidv7 } from './ids.js';
import { readSulfurSession } from './sulfur/session.js';

/** How long an unfinished payment keeps its key: a run again within it sends the same key. */
export const IDEMPOTENCY_WINDOW_MS = 24 * 3600 * 1000;
/** An idempotency key: a UUID. */
export const IDEMPOTENCY_KEY_PATTERN = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
export const IDEMPOTENCY_KEY_HELP = 'The idempotency key of the payment (a UUID): sent again, it is made once. By default one derived from the command, its arguments and the account, kept 24 hours while the payment has no answer (a network failure): the same command run again within 24 hours sends the same key';

type Entry = { key: string; at: number };
type Store = Record<string, Entry>;

const fileOf = (ctx: Context) => ctx.store.cacheFile('idempotency.json');

/** The canonical JSON of [value]: the keys of its objects sorted, the undefined left out. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().filter((k) => (value as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** The intention of a payment: the command, its arguments, the profile, its environment and the account signed in. */
export function intentionOf(ctx: Context, command: string, args: Record<string, unknown>): string {
  let account = '';
  try { account = readSulfurSession(ctx)?.accountId ?? ''; } catch { account = ''; }
  let env = '';
  try { env = ctx.profile().env; } catch { env = ''; }
  return createHash('sha256').update(canonical({ command, args, profile: ctx.profileName, env, account })).digest('hex');
}

function read(ctx: Context): Store {
  const now = ctx.now();
  const store = readJson<Store>(fileOf(ctx));
  const kept: Store = {};
  if (store && typeof store === 'object') for (const [k, e] of Object.entries(store)) if (e && typeof e.key === 'string' && typeof e.at === 'number' && now - e.at < IDEMPOTENCY_WINDOW_MS && e.at <= now) kept[k] = e;
  return kept;
}
const write = (ctx: Context, store: Store) => writePrivate(fileOf(ctx), `${JSON.stringify(store)}\n`);

/**
 * Runs [send] with the idempotency key of the payment: [given] (--idempotency-key), else the one remembered for the same
 * intention within the window, else a new one remembered until the platform answers. The key is told on stderr.
 */
export async function withIdempotencyKey<T>(ctx: Context, command: string, args: Record<string, unknown>, given: string | undefined, send: (key: string) => Promise<T>): Promise<T> {
  if (given) {
    ctx.notice(`Idempotency key: ${given}`);
    return send(given);
  }
  const intention = intentionOf(ctx, command, args);
  const store = read(ctx);
  const remembered = store[intention];
  const key = remembered?.key ?? uuidv7(ctx.now());
  if (remembered) ctx.notice(`Idempotency key: ${key} (the same as the unfinished attempt of ${new Date(remembered.at).toISOString()}: the platform makes this payment once)`);
  else {
    store[intention] = { key, at: ctx.now() };
    write(ctx, store);
    ctx.notice(`Idempotency key: ${key} (run the same command again within 24 hours if no answer came: it is sent again)`);
  }
  const forget = () => { const now = read(ctx); delete now[intention]; write(ctx, now); };
  try {
    const result = await send(key);
    forget();
    return result;
  } catch (error) {
    // No answer (a network failure, a session to open again): the payment may be made; the key is kept for a run again.
    if (!(error instanceof CliError && error.exit === EXIT.NETWORK)) forget();
    throw error;
  }
}
