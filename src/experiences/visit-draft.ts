// The visit draft (breakrocks.visit-draft/1): what a person's own AI writes when asked for a visit route (the prompt of
// `experiences visit prompt`), and what `experiences visit build` turns into a visit experience (visit/1). The AI names
// its stages only; each stage becomes a point of interest of the map through the places search of the platform, never
// by a guess: one match of the same name (or local name) within the area is found, a placeId the person chose among the
// matches is kept, anything else is listed for the person to choose (ambiguous) or to rename (not found). The texts of
// the draft (title, instruction, notes) pass as they are: the check of the experience document judges them.
import type { Json } from './contract.js';

export const DRAFT_FORMAT = 'breakrocks.visit-draft/1';
export const ORDER_MODES = ['FREE', 'SUGGESTED', 'STRICT'] as const;
/** A draft beyond this size is refused unread: its visit experience document weighs 16 KB at most. */
export const MAX_DRAFT_BYTES = 256 * 1024;
/** The places search answers 10 places at most a name. */
export const MATCHES_PER_NAME = 10;

export type DraftStage = { name: string; wikidata?: string; placeId?: string; key?: string; note?: Json; optional?: boolean; radiusMetres?: number };
export type VisitDraft = {
  name?: string; owner?: string; language?: string; bounds?: string; days: number; order: (typeof ORDER_MODES)[number];
  title: Json; instruction: Json; warnings?: string[]; stages: DraftStage[];
};
export type DraftProblem = { code: string; path: string; message: string };

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const TOP = ['format', 'name', 'owner', 'language', 'bounds', 'days', 'order', 'title', 'instruction', 'warnings', 'stages'];
const STAGE = ['name', 'wikidata', 'placeId', 'key', 'note', 'optional', 'radiusMetres'];
const WIKIDATA = /^Q[1-9][0-9]{0,11}$/;

