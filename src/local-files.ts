// The local files a command reads or writes (a text given as "@path", --file, --out, an image, a key, a folder). At a
// terminal: the path as given, from the working directory. In the MCP server (an agent calls the tools): only inside the
// work folder the operator gave the server (breakrocks mcp --work-dir <folder>, or BREAKROCKS_MCP_WORK_DIR), never in
// the configuration folder of the CLI (its sessions, keys and payments), every link followed before the check; without
// a work folder, no local file at all.
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { legacyConfigDir } from './config.js';
import type { Context } from './context.js';
import { cliRefusal, usageError } from './errors.js';

/** The variable of the work folder of the MCP server, when `breakrocks mcp --work-dir` is not given. */
export const MCP_WORK_DIR_VARIABLE = 'BREAKROCKS_MCP_WORK_DIR';

/** Whether [path] is [folder] or inside it (both real paths). */
export const isInside = (folder: string, path: string) => {
  const r = relative(folder, path);
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
};

/**
 * The real path of [path]: its links followed for the part that exists, the rest (a file to write) kept as given. A link
 * that leads nowhere is refused: writing through it would create its target, wherever it is.
 */
export function realPathOf(path: string): string {
  const rest: string[] = [];
  let current = resolve(path);
  for (;;) {
    try { return join(realpathSync(current), ...[...rest].reverse()); } catch {
      let link = false;
      // best-effort: nothing at this path; the missing file is told by what opens it.
      try { link = lstatSync(current).isSymbolicLink(); } catch { link = false; }
      if (link) throw cliRefusal('LOCAL_FILE_NOT_ALLOWED', `${path}: a link that leads nowhere`, { path });
      const parent = dirname(current);
      if (parent === current) return resolve(path);
      rest.push(basename(current));
      current = parent;
    }
  }
}

/** The folders no MCP tool ever reads nor writes: the configuration folder of the CLI and the former one. */
function privateFolders(ctx: Context): string[] {
  return [ctx.store.dir, legacyConfigDir(ctx.env)].map((d) => realPathOf(d));
}

/**
 * The work folder of the MCP server, checked when it starts: [given] (--work-dir) or BREAKROCKS_MCP_WORK_DIR, an existing
 * folder outside the configuration folder; undefined when none is given (the tools then use no local file).
 */
export function mcpWorkDirOf(ctx: Context, given: string | undefined): string | undefined {
  const value = given?.trim() || ctx.env[MCP_WORK_DIR_VARIABLE]?.trim();
  if (!value) return undefined;
  const full = resolve(ctx.io.cwd, value);
  let real: string;
  try { real = realpathSync(full); } catch { throw usageError('FILE_NOT_FOUND', `The work folder ${value} does not exist`, { path: value }); }
  if (!statSync(real).isDirectory()) throw usageError('INVALID_INPUT', `The work folder ${value} is not a folder`, { path: value });
  for (const folder of privateFolders(ctx)) {
    if (isInside(folder, real)) throw usageError('INVALID_INPUT', `The work folder ${value} is in the configuration folder of the CLI: choose another one`, { path: value });
  }
  return real;
}

/**
 * The full path of a local file or folder [given] by a command, to read or to write. At a terminal: [given] from the
 * working directory, unchanged. In the MCP server: its real path (links followed), refused with LOCAL_FILE_NOT_ALLOWED
 * outside the work folder, in the configuration folder of the CLI, or when the server has no work folder.
 */
export function localPath(ctx: Context, given: string): string {
  const mcp = ctx.io.mcp;
  if (!mcp) return resolve(ctx.io.cwd, given);
  if (!mcp.workDir) throw cliRefusal('LOCAL_FILE_NOT_ALLOWED', `${given}: the MCP tools read and write no local file unless the server has a work folder (breakrocks mcp --work-dir <folder>, or ${MCP_WORK_DIR_VARIABLE})`, { path: given });
  const root = realPathOf(mcp.workDir);
  const real = realPathOf(resolve(root, given));
  if (!isInside(root, real)) throw cliRefusal('LOCAL_FILE_NOT_ALLOWED', `${given}: outside the work folder of the MCP server (${root})`, { path: given, workDir: root });
  if (privateFolders(ctx).some((folder) => isInside(folder, real))) throw cliRefusal('LOCAL_FILE_NOT_ALLOWED', `${given}: in the configuration folder of the CLI, never read nor written by an MCP tool`, { path: given });
  return real;
}
