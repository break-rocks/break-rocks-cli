// Visit routes written by the person's own AI (contracts/experiences.md § visit/1): `experiences visit prompt` writes the
// prompt that asks an AI for a visit draft (breakrocks.visit-draft/1, offline), and `experiences visit build` turns a
// draft into a visit experience whose every stage is a point of interest of the map: each stage name searched with
// the places search (places, 10 places at most a name, one search at a time), found only when one place of the same
// name lies within the area, otherwise listed for the person to choose or rename, never guessed; then the check and
// the import of `experiences import` (checkExperience; createExperience with --yes), PRIVATE: publishing stays the
// person's own gesture, after the experience check. A dry run by default. No operation of its own: the AI and its
// cost are the person's, never the visit generator of the platform.
import type { Context } from '../context.js';
import { CliError, EXIT, usageError } from '../errors.js';
import { engineOf, loadContract, templateFormat } from '../experiences/contract.js';
import { documentText, type DocumentProblem } from '../experiences/document.js';
import { DRAFT_FORMAT, MATCHES_PER_NAME, MAX_DRAFT_BYTES, experienceName, readDraft, resolveStage, visitDocument, type DraftProblem, type PlaceMatch, type Resolution } from '../experiences/visit-draft.js';
import { VISIT_PROMPT_LANGUAGES, visitRoutePrompt, type VisitPromptLanguage } from '../experiences/visit-prompt.js';
import { callApi } from '../api/session.js';
import type { Command } from '../registry.js';
import { bool, int, list, object, openObject, str } from '../schema.js';
import { boundsOf } from './geo.js';
import { served } from './explore-map.js';
import { importOne, myHandle, oneText, readSource, writeOut, type ImportOne } from './experiences.js';

const PLACE = '{ id name localName kind address point { lat lon } }';

type BuildInput = { draft: string; bounds?: string; owner?: string; name?: string; language?: string; out?: string; force?: boolean; requestId?: string; contract?: string };
type BuildResult = {
  result: 'invalid' | 'unresolved' | 'checked' | 'refused' | 'created';
  draft: string; bounds?: string; language?: string; resolved: number; total: number;
  stages: Resolution[]; draftProblems?: DraftProblem[]; problems?: DocumentProblem[];
  document?: Record<string, unknown>; out?: string; experience?: ImportOne;
};

const placeLine = (p: NonNullable<Resolution['place']>, indent: string) => `${indent}${p.name}${p.localName && p.localName !== p.name ? ` (${p.localName})` : ''}${p.kind ? `, ${p.kind}` : ''}  placeId "${p.id}"  ${p.point.lat},${p.point.lon}${p.address ? `  ${p.address}` : ''}`;
function stageLines(r: Resolution): string[] {
  const head = `${r.stage + 1}. ${r.name}${r.wikidata ? ` (${r.wikidata})` : ''}: ${r.status}`;
  if (r.place) return [`${head}`, placeLine(r.place, '     ')];
  return [`${head}, ${r.reason}`, ...(r.candidates?.length ? ['     set "placeId" in this stage of the draft to one of:', ...r.candidates.map((c) => placeLine(c, '     - '))] : ['     write the name as the map writes it, or leave the stage out'])];
}
function buildText(r: BuildResult): string {
  if (r.result === 'invalid') return [`${r.draft}: not a visit draft (${DRAFT_FORMAT}), ${r.draftProblems!.length} problem${r.draftProblems!.length === 1 ? '' : 's'}:`, ...r.draftProblems!.map((p) => `  ${p.path || '(draft)'}: ${p.message}`)].join('\n');
  const lines = [`${r.draft}: ${r.resolved} of ${r.total} stage${r.total === 1 ? '' : 's'} on the map (${r.bounds}, names in ${r.language})`, ...r.stages.flatMap(stageLines)];
  if (r.result === 'unresolved') lines.push('Nothing checked nor created: choose or rename the stages above in the draft, then run it again.');
  if (r.out) lines.push(`${r.out} written: the visit experience document (experiences check, experiences import read it)`);
  if (r.result === 'refused' && !r.experience) lines.push('The visit experience document has problems (the stages of the document are those of the draft, in its order):', ...(r.problems ?? []).map((p) => `  ${p.code}  ${p.path || '(document)'}: ${p.message}`));
  if (r.experience) lines.push(oneText(r.experience));
  if (r.result === 'checked') lines.push('Dry run: nothing created. Run it again with --yes to create the visit experience, private.');
  if (r.result === 'created') lines.push(`Private: publishing it stays your own gesture (breakrocks experiences publish ${r.experience?.id ?? '<id>'} --visibility PUBLIC, after its experience check).`);
  return lines.join('\n');
}