/** The problems of a draft (each with its JSON pointer in the draft), or the draft. Closed: an unknown field is a problem. */
export function readDraft(value: unknown): { draft?: VisitDraft; problems: DraftProblem[] } {
  const problems: DraftProblem[] = [];
  const bad = (path: string, message: string) => problems.push({ code: 'VISIT_DRAFT_INVALID', path, message });
  if (!isObject(value)) return { problems: [{ code: 'VISIT_DRAFT_INVALID', path: '', message: 'a visit draft is one JSON object' }] };
  for (const k of Object.keys(value)) if (!TOP.includes(k)) bad(`/${k}`, `no field "${k}" in a visit draft (${TOP.join(', ')})`);
  if (value.format !== DRAFT_FORMAT) bad('/format', `must be "${DRAFT_FORMAT}"`);
  for (const k of ['name', 'owner', 'language', 'bounds'] as const) if (value[k] !== undefined && typeof value[k] !== 'string') bad(`/${k}`, 'must be a string');
  if (!Number.isInteger(value.days) || (value.days as number) < 1 || (value.days as number) > 30) bad('/days', 'the number of days, an integer from 1 to 30');
  if (value.order !== undefined && !(ORDER_MODES as readonly unknown[]).includes(value.order)) bad('/order', `one of ${ORDER_MODES.join(', ')}`);
  for (const k of ['title', 'instruction'] as const) if (!isObject(value[k])) bad(`/${k}`, 'a text in each language: { "en": "…", "fr": "…" }');
  if (value.warnings !== undefined && !(Array.isArray(value.warnings) && value.warnings.every((w) => typeof w === 'string'))) bad('/warnings', 'a list of experience warnings (PHYSICAL_EFFORT, RISKY_PLACE)');
  const stages = value.stages;
  if (!Array.isArray(stages) || stages.length < 1 || stages.length > 30) bad('/stages', 'a list of 1 to 30 stages');
  else stages.forEach((s, n) => {
    const at = `/stages/${n}`;
    if (!isObject(s)) { bad(at, 'a stage is an object with at least a "name"'); return; }
    for (const k of Object.keys(s)) if (!STAGE.includes(k)) bad(`${at}/${k}`, `no field "${k}" in a stage (${STAGE.join(', ')})`);
    if (typeof s.name !== 'string' || !s.name.trim() || s.name.length > 200) bad(`${at}/name`, 'the name of a point of interest as the map writes it, 1 to 200 characters');
    if (s.wikidata !== undefined && !(typeof s.wikidata === 'string' && WIKIDATA.test(s.wikidata))) bad(`${at}/wikidata`, 'a Wikidata item id: Q followed by digits (Q19675)');
    if (s.placeId !== undefined && !(typeof s.placeId === 'string' && s.placeId.length >= 1 && s.placeId.length <= 200)) bad(`${at}/placeId`, 'the id of a place the places search answered, as it was given');
    if (s.key !== undefined && !(typeof s.key === 'string' && /^[a-z][a-z0-9-]{0,29}$/.test(s.key))) bad(`${at}/key`, 'lowercase ASCII, a letter first, 30 characters at most');
    if (s.note !== undefined && !isObject(s.note)) bad(`${at}/note`, 'a text in each language: { "en": "…", "fr": "…" }');
    if (s.optional !== undefined && typeof s.optional !== 'boolean') bad(`${at}/optional`, 'true or false');
    if (s.radiusMetres !== undefined && !(Number.isInteger(s.radiusMetres) && (s.radiusMetres as number) >= 20 && (s.radiusMetres as number) <= 300)) bad(`${at}/radiusMetres`, 'an integer from 20 to 300');
  });
  if (problems.length) return { problems };
  const v = value as Json & { stages: Json[] };
  return {
    problems,
    draft: {
      ...(v.name ? { name: (v.name as string).trim() } : {}), ...(v.owner ? { owner: (v.owner as string).trim() } : {}),
      ...(v.language ? { language: (v.language as string).trim() } : {}), ...(v.bounds ? { bounds: v.bounds as string } : {}),
      days: v.days as number, order: (v.order as VisitDraft['order'] | undefined) ?? 'SUGGESTED', title: v.title as Json, instruction: v.instruction as Json,
      ...(v.warnings ? { warnings: v.warnings as string[] } : {}),
      stages: v.stages.map((s) => ({ ...(s as DraftStage), name: (s.name as string).trim() })),
    },
  };
}

/** A place as the places search answers it (PlaceMatch). */
export type PlaceMatch = { id?: string | null; name: string; localName?: string | null; kind?: string | null; address?: string | null; point: { lat: number; lon: number }; universes?: string[] };
export type Box = { south: number; west: number; north: number; east: number };
export type Candidate = { id: string; name: string; localName?: string; kind?: string; address?: string; point: { lat: number; lon: number } };
export type StageStatus = 'found' | 'chosen' | 'ambiguous' | 'not found';
export type Resolution = { stage: number; name: string; wikidata?: string; status: StageStatus; place?: Candidate; candidates?: Candidate[]; reason?: string };

/** A name compared as a person reads it: no accents, no case, no punctuation, single spaces. */
export const normalName = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The kinds of an open administrative boundary (contracts/map.md § The kinds of a boundary): never a point of interest. */
const BOUNDARY_KINDS = new Set(['administrative', 'boundary', 'country', 'state', 'region', 'province', 'county', 'district', 'city_district', 'municipality', 'city', 'town', 'village', 'hamlet', 'borough', 'suburb', 'quarter', 'neighbourhood', 'locality']);
export function isBoundary(kind: string | null | undefined): boolean {
  if (!kind) return false;
  const k = kind.toLowerCase();
  if (k === 'boundary:administrative') return true;
  return BOUNDARY_KINDS.has(k.startsWith('place:') ? k.slice('place:'.length) : k);
}
/** Within the box (a box across the antimeridian has its west east of its east). */
export const inBox = (p: { lat: number; lon: number }, b: Box) => p.lat >= b.south && p.lat <= b.north && (b.west <= b.east ? p.lon >= b.west && p.lon <= b.east : p.lon >= b.west || p.lon <= b.east);

