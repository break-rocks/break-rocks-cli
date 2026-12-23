// The fake API of the sweeps (the served schema, an answer of the shape of each document) and the sample inputs of the
// commands: enough to run each one against it (test/api.test.ts, test/command-sweep.test.ts).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSchema, getNamedType, isEnumType, isListType, isNonNullType, isObjectType, isScalarType, parse, validate, type GraphQLFieldResolver, type GraphQLOutputType, type GraphQLSchema } from 'graphql';
import type { AnyCommand } from '../src/registry.js';
import type { JsonSchema } from '../src/schema.js';

/** The server's schema, as the CLI writes its documents against it. */
export const server: GraphQLSchema = buildSchema(readFileSync(join(import.meta.dirname, '..', 'schema', 'api', 'server.graphql'), 'utf8'));
export const serverProblems = (doc: string) => validate(server, parse(doc)).map((e) => e.message);

/** A fake answer of the shape of the document: one item per list, the first value of an enum, no next page. */
export function mock(type: GraphQLOutputType, field: string, required = false): unknown {
  if (isNonNullType(type)) return mock(type.ofType, field, true);
  if (isListType(type)) return [mock(type.ofType, field)];
  if (isEnumType(type)) return type.getValues()[0].value;
  if (isScalarType(type)) {
    // The cursor of a page: no next page (a required field named next is not a cursor).
    if (field === 'next' && !required) return null;
    switch (type.name) {
      case 'Int': return 1; case 'Float': return 1.5; case 'Boolean': return true; case 'AWSJSON': return '{}';
      case 'AWSDateTime': return '2026-10-23T10:00:00.000Z'; case 'AWSDate': return '2026-10-23'; default: return field === 'id' ? 'id-1' : 'x';
    }
  }
  return {};
}
export const fieldResolver: GraphQLFieldResolver<unknown, unknown> = (_source, _args, _ctx, info) => mock(info.returnType, info.fieldName);
export const typeResolver = (_v: unknown, _c: unknown, info: { returnType: GraphQLOutputType; schema: GraphQLSchema }) => { const t = getNamedType(info.returnType); return isObjectType(t) ? t.name : (info.schema.getPossibleTypes(t as never)[0]?.name); };

/** A sample value of a JSON Schema: enough to run a command. */
export function sample(s: JsonSchema, name: string): unknown {
  if (s.anyOf) return sample(s.anyOf[0], name);
  if (s.enum) return s.enum[0];
  const type = Array.isArray(s.type) ? s.type.find((t) => t !== 'null') : s.type;
  if (type === 'integer' || type === 'number') return s.minimum ?? 1;
  if (type === 'boolean') return true;
  if (type === 'array') return [sample(s.items ?? { type: 'string' }, name)];
  if (type === 'object') return Object.fromEntries(Object.entries(s.properties ?? {}).filter(([k]) => s.required?.includes(k)).map(([k, v]) => [k, sample(v, k)]));
  if (s.pattern?.startsWith('^%\\S+/')) return '%x/name';
  if (s.pattern?.startsWith('^%')) return '%x';
  if (s.pattern?.includes('[0-9a-fA-F-]{36}')) return '00000000-0000-4000-8000-000000000000';
  if (s.format === 'date-time') return '2026-10-23T10:00:00.000Z';
  if (/universe|^in$|^to$|address/i.test(name)) return '%x';
  if (/account/i.test(name)) return 'eu-1';
  return 'x';
}