export const experiencesVisitBuild: Command<BuildInput, BuildResult> = {
  name: 'experiences visit build', summary: 'Turn a visit draft of your AI into a visit experience', api: 'places',
  interactive: true, dryRunWithoutYes: true,
  description: `Reads a visit draft (${DRAFT_FORMAT}: a title, an instruction, 1 to 30 days, 1 to 30 stages by name, each with an optional Wikidata item, placeId, note, optional flag and radius; what the prompt of experiences visit prompt asks an AI for), finds each stage on the map with the places search of the platform (places, within --bounds or the "bounds" of the draft, ${MATCHES_PER_NAME} places at most a name, one search at a time), in --language or the "language" of the draft. A stage is found only when one point of interest of the same name (or local name; accents, case and punctuation aside) lies within the area, or when its "placeId" is one of the places the map answers for its name; several places, close names or none are listed with their placeId for the person to choose or rename, never guessed, and nothing is checked nor created. The places search serves no Wikidata id yet: the item is shown beside the stage to help the choice, never used to decide. Then the visit experience document (visit/1; stage names, placeIds and points from the map) goes through the check and the import of experiences import: without --yes a dry run (checkExperience, nothing written); with --yes (or "yes": true from an MCP client) created PRIVATE for its owner (--owner, the "owner" of the draft, or your account; a delegated agent's for its human, with the Automated mark), at its name (--name, the "name" of the draft, or the slug of its English title). Never published here: publishing stays the person's own gesture, after its experience check (experiences publish). --out writes the document. Exit 1 when a stage is not resolved or the document has a problem.`,
  examples: [
    'breakrocks experiences visit build paris-5-days.json --bounds 48.815,2.224,48.902,2.470',
    'breakrocks experiences visit build paris-5-days.json --json',
    'cat draft.json | breakrocks experiences visit build - --bounds 38.70,-9.15,38.73,-9.12',
    'breakrocks experiences visit build lisbon-walk.json --out lisbon-walk.visit.json --yes',
  ],
  input: object({
    draft: str('The visit draft: a JSON file, - for the standard input, or the JSON itself (beginning with {)'),
    bounds: str('The area of the stages: <south>,<west>,<north>,<east> (the "bounds" of the draft otherwise)'),
    owner: str('The owner: @handle (@me: yours) or %universe (the "owner" of the draft otherwise, else yours)'),
    name: str('The name of the experience (the "name" of the draft otherwise, else the slug of its English title)'),
    language: str('The language of the names of the places search (the "language" of the draft otherwise, else en)'),
    out: str('Also write the visit experience document to this file'), force: bool('Replace the --out file when it exists'),
    requestId: str('An idempotency key for the creation (a UUIDv7 of the last 24 hours; one is made when absent)', { pattern: '^[0-9a-fA-F-]{36}$' }),
    contract: str('Another copy of the contract for the offline check (as experiences check --contract)'),
  }, ['draft']),
  output: openObject({
    result: str('invalid (not a visit draft), unresolved (a stage to choose or rename), checked (dry run), refused (the document has problems) or created'),
    resolved: int('Stages found on the map'), total: int('Stages of the draft'),
    stages: list('Each stage: found, chosen (its placeId among the answers), ambiguous (candidates with their placeId) or not found', openObject({ stage: int('Its index in the draft, from 0'), name: str('Its name in the draft'), status: str('found, chosen, ambiguous or not found'), place: openObject({ id: str('The placeId') }), candidates: list('The places to choose from', { type: 'object' }), reason: str('Why it is not resolved') })),
    draftProblems: list('The problems of the draft (result invalid), each with its JSON pointer', { type: 'object' }),
    problems: list('The problems of the visit experience document (result refused)', { type: 'object' }),
    document: openObject({}, 'The visit experience document (visit/1)'), out: str('The file written'),
    experience: openObject({ result: str('checked, failed or created'), address: str('Its address'), id: str('Its id'), visibility: str('PRIVATE') }),
  }),
  args: { positionals: ['draft'] },
  run: async (ctx: Context, i) => {
    const contract = loadContract(ctx, i.contract);
    const engine = engineOf(contract, 'visit/1');
    // The draft itself (an MCP client that writes no file), or a file, or - for the standard input.
    const { name: file, text } = i.draft.trim().startsWith('{') ? { name: 'draft', text: i.draft } : await readSource(ctx, i.draft);
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes > MAX_DRAFT_BYTES) return { result: 'invalid', draft: file, resolved: 0, total: 0, stages: [], draftProblems: [{ code: 'VISIT_DRAFT_INVALID', path: '', message: `the draft weighs ${bytes} bytes, ${MAX_DRAFT_BYTES} bytes at most` }] };
    let value: unknown;
    try { value = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (e) {
      return { result: 'invalid', draft: file, resolved: 0, total: 0, stages: [], draftProblems: [{ code: 'VISIT_DRAFT_INVALID', path: '', message: `not JSON (${(e as Error).message})` }] };
    }
    const { draft, problems } = readDraft(value);
    if (!draft) return { result: 'invalid', draft: file, resolved: 0, total: 0, stages: [], draftProblems: problems };
    const boundsText = i.bounds ?? draft.bounds;
    if (!boundsText) throw usageError('INVALID_INPUT', 'The area of the stages: --bounds <south>,<west>,<north>,<east>, or "bounds" in the draft');
    const box = boundsOf(boundsText);
    const language = (i.language ?? draft.language ?? 'en').trim();
    const stages: Resolution[] = [];
    // One search at a time: 30 at most, within the limits of the places search.
    for (const [n, stage] of draft.stages.entries()) {
      ctx.progress(`Stage ${n + 1} of ${draft.stages.length}: ${stage.name}…`);
      const matches = await served('the places search', async () => (await callApi<{ places: PlaceMatch[] | null }>(ctx, `query($q: String!, $b: BoundsInput!, $l: String!, $n: Int) { places(query: $q, bounds: $b, language: $l, limit: $n) ${PLACE} }`, { q: stage.name, b: box, l: language, n: MATCHES_PER_NAME })).places ?? []);
      stages.push(resolveStage(n, stage, matches, box));
    }
    const resolved = stages.filter((s) => s.place).length;
    const base = { draft: file, bounds: boundsText.trim(), language, resolved, total: stages.length, stages };
    if (resolved < stages.length) return { ...base, result: 'unresolved' };
    const owner = (i.owner ?? draft.owner ?? '@me').trim();
    const name = (i.name ?? draft.name ?? experienceName(draft)).trim();
    const document = visitDocument(draft, stages, owner === '@me' ? await myHandle(ctx) : owner, name, engine.format ?? templateFormat(contract));
    const out = i.out ? writeOut(ctx, i.out, documentText(document), i.force).out : undefined;
    let experience: ImportOne;
    try {
      experience = await served('the experiences', () => importOne(ctx, contract, { name: file, text: documentText(document) }, { dryRun: !ctx.flags.yes, requestId: i.requestId }, () => myHandle(ctx)), 'v136.5.0');
    } catch (error) {
      if (error instanceof CliError && error.code === 'EXPERIENCE_DOCUMENT_INVALID') return { ...base, result: 'refused', document, ...(out ? { out } : {}), problems: (error.details as { problems?: DocumentProblem[] }).problems ?? [] };
      throw error;
    }
    const result = experience.result === 'checked' ? 'checked' : experience.result === 'created' || experience.result === 'updated' ? 'created' : 'refused';
    return { ...base, result, document, ...(out ? { out } : {}), experience, ...(experience.problems?.length ? { problems: experience.problems } : {}) };
  },
  exitCode: (r) => (r.result === 'checked' || r.result === 'created' ? EXIT.OK : EXIT.REFUSED),
  text: buildText,
  quiet: (r) => r.experience?.id,
};

