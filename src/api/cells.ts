// Which host a request goes to (contracts/cells.md § Virtual cells, § The cell map, § Which cell to call). Two notions that
// never mix: the virtual cell, the code an id carries for ever, and the physical cell, the host that serves it now. The
// cell map tells the second from the first. This device keeps a copy of it (`cache/cells-<env>.json`), which may be old: it
// gives a first try, and the platform corrects it (WRONG_CELL). Nothing here is told to a person.
import type { Context } from '../context.js';
import { readJson, writePrivate, type Environment } from '../config.js';
import { asCliError, networkError } from '../errors.js';
import { apiRequest } from '../transport.js';
import { envValue } from '../former-names.js';
import { API_SITES, DEFAULT_CELL, apiBase } from './http.js';

/** The code an id carries: opaque, never shown, never a host nor a place. */
export type VirtualCell = string & { readonly __cell: 'virtual' };
/** A host of the platform (`<cell>.api.<site>`): never read from an id. */
export type PhysicalCell = string & { readonly __cell: 'physical' };

const CODE = 'eu|us|[bcdfghjkmnpqrstvwxz][bcdfghjkmnpqrstvwxz23456789]{3}';
const CODE_ONLY = new RegExp(`^(?:${CODE})$`);
const ID = new RegExp(`^(?:(${CODE})_[0-9a-f]{32}|[0-9a-f]{32}_(${CODE}))$`);
const IDS = new RegExp(`(?<![0-9a-zA-Z_])(?:(${CODE})_[0-9a-f]{32}|[0-9a-f]{32}_(${CODE}))(?![0-9a-zA-Z_])`, 'g');

/** [value] as a virtual cell code (a token's `cel`), or none. */
export const virtualCell = (value: unknown): VirtualCell | undefined => (typeof value === 'string' && CODE_ONLY.test(value) ? value as VirtualCell : undefined);
/** [value] as a physical cell (a field that names one, never the code of an id), or none. */
export const physicalCell = (value: unknown): PhysicalCell | undefined => (typeof value === 'string' && /^[a-z]{2}$/.test(value) ? value as PhysicalCell : undefined);
/** The virtual cell of [id], whichever side its code is on. */
export function virtualCellOf(id: string | undefined): VirtualCell | undefined {
  const m = id === undefined ? null : ID.exec(id);
  return (m?.[1] ?? m?.[2]) as VirtualCell | undefined;
}

/** The tries of one request answered WRONG_CELL, and how long one answered CELL_MOVING is sent again: then, a lost connection. */
export const MAX_WRONG_CELLS = 3;
export const MOVING_MS = 60_000;
/** The wait before trying again a cell that is late (its version is lower than the one held). */
const LATE_CELL_MS = 1000;
/** A newer map is read at a random moment within this: every client at once would be too many. */
export const MAP_SPREAD_MS = 6 * 3600_000;
/** The client configuration is not read again sooner than this. */
const CONFIG_MS = 6 * 60_000;
const READ_TIMEOUT_MS = 10_000;
const SCHEMA = 1;

type CellMap = { version: number; /** The address of the versions, without the file name. */ base: string; hosts: Record<string, string[]> };
type Correction = { cell: PhysicalCell; mapVersion: number };
/** What this device knows of an environment. */
type Known = {
  default?: PhysicalCell;
  map?: CellMap;
  corrections?: Record<string, Correction>;
  /** The highest version heard of above the one held, and when its file is read. */
  seen?: number;
  readAt?: number;
  /** When the client configuration was last read for want of a map. */
  configAt?: number;
  /** Why the last read failed (told by doctor). */
  failure?: { at: string; code: string };
};

const fileOf = (ctx: Context, env: Environment) => ctx.store.cacheFile(`cells-${env}.json`);
const isVersion = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 1;

