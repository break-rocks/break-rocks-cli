// Visit routes written by the person's own AI: experiences visit build (each stage of a visit draft found on the map by
// the places search, never guessed; then the check and the import of experiences import, a dry run unless --yes) and
// experiences visit prompt (offline, in English or French). Against a scripted API.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Context, NO_FLAGS } from '../src/context.js';
import { normalName, readDraft, resolveStage, slug, visitDocument } from '../src/experiences/visit-draft.js';
import { harness, last, apiSession, apiError } from './helpers.js';

type Call = { field: string; variables: Record<string, unknown>; query: string };
type Refusal = { error: { code: string; info?: unknown } };

/** A fake API: [answers] by field (a function gets the variables; { error } refuses), as a human or a delegated agent. */
function fake(answers: Record<string, unknown>, as: 'human' | 'agent' = 'human') {
  const calls: Call[] = [];
  const h = harness({
    env: { BREAKROCKS_CELL_URL: 'https://api.test' },
    fetch: async (_url, init) => {
      const { query, variables } = JSON.parse(String(init!.body));
      const field = /\{\s*(\w+)/.exec(query.replace(/^[^{]*/, ''))![1];
      calls.push({ field, variables, query });
      const raw = answers[field];
      const answer = typeof raw === 'function' ? raw(variables) : raw ?? null;
      const error = (answer as Refusal | null)?.error;
      if (error) return Response.json({ data: { [field]: null }, errors: [apiError({ errorType: error.code, message: '', ...(error.info ? { errorInfo: error.info } : {}) })] });
      return Response.json({ data: { [field]: answer } });
    },
  });
  const ctx = new Context(h.io, NO_FLAGS);
  if (as === 'human') {
    ctx.saveProfile({ env: 'dev', kind: 'human', accountId: 'eu-alice' });
    apiSession(ctx.io, 'human', { accountId: 'eu-alice', env: ctx.profile().env });
  } else {
    apiSession(ctx.io, 'agent', { env: ctx.profile().env });
  }
  const write = (name: string, value: unknown) => { const path = join(h.dir, name); mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value)); return path; };
  return { h, calls, write };
}

const LISBON = '38.70,-9.15,38.73,-9.12';
/** The places of the map in the fake, by the name searched. */
const MAP: Record<string, unknown[]> = {
  'Sé de Lisboa': [
    { id: 'overture:se', name: 'Sé de Lisboa', localName: null, kind: 'amenity:place_of_worship', address: 'Largo da Sé', point: { lat: 38.7097, lon: -9.1335 }, universes: [] },
    { id: 'overture:se-bus', name: 'Sé (bus stop)', localName: null, kind: 'highway:bus_stop', address: null, point: { lat: 38.7099, lon: -9.1337 }, universes: [] },
  ],
  'Miradouro de Santa Luzia': [{ id: 'overture:luzia', name: 'Miradouro de Santa Luzia', localName: null, kind: 'tourism:viewpoint', address: null, point: { lat: 38.7118, lon: -9.1301 }, universes: [] }],
  // Found by its local name, accents and case aside.
  'castelo de sao jorge': [{ id: 'overture:castle', name: 'São Jorge Castle', localName: 'Castelo de São Jorge', kind: 'historic:castle', address: null, point: { lat: 38.7139, lon: -9.1335 }, universes: ['%lisboa'] }],
  // Two places of the same name.
  'Miradouro da Graça': [
    { id: 'overture:graca-1', name: 'Miradouro da Graça', kind: 'tourism:viewpoint', point: { lat: 38.7163, lon: -9.1313 }, universes: [] },
    { id: 'overture:graca-2', name: 'Miradouro da Graça', kind: 'amenity:cafe', point: { lat: 38.7162, lon: -9.1312 }, universes: [] },
  ],
  // Only a close name.
  'Fado museum': [{ id: 'overture:fado', name: 'Museu do Fado', kind: 'tourism:museum', point: { lat: 38.711, lon: -9.1265 }, universes: [] }],
  // A boundary and a city from elsewhere: no point of interest within the area.
  'Alfama': [
    { id: 'R123', name: 'Alfama', kind: 'boundary:administrative', point: { lat: 38.7115, lon: -9.13 }, universes: [] },
    { id: 'overture:alfama-nj', name: 'Alfama', kind: 'tourism:attraction', point: { lat: 40.7, lon: -74.0 }, universes: [] },
  ],
};
const places = (v: { q: string }) => MAP[v.q] ?? [];

