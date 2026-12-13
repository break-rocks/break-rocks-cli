// The names this CLI used before 0.66.0, when the server and its API went by a release code name: the environment
// variables, the value of --backend, the files of the sessions folder and the keychain entry of the tokens. They are still
// read so that existing setups keep working, each with a one-line deprecation warning on stderr (once per run), until the
// next major version, when this module goes. It is the only file of the repository that spells those names
// (scripts/public-text-allowlist.txt); everything else uses the current ones.
import { existsSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Context } from './context.js';
import { readJson, writePrivate } from './config.js';
import type { Keychain } from './keychain.js';

/** The environment variables renamed in 0.66.0: the current name, then the former one. */
export const RENAMED_ENV = {
  BREAKROCKS_CELL_URL: 'BREAKROCKS_SULFUR_URL',
  BREAKROCKS_TOKEN_ENDPOINT: 'BREAKROCKS_SULFUR_TOKEN_ENDPOINT',
  BREAKROCKS_API_AUDIENCE: 'BREAKROCKS_SULFUR_AUDIENCE',
} as const;
export type RenamedEnv = keyof typeof RENAMED_ENV;

/** The former value of --backend and BREAKROCKS_BACKEND (the current one is "api"). */
export const FORMER_BACKEND = 'sulfur';

/** The files of the sessions folder renamed in 0.66.0, by their suffix: the current one, then the former one. */
export const RENAMED_SESSION_FILES = [
  ['.session.json', '.sulfur.json'],
  ['.sign-in-pending.json', '.sulfur-pending.json'],
  ['.email-change.json', '.sulfur-email-change.json'],
] as const;

/** The prefix of the keychain entry of a profile's tokens: the current one, then the former one. */
const KEYCHAIN_PREFIX = ['session:', 'sulfur:'] as const;

const UNTIL = 'still read until the next major version';
const warned = new WeakMap<object, Set<string>>();

/** Writes [text] on stderr once per run (per [ctx]'s streams; never with --quiet). */
export function warnDeprecated(ctx: Context, text: string): void {
  const seen = warned.get(ctx.io) ?? new Set<string>();
  warned.set(ctx.io, seen);
  if (seen.has(text)) return;
  seen.add(text);
  ctx.notice(`warning: ${text}`);
}

/** The value of the variable [name], else the value of its former name (deprecated: a warning). */
export function envValue(ctx: Context, name: RenamedEnv): string | undefined {
  const value = ctx.env[name]?.trim();
  if (value) return value;
  const former = RENAMED_ENV[name];
  const old = ctx.env[former]?.trim();
  if (!old) return undefined;
  warnDeprecated(ctx, `${former} is deprecated, use ${name} (${UNTIL})`);
  return old;
}

/** Whether [value] (trimmed, lower case) is the former name of the backend; warns when it is ([where]: the option or the variable). */
export function isFormerBackend(ctx: Context, value: string, where: string): boolean {
  if (value !== FORMER_BACKEND) return false;
  warnDeprecated(ctx, `${where} ${FORMER_BACKEND} is deprecated, use ${where === '--backend' ? '--backend api' : `${where}=api`} or leave it out: the API is the only backend (${UNTIL})`);
  return true;
}

/**
 * The file [path] of the sessions folder, its former name moved to it first when only that one is there (deprecated: a
 * warning). Answers [path].
 */
export function currentSessionFile(ctx: Context, path: string): string {
  const former = formerSessionFile(path);
  if (former === path || existsSync(path) || !existsSync(former)) return path;
  renameSync(former, path);
  warnDeprecated(ctx, `moved sessions/${basename(former)} to sessions/${basename(path)}: the former file name is deprecated (${UNTIL})`);
  return path;
}

/**
 * The session file [path] of a profile, a session saved under its former names moved to the current ones first: its file,
 * its backend value, and its keychain entry ([account], the current name of the entry). Answers [path].
 */
export function currentSessionMeta(ctx: Context, path: string, account: string, keychainOf: () => Keychain): string {
  if (existsSync(path)) return path;
  currentSessionFile(ctx, path);
  const meta = readJson<Record<string, unknown>>(path);
  if (!meta || meta.backend !== FORMER_BACKEND) return path;
  meta.backend = 'api';
  if (meta.storage === 'keychain' && account.startsWith(KEYCHAIN_PREFIX[0])) {
    const keychain = keychainOf();
    const formerAccount = formerKeychainAccount(account);
    const secrets = keychain.get(formerAccount);
    if (secrets === undefined || !keychain.set(account, secrets)) {
      // The tokens cannot be moved: the session is gone (sign in again), as when its entry is missing.
      rmSync(path, { force: true });
      return path;
    }
    keychain.delete(formerAccount);
  }
  writePrivate(path, `${JSON.stringify(meta, null, 2)}\n`);
  return path;
}

/** The former name of the file [path] of the sessions folder ([path] itself when it was not renamed). */
export function formerSessionFile(path: string): string {
  const name = basename(path);
  const renamed = RENAMED_SESSION_FILES.find(([current]) => name.endsWith(current));
  return renamed ? join(dirname(path), name.slice(0, -renamed[0].length) + renamed[1]) : path;
}

/** The former name of the keychain entry [account] of a profile's tokens. */
export const formerKeychainAccount = (account: string) => KEYCHAIN_PREFIX[1] + account.slice(KEYCHAIN_PREFIX[0].length);