/** Inputs of the commands whose required properties are not enough to send a request. */
export const SAMPLES: Record<string, Record<string, unknown>> = {
  schema: { command: ['whoami'] }, batch: { file: 'actions.jsonl' }, 'routes gpx import': { file: 'track.gpx', name: 'Loop', mode: 'FOOT' }, completion: { shell: 'bash' }, 'config use': { name: 'default' }, 'config remove': { name: 'default' }, 'config set': { setting: 'proxy', value: 'http://proxy.example:3128' },
  'agents attest': { domain: 'tools.example.com' }, 'experiences prompt': { engine: 'challenge/1', theme: 'a morning workout', language: 'fr' }, 'experiences prefill build': { template: 'tournament', values: ['entrants.max=24'] },
  'experiences prefill open': { link: 'https://break.rocks/new/tournament/v/entrants.max=24' }, 'look themes prompt': { field: 'sport', mood: 'stadium at night', name: 'stade-nuit', universe: '%football' },
  'lives watch': { postId: 'p', duration: 1 }, 'me measures counter-notice': { measureId: 'm', goodFaith: true }, 'me tour set': { mode: 'BOTH', voiceLanguage: 'fr', autoAdvance: true },   'my-places playlist': { playlist: '@erin>places', inCommon: true }, 'my-places share': { name: 'Bakeries', tag: 'to-try' },
  'messages groups meeting-point': { id: 'g', clear: true }, 'governance backup-delegate': { universe: '%x', clear: true }, 'interests add': { tags: ['x'] }, 'interests choose': { tags: ['x'] }, 'interests forget': { all: true },
  'posts create': { text: 'x', in: '%x' }, 'messages direct send': { account: '@x', text: 'x' }, 'messages groups send': { id: 'g', text: 'x' }, 'discussions send': { channel: '%x&a', text: 'x' }, 'posts reply': { id: 'p', text: 'x' }, 'posts quote': { id: 'p', text: 'x' }, 'proposals vote': { id: 'p', choice: 'for' }, 'proposals file': { universe: '%x', kind: 'ACTION', title: 'x', tags: ['x'] }, 'look layouts check': { document: '{}', in: '%x', online: true },
  'universes territory set': { universe: '%x', circle: '48.85,2.35', radius: '500', name: 'Place' }, 'explore area': { cells: ['851fb463fffffff'] },
  'explore search': { words: 'jazz', near: 'Paris', when: 'tonight', kinds: ['posts', 'events'] }, 'explore random': { where: '%x#y', when: '7d' }, 'explore today': { country: 'FR' },
  'messages reply-thread': { messageId: 'm', discussion: 'd', text: 'x' }, 'messages react': { messageId: 'm', discussion: 'd', emoji: '👍' }, 'messages delete': { messageId: 'm', channel: '%x&general' }, 'messages unreact': { messageId: 'm', discussion: 'd', emoji: '👍' }, 'map places search': { query: 'x', bounds: '48.8,2.2,48.9,2.4' }, 'governance pin': { universe: '%x', channels: ['%x&a'] },
  'drafts schedule': { draftId: 'd', at: '2026-11-10T08:00:00Z' }, 'videos chapters set': { postId: 'p', chapters: '0=Intro' }, 'look appearance palette': { media: 'u' }, 'universes tags conventions': { universe: '%x', tags: ['x'] }, 'universes tags view': { universe: '%x#y' }, 'discussions place set': { discussion: 'd', point: '48.85,2.35', name: 'x' },
  'map presence start': { point: '48.85,2.35', duration: 'ONE_HOUR', connections: true }, 'map presence update': { point: '48.85,2.35' }, 'map presence audience': { connections: true },
  'map live-share in': { group: 'g' }, 'map live-share start': { group: 'g', minutes: 60 }, 'map live-share send': { shareId: 's', positions: '48.85,2.35' },
  'map locatable on': { universe: '%x', point: '48.85,2.35', activity: 'x', minutes: 60 }, 'map locatable move': { universe: '%x', point: '48.85,2.35' },
  'messages meetups answer': { messageId: 'm', answer: 'ACCEPTED', group: 'g' }, 'messages meetups change': { messageId: 'm', group: 'g', at: '2026-11-12T18:00:00Z', point: '48.85,2.35', placeName: 'x' }, 'messages meetups cancel': { messageId: 'm', group: 'g' },
  'posts place': { postId: 'p', point: '48.85,2.35' }, 'routes create': { name: 'x', mode: 'FOOT', points: '48.85,2.35;48.86,2.36' }, 'routes edit': { id: 'r', name: 'x', mode: 'FOOT', points: '48.85,2.35;48.86,2.36' },
  'routes privacy-zones set': { zones: '48.85,2.35,500' }, 'routes plan': { mode: 'FOOT', points: '48.85,2.35;48.86,2.36' }, 'posts subtitles correct': { postId: 'p', file: '[{"startMs":0,"endMs":1,"text":"x"}]' }, 'posts mask': { postId: 'p', imageId: 'i', area: ['0.1,0.2,0.3,0.3'] },
};

/**
 * The sample input of [c]: its entry of SAMPLES, else a value for each required property; a discussion named by
 * --channel when the command takes one of --channel, --group or --with (DiscussionRefInput).
 */
export function sampleInput(c: AnyCommand): Record<string, unknown> {
  if (SAMPLES[c.name]) return { ...SAMPLES[c.name] };
  const input = Object.fromEntries(Object.entries(c.input.properties).filter(([k]) => (c.input.required ?? []).includes(k)).map(([k, v]) => [k, sample(v, k)]));
  if (['channel', 'group', 'with'].every((k) => k in c.input.properties) && !['channel', 'group', 'with'].some((k) => k in input)) input.channel = '%x&general';
  return input;
}

/** The files a sample input names, written in the working folder of the command first (test/command-sweep.test.ts). */
export const SAMPLE_FILES: Record<string, Record<string, string>> = {
  batch: { 'actions.jsonl': `${JSON.stringify({ command: 'whoami' })}\n` },
  'routes gpx import': { 'track.gpx': '<?xml version="1.0"?><gpx version="1.1" creator="test"><trk><name>Loop</name><trkseg><trkpt lat="48.85" lon="2.35"/><trkpt lat="48.86" lon="2.36"/></trkseg></trk></gpx>' },
};