const draft = (over: Record<string, unknown> = {}, stages: Record<string, unknown>[] = [
  { name: 'Sé de Lisboa', wikidata: 'Q1141006', note: { fr: 'Cherchez la rosace.', en: 'Look for the rose window.' } },
  { name: 'Miradouro de Santa Luzia', radiusMetres: 40 },
  { name: 'castelo de sao jorge', optional: true },
]) => ({
  format: 'breakrocks.visit-draft/1', language: 'fr', bounds: LISBON, days: 1,
  title: { fr: "L'Alfama vue d'en haut", en: 'Alfama from above' }, instruction: { fr: 'Deux heures de belvédères.', en: 'Two hours of viewpoints.' },
  warnings: ['PHYSICAL_EFFORT'], stages, ...over,
});

const ID = 'eu-0199f3c2-8a00-7c3a-9d2f-0a1b2c3d4e60';
const created = { id: ID, address: '@alice*alfama-from-above', name: 'alfama-from-above', ownerAccount: { id: 'eu-alice', handle: 'alice' }, title: 'Alfama from above', version: '1.0', engine: { name: 'VISIT', version: 1 }, visibility: 'PRIVATE', check: null, automated: false, via: null };
const platform = (over: Record<string, unknown> = {}) => ({ places, me: { card: { handle: 'alice' } }, checkExperience: [], createExperience: created, ...over });

type Build = { result: string; resolved: number; total: number; stages: { status: string; place?: { id: string }; candidates?: { id: string }[]; reason?: string; wikidata?: string }[]; document?: { owner: string; name: string; visit: { stages: Record<string, unknown>[]; order: unknown; spanDays: number } }; problems?: { code: string; path: string }[]; draftProblems?: { path: string }[]; experience?: { result: string; visibility: string } };