type PromptInput = { request: string; area?: string; bounds?: string; days?: number; stages?: number; language?: string; out?: string; force?: boolean };
export const experiencesVisitPrompt: Command<PromptInput, { prompt: string; language: VisitPromptLanguage; format: string; out?: string; bytes?: number }> = {
  name: 'experiences visit prompt', summary: 'The prompt that asks your AI for a visit route, offline',
  description: `A self-contained prompt, in English or French, for an AI of your choice (yours, at your cost): it answers with a visit draft (${DRAFT_FORMAT}) that experiences visit build turns into a visit experience. Its rules: real points of interest named as a map writes them (a Wikidata item only when sure), the texts in its own words, notes of 200 characters at most, no opening hours, prices or bookings promised, no link, mention or address, honest warnings (physical effort, risky place), a sensible pace. The CLI calls no AI and sends nothing.`,
  examples: [
    'breakrocks experiences visit prompt --request "Paris in 5 days: monuments, museums, a market" --area Paris --days 5 --language fr',
    'breakrocks experiences visit prompt --request "A 2-hour walk in Lisbon: viewpoints and old churches" --bounds 38.70,-9.15,38.73,-9.12 --days 1 --out prompt.md',
  ],
  input: object({
    request: str('What the visit is, in your words', { minLength: 1, maxLength: 500 }),
    area: str('Where, in words (a city, a district)', { maxLength: 200 }), bounds: str('The box of the area: <south>,<west>,<north>,<east>'),
    days: int('Over how many days', { minimum: 1, maximum: 30 }), stages: int('About how many stages', { minimum: 1, maximum: 30 }),
    language: str(`The language of the prompt and of the texts besides English: ${VISIT_PROMPT_LANGUAGES.join(' or ')}`, { enum: [...VISIT_PROMPT_LANGUAGES], default: 'en' }),
    out: str('The file written (none: the standard output)'), force: bool('Replace the file when it exists'),
  }, ['request']),
  output: openObject({ prompt: str('The prompt'), language: str('en or fr'), format: str(DRAFT_FORMAT), out: str('The file written') }),
  offline: true,
  run: (ctx, i) => {
    if (i.bounds) boundsOf(i.bounds);
    const language = (i.language ?? 'en') as VisitPromptLanguage;
    const prompt = visitRoutePrompt({ request: i.request, area: i.area, bounds: i.bounds, days: i.days, stages: i.stages, language });
    ctx.progress('Give it to your AI, save its answer as draft.json, then: breakrocks experiences visit build draft.json');
    if (!i.out || i.out === '-') return { prompt, language, format: DRAFT_FORMAT };
    return { prompt, language, format: DRAFT_FORMAT, ...writeOut(ctx, i.out, `${prompt}\n`, i.force) };
  },
  text: (r) => (r.out ? `${r.out} written (${r.bytes} bytes): the visit route prompt` : r.prompt),
};

export const experienceVisitCommands = [experiencesVisitBuild, experiencesVisitPrompt];