function known(ctx: Context, env: Environment): Known {
  const v = readJson<Known>(fileOf(ctx, env));
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

/** Changes what is known (read again first: another process may have written it). A cache that cannot be written is told, and stops nothing. */
function learn(ctx: Context, env: Environment, change: (k: Known) => void): Known {
  const k = known(ctx, env);
  change(k);
  try { writePrivate(fileOf(ctx, env), `${JSON.stringify(k)}\n`); } catch (e) { ctx.progress(`The cache of the configuration folder cannot be written: ${(e as Error).message}`); }
  return k;
}

const correctionOf = (k: Known, code: VirtualCell): Correction | undefined => {
  const c = k.corrections?.[code];
  return c && c.mapVersion > (k.map?.version ?? 0) ? c : undefined;
};

function hostIn(k: Known, code: VirtualCell | undefined, first?: PhysicalCell): PhysicalCell {
  if (!code) return first ?? k.default ?? DEFAULT_CELL;
  const corrected = correctionOf(k, code);
  if (corrected) return corrected.cell;
  if (k.map) return physicalCell(Object.entries(k.map.hosts).find(([, codes]) => codes.includes(code))?.[0]) ?? k.default ?? DEFAULT_CELL;
  // No map: a two-letter code is also the name of its host.
  return physicalCell(code) ?? first ?? k.default ?? DEFAULT_CELL;
}

/** The physical cell that hosts [code] as far as this device knows, without any request ([first]: the one to try when nothing tells). */
export const knownHost = (ctx: Context, env: Environment, code: VirtualCell | undefined, first?: PhysicalCell): PhysicalCell => hostIn(known(ctx, env), code, first);
/** Why the last read of the map failed, if it did. */
export const mapFailure = (ctx: Context, env: Environment) => known(ctx, env).failure;

/** The address of the client configuration of [env] (BREAKROCKS_CELLS_URL replaces it). */
export const clientMapUrl = (ctx: Context, env: Environment) => ctx.env.BREAKROCKS_CELLS_URL?.trim() || `https://id.${API_SITES[env]}/client/cells.json`;

async function readFile(ctx: Context, url: string): Promise<Record<string, unknown>> {
  const res = await apiRequest(ctx, url, { method: 'GET', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
  if (!res.ok) throw networkError('CLIENT_CONFIG_UNAVAILABLE', `The client configuration answered ${res.status}`, {}, 'platform');
  const file = await res.json().catch(() => { throw networkError('CLIENT_CONFIG_INVALID', 'The client configuration is not JSON', {}, 'platform'); }) as Record<string, unknown> | null;
  if (typeof file?.schema === 'number' && file.schema > SCHEMA) throw networkError('CLIENT_CONFIG_UNSUPPORTED', 'This version of the CLI does not read this client configuration: update it (breakrocks update)');
  if (file?.schema !== SCHEMA) throw networkError('CLIENT_CONFIG_INVALID', 'The client configuration has no known schema', {}, 'platform');
  return file;
}

/** The client configuration of [env] (`client/cells.json`), its schema checked. */
export async function clientConfig(ctx: Context, env: Environment): Promise<Record<string, unknown>> {
  const file = await readFile(ctx, clientMapUrl(ctx, env));
  hear(ctx, env, (file.cellMap as { version?: unknown } | undefined)?.version);
  return file;
}

const invalidMap = () => networkError('CLIENT_CONFIG_INVALID', 'The cell map is not valid', {}, 'platform');

async function readMap(ctx: Context, env: Environment, base: string, version: number): Promise<CellMap> {
  const file = await readFile(ctx, `${base}/${version}.json`);
  const hosts = file.hosts as Record<string, unknown> | undefined;
  if (file.environment !== env || file.version !== version || !hosts || typeof hosts !== 'object') throw invalidMap();
  const seen = new Set<string>();
  for (const [cell, codes] of Object.entries(hosts)) {
    if (!physicalCell(cell) || !Array.isArray(codes)) throw invalidMap();
    for (const code of codes) { if (!virtualCell(code) || seen.has(code)) throw invalidMap(); seen.add(code); }
  }
  return { version, base, hosts: hosts as Record<string, string[]> };
}

/** Keeps [map] unless a higher one is held, and forgets what it makes useless. */
function keep(ctx: Context, env: Environment, map: CellMap): Known {
  return learn(ctx, env, (k) => {
    if (!k.map || map.version > k.map.version) k.map = map;
    const held = k.map.version;
    k.corrections = Object.fromEntries(Object.entries(k.corrections ?? {}).filter(([, c]) => c.mapVersion > held));
    if (k.seen !== undefined && k.seen > held) k.readAt = laterRead(ctx);
    else { delete k.seen; delete k.readAt; }
    delete k.failure;
  });
}

const laterRead = (ctx: Context) => ctx.now() + Math.floor(Math.random() * MAP_SPREAD_MS);

/** A version of the map heard of (a header, WRONG_CELL, the client configuration): read once, later; the moment drawn is kept. */
function hear(ctx: Context, env: Environment, version: unknown): void {
  const v = typeof version === 'string' && /^\d{1,15}$/.test(version) ? Number(version) : version;
  if (!isVersion(v)) return;
  const k = known(ctx, env);
  if (v <= Math.max(k.map?.version ?? 0, k.seen ?? 0)) return;
  learn(ctx, env, (n) => { n.seen = v; if (n.map) n.readAt ??= laterRead(ctx); });
}

/**
 * What is known, after the read of the map that is due: at once without any map (when [code] needs one, or one was heard
 * of), else at the moment drawn. A failed read stops nothing (the platform corrects): it is kept for doctor and tried again
 * later. The moment is moved before the read, so that no other process reads it too.
 */
async function upToDate(ctx: Context, env: Environment, code: VirtualCell | undefined): Promise<Known> {
  const k = known(ctx, env);
  const now = ctx.now();
  if (envValue(ctx, 'BREAKROCKS_CELL_URL')) return k; // One host, whatever the map says.
  try {
    if (k.map) {
      if (k.seen === undefined || k.readAt === undefined || now < k.readAt) return k;
      learn(ctx, env, (n) => { n.readAt = laterRead(ctx); });
      return keep(ctx, env, await readMap(ctx, env, k.map.base, k.seen));
    }
    if (k.seen === undefined && !(code && !physicalCell(code) && !correctionOf(k, code))) return k;
    if (k.configAt !== undefined && now >= k.configAt && now - k.configAt < CONFIG_MS) return k;
    learn(ctx, env, (n) => { n.configAt = now; });
    const config = await clientConfig(ctx, env);
    const pointer = config.cellMap as { version?: unknown; url?: unknown } | undefined;
    learn(ctx, env, (n) => { const d = physicalCell(config.default); if (d) n.default = d; delete n.failure; });
    if (pointer === undefined) return known(ctx, env);
    const { version, url } = pointer ?? {};
    if (!isVersion(version) || typeof url !== 'string' || !URL.canParse(url) || new URL(url).protocol !== 'https:' || !url.endsWith(`/${version}.json`)) throw invalidMap();
    return keep(ctx, env, await readMap(ctx, env, url.slice(0, -`/${version}.json`.length), version));
  } catch (error) {
    const { code: reason } = asCliError(error);
    return learn(ctx, env, (n) => { n.failure = { at: new Date(now).toISOString(), code: reason }; });
  }
}

/** An answer of the platform, whatever its route. */
export type CellAnswer = { status: number; json: Record<string, unknown>; headers?: Headers };
type CellRefusal = { wrong: { cell: PhysicalCell; mapVersion: number; /** The one it speaks of (absent before specs v219.1.0). */ virtual?: VirtualCell } } | { movingSeconds: number };

/**
 * What an answer says of the cells, for this file to act on: GraphQL errors, `{ error, errorInfo }` of `/auth/*` and
 * `/oauth/*`, `{ error: { code } }` of `/v1/*`, never the status alone. A WRONG_CELL without its version is another refusal
 * (a target that only a cell pass reaches): left to the caller, as any refusal.
 */
function cellRefusalOf(answer: CellAnswer): CellRefusal | undefined {
  type Fields = { code?: unknown; reason?: unknown; errorInfo?: unknown; partial?: boolean };
  const j = answer.json as { data?: unknown; error?: unknown; error_description?: unknown; code?: unknown; reason?: unknown; errorInfo?: unknown; errors?: { extensions?: Fields }[] };
  const e = j.errors?.[0]?.extensions;
  if (e?.partial === true && j.data) return undefined; // Its data stands.
  const nested = j.error && typeof j.error === 'object' ? j.error as Fields : undefined;
  const names = [e?.reason, e?.code, nested?.reason, nested?.code, j.error, j.error_description, j.reason, j.code];
  let info = e?.errorInfo ?? nested?.errorInfo ?? j.errorInfo;
  // best-effort: an errorInfo that is no JSON names no cell; the refusal itself is told.
  if (typeof info === 'string') { try { info = JSON.parse(info); } catch { info = undefined; } }
  const facts = (info && typeof info === 'object' ? info : {}) as Record<string, unknown>;
  const named = physicalCell(facts.cell);
  if (names.includes('WRONG_CELL')) return named && isVersion(facts.mapVersion) ? { wrong: { cell: named, mapVersion: facts.mapVersion, virtual: virtualCell(facts.virtualCell) } } : undefined;
  if (names.includes('CELL_MOVING')) {
    const seconds = Number(facts.retryAfterSeconds ?? answer.headers?.get('retry-after') ?? 1);
    return { movingSeconds: Number.isFinite(seconds) ? Math.max(1, seconds) : 1 };
  }
  return undefined;
}

export type CellRoute = {
  env: Environment;
  /** The virtual cell the request speaks for (its account's). */
  virtual?: VirtualCell;
  /** The physical cell to try when nothing tells the host of [virtual]. */
  first?: PhysicalCell;
  /** What a GraphQL request aims at beside its account ([targetsOf]). */
  targets?: Targets;
  /** Called before each new try (a lock kept alive). */
  onRetry?: () => void;
};
type Targets = { cells: VirtualCell[]; named: boolean };

/** The virtual cells of the ids of a request, and whether it names something by its address (whose virtual cell is not known here). */
export function targetsOf(query: string, variables: Record<string, unknown>): Targets {
  const text = `${query}\n${JSON.stringify(variables)}`;
  return { cells: [...new Set([...text.matchAll(IDS)].map((m) => (m[1] ?? m[2]) as VirtualCell))], named: /[%@]\p{L}/u.test(text) };
}

const lost = () => networkError('NETWORK_ERROR', 'No answer from the platform: try again in a moment', {}, 'platform');

/**
 * Sends a request to the physical cell that serves it. [send] makes it for the cell given, the ids it carries the same at
 * each try (so nothing is made twice). WRONG_CELL is followed and remembered until a map as recent; a cell later than this
 * device is tried again after a second; CELL_MOVING is sent again for a minute. Beyond, a lost connection (exit 3).
 */
export async function callCell<A extends CellAnswer>(ctx: Context, route: CellRoute, send: (base: string, cell: PhysicalCell) => Promise<A>): Promise<A & { cell: PhysicalCell }> {
  const { env, virtual, first } = route;
  let cell = hostIn(await upToDate(ctx, env, virtual), virtual, first);
  let wrong = 0;
  let movingSince: number | undefined;
  for (;;) {
    const answer = await send(apiBase(ctx, env, cell), cell);
    hear(ctx, env, answer.headers?.get('x-cell-map-version'));
    const refusal = cellRefusalOf(answer);
    if (!refusal) return { ...answer, cell };
    if ('movingSeconds' in refusal) {
      movingSince ??= ctx.now();
      const wait = refusal.movingSeconds * 1000;
      if (ctx.now() + wait - movingSince > MOVING_MS) throw lost();
      await ctx.io.sleep(wait);
    } else {
      if (++wrong >= MAX_WRONG_CELLS) throw lost();
      const { cell: named, mapVersion, virtual: stated } = refusal.wrong;
      const k = known(ctx, env);
      // The virtual cell the answer names; without one, the one this device believed there, when there is only one.
      const codes = stated ? [stated] : [...new Set([...(virtual ? [virtual] : []), ...(route.targets?.cells ?? [])])];
      const believed = codes.filter((c) => hostIn(k, c, first) === cell);
      const elsewhere = codes.some((c) => hostIn(k, c, first) === named);
      const subject = stated ?? (!elsewhere && !route.targets?.named && believed.length === 1 ? believed[0] : undefined);
      const ours = Math.max(k.map?.version ?? 0, ...codes.map((c) => correctionOf(k, c)?.mapVersion ?? 0));
      if (mapVersion < ours) {
        await ctx.io.sleep(LATE_CELL_MS);
        cell = subject ? hostIn(k, subject, first) : elsewhere ? named : cell;
      } else {
        if (subject) learn(ctx, env, (n) => { n.corrections = { ...n.corrections, [subject]: { cell: named, mapVersion } }; });
        hear(ctx, env, mapVersion);
        cell = named;
      }
    }
    route.onRetry?.();
  }
}