describe('experiences visit build', () => {
  it('finds every stage on the map and, without --yes, checks the visit experience and creates nothing (a dry run)', async () => {
    const { h, calls, write } = fake(platform());
    write('lisbon.json', draft());
    expect(await h.run('experiences', 'visit', 'build', 'lisbon.json', '--json')).toBe(0);
    const r = last<Build>(h);
    expect(r).toMatchObject({ result: 'checked', resolved: 3, total: 3, experience: { result: 'checked', visibility: 'PRIVATE' } });
    expect(r.stages.map((s) => [s.status, s.place?.id])).toEqual([['found', 'overture:se'], ['found', 'overture:luzia'], ['found', 'overture:castle']]);
    expect(r.stages[0].wikidata).toBe('Q1141006');
    // One search a stage, in the language of the draft, 10 at most, within its box; then the check; nothing written.
    expect(calls.map((c) => c.field)).toEqual(['places', 'places', 'places', 'me', 'checkExperience']);
    expect(calls[0].variables).toEqual({ q: 'Sé de Lisboa', b: { south: 38.7, west: -9.15, north: 38.73, east: -9.12 }, l: 'fr', n: 10 });
    // The names, ids and points are the map's; the notes, the optional flag and the radius the draft's.
    expect(r.document).toMatchObject({ owner: '@alice', name: 'alfama-from-above', visit: { order: { mode: 'SUGGESTED' }, spanDays: 1 } });
    expect(r.document!.visit.stages).toEqual([
      { key: 'se-de-lisboa', name: 'Sé de Lisboa', placeId: 'overture:se', point: { lat: 38.7097, lon: -9.1335 }, note: { en: 'Look for the rose window.', fr: 'Cherchez la rosace.' } },
      { key: 'miradouro-de-santa-luzia', name: 'Miradouro de Santa Luzia', placeId: 'overture:luzia', point: { lat: 38.7118, lon: -9.1301 }, radiusMetres: 40 },
      { key: 'sao-jorge-castle', name: 'São Jorge Castle', placeId: 'overture:castle', point: { lat: 38.7139, lon: -9.1335 }, optional: true },
    ]);
    const sent = JSON.parse(String(calls.at(-1)!.variables.d));
    expect(sent).toMatchObject({ format: 'breakrocks.experience/4', engine: { name: 'visit', version: 1 }, owner: '@alice' });
    expect(await h.run('experiences', 'visit', 'build', 'lisbon.json')).toBe(0);
    expect(h.lines.join('\n')).toMatch(/Dry run: nothing created\. Run it again with --yes/);
  });

  it('with --yes, creates it once, PRIVATE, and never publishes it', async () => {
    const { h, calls, write } = fake(platform());
    write('lisbon.json', draft());
    expect(await h.run('experiences', 'visit', 'build', 'lisbon.json', '--yes', '--request-id', '0199f3c2-8a00-7c3a-9d2f-0a1b2c3d4e70', '--out', 'lisbon.visit.json')).toBe(0);
    expect(calls.map((c) => c.field)).toEqual(['places', 'places', 'places', 'me', 'createExperience']);
    const create = calls.at(-1)!;
    expect(create.variables.r).toBe('0199f3c2-8a00-7c3a-9d2f-0a1b2c3d4e70');
    // The document written is the one sent.
    expect(JSON.parse(readFileSync(join(h.dir, 'lisbon.visit.json'), 'utf8'))).toEqual(JSON.parse(String(create.variables.d)));
    expect(calls.some((c) => c.field === 'publishExperience')).toBe(false);
    const text = h.lines.join('\n');
    expect(text).toContain(`created @alice*alfama-from-above [${ID}], version 1.0, PRIVATE`);
    expect(text).toMatch(/publishing it stays your own gesture/);
  });

  it('lists ambiguous stages with their placeId for the person to choose, and checks nor creates anything', async () => {
    const { h, calls, write } = fake(platform());
    write('d.json', draft({}, [{ name: 'Miradouro da Graça' }, { name: 'Fado museum' }, { name: 'Sé de Lisboa' }]));
    expect(await h.run('experiences', 'visit', 'build', 'd.json', '--yes', '--json')).toBe(1);
    const r = last<Build>(h);
    expect(r).toMatchObject({ result: 'unresolved', resolved: 1, total: 3 });
    expect(r.stages[0]).toMatchObject({ status: 'ambiguous', reason: expect.stringMatching(/2 places of the map are named/) });
    expect(r.stages[0].candidates!.map((c) => c.id)).toEqual(['overture:graca-1', 'overture:graca-2']);
    // A close name is never taken for the stage.
    expect(r.stages[1]).toMatchObject({ status: 'ambiguous', candidates: [{ id: 'overture:fado', name: 'Museu do Fado' }] });
    expect(r.document).toBeUndefined();
    expect(calls.map((c) => c.field)).toEqual(['places', 'places', 'places']);
    expect(await h.run('experiences', 'visit', 'build', 'd.json')).toBe(1);
    expect(h.lines.join('\n')).toMatch(/set "placeId" in this stage of the draft to one of:\n {5}- Miradouro da Graça, tourism:viewpoint {2}placeId "overture:graca-1"/);
  });

  it('keeps a placeId chosen among the answers of the map, and refuses one the map does not answer for that name', async () => {
    const { h, write } = fake(platform());
    write('d.json', draft({}, [{ name: 'Miradouro da Graça', placeId: 'overture:graca-1' }, { name: 'Fado museum', placeId: 'overture:fado' }]));
    expect(await h.run('experiences', 'visit', 'build', 'd.json', '--json')).toBe(0);
    expect(last<Build>(h).stages.map((s) => [s.status, s.place?.id])).toEqual([['chosen', 'overture:graca-1'], ['chosen', 'overture:fado']]);
    write('e.json', draft({}, [{ name: 'Miradouro da Graça', placeId: 'overture:invented' }]));
    expect(await h.run('experiences', 'visit', 'build', 'e.json', '--json')).toBe(1);
    expect(last<Build>(h).stages[0]).toMatchObject({ status: 'not found', reason: expect.stringMatching(/overture:invented is not among the places/) });
  });

  it('says a stage is not found when the map has no point of interest of that name within the area (a boundary or a place elsewhere does not count)', async () => {
    const { h, calls, write } = fake(platform());
    write('d.json', draft({}, [{ name: 'Alfama' }, { name: 'Torre Imaginária' }]));
    expect(await h.run('experiences', 'visit', 'build', 'd.json', '--json')).toBe(1);
    const r = last<Build>(h);
    expect(r.stages.map((s) => s.status)).toEqual(['not found', 'not found']);
    expect(r.stages[0].candidates).toBeUndefined();
    expect(calls.every((c) => c.field === 'places')).toBe(true);
  });

  it('refuses a draft that is not one, with the JSON pointer of each problem, before any search', async () => {
    const { h, calls, write } = fake(platform());
    write('d.json', { ...draft(), days: 0, openingHours: '9-18', stages: [{ name: 'Sé de Lisboa', price: 5, wikidata: 'Louvre' }] });
    expect(await h.run('experiences', 'visit', 'build', 'd.json', '--json')).toBe(1);
    const r = last<Build>(h);
    expect(r.result).toBe('invalid');
    expect(r.draftProblems!.map((p) => p.path).sort()).toEqual(['/days', '/openingHours', '/stages/0/price', '/stages/0/wikidata']);
    write('n.json', 'not json');
    expect(await h.run('experiences', 'visit', 'build', 'n.json', '--json')).toBe(1);
    expect(last<Build>(h).result).toBe('invalid');
    expect(calls).toEqual([]);
  });

  it('refuses a draft beyond 256 KB before parsing it or searching anything', async () => {
    const { h, calls, write } = fake(platform());
    write('big.json', draft({ instruction: { en: 'x'.repeat(300 * 1024) } }));
    expect(await h.run('experiences', 'visit', 'build', 'big.json', '--json')).toBe(1);
    expect(last<Build>(h)).toMatchObject({ result: 'invalid', draftProblems: [{ path: '', message: expect.stringMatching(/262144 bytes at most/) }] });
    expect(calls).toEqual([]);
  });

  it('takes the draft itself, for an MCP client that writes no file', async () => {
    const { h } = fake(platform());
    expect(await h.run('experiences', 'visit', 'build', JSON.stringify(draft()), '--json')).toBe(0);
    expect(last<Build>(h)).toMatchObject({ result: 'checked', resolved: 3 });
  });

  it('asks for the area when neither --bounds nor the draft gives it (exit 2)', async () => {
    const { h, calls, write } = fake(platform());
    const { bounds: _left, ...rest } = draft();
    write('d.json', rest);
    expect(await h.run('experiences', 'visit', 'build', 'd.json', '--json')).toBe(2);
    expect(calls).toEqual([]);
    expect(await h.run('experiences', 'visit', 'build', 'd.json', '--bounds', LISBON, '--json')).toBe(0);
  });

  it('gives the problems of the document (a note beyond 200 characters) and creates nothing, even with --yes', async () => {
    const { h, calls, write } = fake(platform());
    write('d.json', draft({}, [{ name: 'Sé de Lisboa', note: { en: 'x'.repeat(201) } }]));
    expect(await h.run('experiences', 'visit', 'build', 'd.json', '--yes', '--json')).toBe(1);
    const r = last<Build>(h);
    expect(r.result).toBe('refused');
    expect(r.problems).toEqual([expect.objectContaining({ code: 'TEXT_TOO_LONG', path: '/visit/stages/0/note/en' })]);
    expect(calls.some((c) => c.field === 'createExperience')).toBe(false);
  });

  it('gives the problems the platform finds in the dry run, exit 1', async () => {
    const { h, write } = fake(platform({ checkExperience: [{ code: 'PLACE_NOT_PUBLIC', path: '/visit/stages/0/placeId', message: 'not a public point of interest' }] }));
    write('d.json', draft());
    expect(await h.run('experiences', 'visit', 'build', 'd.json', '--json')).toBe(1);
    expect(last<Build>(h)).toMatchObject({ result: 'refused', problems: [{ code: 'PLACE_NOT_PUBLIC', path: '/visit/stages/0/placeId' }] });
  });

  it('stops on a failed search: nothing is created', async () => {
    const { h, calls, write } = fake(platform({ places: { error: { code: 'MAP_SERVICE_UNAVAILABLE' } } }));
    write('d.json', draft());
    expect(await h.run('experiences', 'visit', 'build', 'd.json', '--yes', '--json')).toBe(1);
    expect(last<{ error: { code: string } }>(h).error.code).toBe('MAP_SERVICE_UNAVAILABLE');
    expect(calls.map((c) => c.field)).toEqual(['places']);
  });

  it('creates for the human of a delegated agent, private, with the Automated mark', async () => {
    const { h, calls, write } = fake(platform({ createExperience: { ...created, automated: true, via: 'guide' } }), 'agent');
    write('d.json', draft({ owner: '@alice' }));
    expect(await h.run('experiences', 'visit', 'build', 'd.json', '--yes', '--json')).toBe(0);
    expect(last<Build>(h)).toMatchObject({ result: 'created', experience: { result: 'created', visibility: 'PRIVATE', automated: true, via: 'guide' } });
    expect(calls.map((c) => c.field)).toEqual(['places', 'places', 'places', 'createExperience']);
  });
});

