// A lock file between the breakrocks processes of a folder: the renewal of a session, the payments of a profile.
import { closeSync, mkdirSync, openSync, rmSync, statSync, utimesSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Context } from './context.js';
import { networkError } from './errors.js';

/** A lock older than this is one its process left behind: taken over. */
export const LOCK_STALE_MS = 30_000;
const LOCK_STEP_MS = 100;

/** Takes the lock [file]; answers its release and what keeps it from looking stale. Waits for another holder (≤ [waitMs]), then [code] (exit 3). */
export async function lockFile(ctx: Context, file: string, waitMs: number, code: string, message: string): Promise<{ release: () => void; touch: () => void }> {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  for (let waited = 0; ; waited += LOCK_STEP_MS) {
    try {
      closeSync(openSync(file, 'wx', 0o600));
      return { release: () => rmSync(file, { force: true }), touch: () => { const t = new Date(); utimesSync(file, t, t); } };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      let age = 0;
      try { age = Date.now() - statSync(file).mtimeMs; } catch { continue; }
      if (age > LOCK_STALE_MS) { rmSync(file, { force: true }); continue; }
      if (waited >= waitMs) throw networkError(code, message);
      await ctx.io.sleep(LOCK_STEP_MS);
    }
  }
}