const candidateOf = (p: PlaceMatch): Candidate => ({ id: p.id as string, name: p.name, ...(p.localName ? { localName: p.localName } : {}), ...(p.kind ? { kind: p.kind } : {}), ...(p.address ? { address: p.address } : {}), point: p.point });

/**
 * One stage against the answer of the places search for its name: the points of interest within the box only (the
 * search adds cities from elsewhere, and boundaries, which are no point of interest). A placeId given must be among
 * them; else exactly one of the same name (or local name) is found; several of that name, or only other names, are
 * ambiguous; none is not found. Nothing is ever picked for the person.
 */
export function resolveStage(index: number, stage: DraftStage, matches: PlaceMatch[], box: Box): Resolution {
  const base = { stage: index, name: stage.name, ...(stage.wikidata ? { wikidata: stage.wikidata } : {}) };
  const places = matches.filter((p) => p.id && !isBoundary(p.kind) && inBox(p.point, box)).slice(0, MATCHES_PER_NAME).map(candidateOf);
  if (stage.placeId) {
    const chosen = places.find((p) => p.id === stage.placeId);
    return chosen
      ? { ...base, status: 'chosen', place: chosen }
      : { ...base, status: 'not found', reason: `the place ${stage.placeId} is not among the places the map answers for "${stage.name}" within the area`, ...(places.length ? { candidates: places } : {}) };
  }
  const wanted = normalName(stage.name);
  const same = places.filter((p) => normalName(p.name) === wanted || (p.localName !== undefined && normalName(p.localName) === wanted));
  if (same.length === 1) return { ...base, status: 'found', place: same[0] };
  if (same.length > 1) return { ...base, status: 'ambiguous', candidates: same, reason: `${same.length} places of the map are named "${stage.name}" within the area` };
  if (places.length) return { ...base, status: 'ambiguous', candidates: places, reason: `no place of the map is named exactly "${stage.name}" within the area; ${places.length} come close` };
  return { ...base, status: 'not found', reason: `the map knows no point of interest "${stage.name}" within the area` };
}

/** An ASCII slug: lowercase letters, digits and "-", a letter first, [max] characters at most; "" when nothing is left. */
export function slug(text: string, max: number): string {
  const s = text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').slice(0, max).replace(/-+$/, '');
  return s;
}

/** The name of the experience when the draft has none: the slug of its English title ("visit" when nothing is left), never the name of a kind. */
export function experienceName(draft: VisitDraft): string {
  const en = typeof draft.title.en === 'string' ? draft.title.en : '';
  const s = slug(en, 50);
  return !s || s.length < 2 || s === 'event' || s === 'route' ? 'visit' : s;
}

/** The visit experience document (visit/1) of a draft whose every stage was resolved, in the order of the draft. */
export function visitDocument(draft: VisitDraft, resolutions: Resolution[], owner: string, name: string, format: string): Json {
  const used = new Set<string>();
  const stages = draft.stages.map((s, n) => {
    const place = resolutions[n].place!;
    const first = s.key ?? (slug(place.name, 30) || `stage-${n + 1}`);
    let key = first;
    // The base is cut before the suffix, never the suffix: a key of 29 or 30 characters taken twice stays unique.
    for (let i = 2; used.has(key); i++) key = `${first.slice(0, 30 - `-${i}`.length).replace(/-+$/, '')}-${i}`;
    used.add(key);
    return {
      key, name: place.name, placeId: place.id, point: place.point,
      ...(s.radiusMetres !== undefined ? { radiusMetres: s.radiusMetres } : {}), ...(s.optional ? { optional: true } : {}), ...(s.note ? { note: s.note } : {}),
    };
  });
  return {
    format, engine: { name: 'visit', version: 1 }, owner, name, title: draft.title, instruction: draft.instruction,
    ...(draft.warnings?.length ? { warnings: draft.warnings } : {}),
    visit: { stages, order: { mode: draft.order }, spanDays: draft.days },
  };
}