describe('the help of experiences visit build', () => {
  it('says that without --yes it is a dry run, not a refusal', async () => {
    const { h } = fake({});
    expect(await h.run('help', 'experiences', 'visit', 'build')).toBe(0);
    const text = h.lines.join('\n');
    expect(text).not.toMatch(/exit 2 without it/);
    expect(text).toMatch(/Without --yes, a dry run/);
  });
});

describe('the resolution of a stage', () => {
  const box = { south: 38.7, west: -9.15, north: 38.73, east: -9.12 };
  it('compares names without accents, case or punctuation, and never takes a lone close name', () => {
    expect(normalName("  L'Église Saint-Étienne ")).toBe('l eglise saint etienne');
    expect(resolveStage(0, { name: 'Museu do Fado' }, [{ id: 'a', name: 'MUSEU DO FADO', point: { lat: 38.71, lon: -9.13 } }], box).status).toBe('found');
    expect(resolveStage(0, { name: 'Fado' }, [{ id: 'a', name: 'Museu do Fado', point: { lat: 38.71, lon: -9.13 } }], box).status).toBe('ambiguous');
    expect(resolveStage(0, { name: 'Fado' }, [{ id: null, name: 'Fado', point: { lat: 38.71, lon: -9.13 } }], box).status).toBe('not found');
  });
  it('makes stage keys of ASCII letters', () => {
    expect(slug('São Jorge Castle', 30)).toBe('sao-jorge-castle');
    expect(slug('東京タワー', 30)).toBe('');
  });
  it('makes a key taken twice unique within 30 characters, even when the key given is 29 or 30 characters long', () => {
    const long = 'b'.repeat(30);
    const at = (id: string, name: string) => ({ stage: 0, name, status: 'found' as const, place: { id, name, point: { lat: 38.71, lon: -9.13 } } });
    const { draft } = readDraft({ format: 'breakrocks.visit-draft/1', days: 1, title: { en: 'T' }, instruction: { en: 'I' }, stages: [{ name: 'x' }, { name: 'y', key: long }, { name: 'z', key: `${'c'.repeat(29)}` }, { name: 'w', key: `${'c'.repeat(29)}` }] });
    const keys = (visitDocument(draft!, [at('p1', long), at('p2', 'y'), at('p3', 'z'), at('p4', 'w')], '@a', 'n', 'breakrocks.experience/4') as { visit: { stages: { key: string }[] } }).visit.stages.map((s) => s.key);
    expect(new Set(keys).size).toBe(4);
    for (const key of keys) expect(key).toMatch(/^[a-z][a-z0-9-]{0,29}$/);
    expect(keys.slice(0, 2)).toEqual([long, `${'b'.repeat(28)}-2`]);
  });
});

describe('experiences visit prompt', () => {
  it('writes the visit route prompt in English or French, offline', async () => {
    const { h, calls } = fake({});
    expect(await h.run('experiences', 'visit', 'prompt', '--request', 'Paris in 5 days: monuments, museums', '--area', 'Paris', '--days', '5', '--json')).toBe(0);
    const en = last<{ prompt: string; language: string; format: string }>(h);
    expect(en).toMatchObject({ language: 'en', format: 'breakrocks.visit-draft/1' });
    expect(en.prompt).toContain('Request: Paris in 5 days: monuments, museums');
    expect(en.prompt).toContain('Days: 5');
    expect(en.prompt).toMatch(/No opening hours, no prices, no booking/);
    expect(en.prompt).toMatch(/"note" 200 characters at most/);
    expect(en.prompt).toMatch(/Your own words/);
    // The product is named Break Rocks in a sentence; break.rocks is an address.
    expect(en.prompt).toContain('a visit route for Break Rocks');
    expect(en.prompt).not.toMatch(/break\.rocks/);
    expect(await h.run('experiences', 'visit', 'prompt', '--request', 'Deux heures à Lisbonne', '--bounds', LISBON, '--language', 'fr', '--out', 'prompt.md')).toBe(0);
    const fr = readFileSync(join(h.dir, 'prompt.md'), 'utf8');
    expect(fr).toContain('Demande : Deux heures à Lisbonne');
    expect(fr).toContain(`cadre sud,ouest,nord,est : ${LISBON}`);
    expect(fr).toMatch(/Ni horaires, ni prix, ni réservation/);
    // The example of the prompt is a draft that the build reads.
    const example = /# Exemple[^\n]*\n\n(\{[\s\S]*?\n\})\n/.exec(fr)![1];
    expect(JSON.parse(example)).toMatchObject({ format: 'breakrocks.visit-draft/1', days: 1 });
    expect(readDraft(JSON.parse(example)).problems).toEqual([]);
    expect(await h.run('experiences', 'visit', 'prompt', '--request', 'x', '--language', 'de')).toBe(2);
    expect(calls).toEqual([]);
  });
});
