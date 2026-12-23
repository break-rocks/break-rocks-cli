// The choice of interests at the start of an account (contracts/recommendations.md § The choice of interests at the start of
// an account), in place of the choice of 1 to 3 fields; and what specs v220.0.0 withdrew (no number of reports folds a post).
import { describe, expect, it } from 'vitest';
import { inputSchema, outputSchema, selection } from '../src/api/graphql.js';
import { commands } from '../src/registry.js';
import { apiError, apiSession, harness, last } from './helpers.js';
import { scripted } from './scripted.js';

const profile = { chosenFields: [], fieldChoiceOffered: false, consents: [], inferred: [] };
type Sent = { op: string; variables: Record<string, unknown> };
/** The platform, the choice offered: [refuse] answers the code that refuses an operation, 'lost', or an outage (KIND/REASON). */
function start(refuse: (s: Sent) => string | undefined = () => undefined, offered = true) {
  const sent: Sent[] = [];
  const h = harness({ env: { BREAKROCKS_CELL_URL: 'https://api.test' }, fetch: (async (_u, init) => {
    const { query, variables } = JSON.parse(String(init!.body)) as { query: string; variables: Record<string, unknown> };
    const op = /\{\s*(\w+)/.exec(query)![1];
    const s = { op, variables };
    sent.push(s);
    const code = refuse(s);
    if (code === 'lost') throw new TypeError('fetch failed');
    if (code?.includes('/')) return Response.json({ data: null, errors: [apiError({ kind: code.split('/')[0], errorType: code.split('/')[1] })] }, { status: code.startsWith('UNAVAILABLE') ? 503 : 200 });
    if (code) return Response.json({ data: null, errors: [apiError({ errorType: code })] });
    return Response.json({ data: { [op]: op === 'myInterestProfile' ? { fieldChoiceOffered: offered } : op === 'joinUniverse' ? { generalChannel: null } : profile } });
  }) as typeof fetch });
  apiSession(h.io, 'human');
  return { h, sent, ops: () => sent.map((s) => s.op) };
}

describe('interests choose', () => {
  it('joins the universes, adds those joined and the tags, then answers the offer with no field', async () => {
    const { h, sent, ops } = start();
    expect(await h.run('interests', 'choose', '--universes', '%paris,%velo', '--tags', '#football', '--json')).toBe(0);
    expect(ops()).toEqual(['myInterestProfile', 'joinUniverse', 'joinUniverse', 'addInterests', 'chooseFields']);
    expect(sent[3].variables.interests).toEqual([{ universe: '%paris' }, { universe: '%velo' }, { tag: 'football' }]);
    expect(last(h)).toMatchObject({ joined: ['%paris', '%velo'], added: ['%paris', '%velo', '#football'], refused: [] });
  });

  it('a universe refused leaves the others joined, is no interest, and is told', async () => {
    const { h, sent } = start((s) => (s.variables.universe === '%club.' ? 'JOIN_REFUSED' : undefined));
    expect(await h.run('interests', 'choose', '--universes', '%club.,%paris')).toBe(0);
    expect(sent.find((s) => s.op === 'addInterests')!.variables.interests).toEqual([{ universe: '%paris' }]);
    expect(h.lines.at(-1)).toBe('joined: %paris\ninterests added: %paris\nNOT JOINED: %club. (JOIN_REFUSED)');
  });

  it('a list refused is sent again one by one, the refused left out', async () => {
    const { h, sent } = start((s) => (s.op === 'addInterests' && JSON.stringify(s.variables.interests).includes('vote') ? 'SPECIAL_CATEGORY_CONSENT_REQUIRED' : undefined));
    expect(await h.run('interests', 'choose', '--tags', 'velo,vote', '--json')).toBe(0);
    expect(sent.filter((s) => s.op === 'addInterests').map((s) => s.variables.interests)).toEqual([[{ tag: 'velo' }, { tag: 'vote' }], [{ tag: 'velo' }], [{ tag: 'vote' }]]);
    expect(sent.at(-1)!.op).toBe('chooseFields');
    expect(last(h)).toMatchObject({ added: ['#velo'], refused: [{ what: '#vote', act: 'interest', code: 'SPECIAL_CATEGORY_CONSENT_REQUIRED' }] });
  });

  it.each([['lost', 3], ['TOO_MANY_REQUESTS', 1], ['DELEGATED_AGENT_NOT_ALLOWED', 1]])('stopped by %s, leaves the offer unanswered', async (code, exit) => {
    const { h, ops } = start((s) => (s.op === 'addInterests' ? code : undefined));
    expect(await h.run('interests', 'choose', '--tags', 'velo,football')).toBe(exit);
    expect(ops().filter((o) => o === 'addInterests')).toHaveLength(1);
    expect(ops()).not.toContain('chooseFields');
  });

  it.each([['UNAVAILABLE/TIMEOUT', 3], ['INTERNAL/', 3], ['THROTTLED/USAGE_LIMIT', 3], ['THROTTLED/RATE', 3], ['CONFLICT/', 1]])('%s is no refusal of a universe nor of a tag: stopped, the offer unanswered', async (outage, exit) => {
    for (const op of ['joinUniverse', 'addInterests']) {
      const { h, ops } = start((s) => (s.op === op ? outage : undefined));
      expect(await h.run('interests', 'choose', '--universes', '%paris,%velo', '--tags', 'football')).toBe(exit);
      expect(ops().filter((o) => o === op)).toHaveLength(1);
      expect(ops()).not.toContain('chooseFields');
    }
  });

  it('--skip answers the offer alone; no offer, nothing is done', async () => {
    const skipped = start();
    expect(await skipped.h.run('interests', 'choose', '--skip')).toBe(0);
    expect(skipped.ops()).toEqual(['myInterestProfile', 'chooseFields']);
    const none = start(undefined, false);
    expect(await none.h.run('interests', 'choose', '--universes', '%paris', '--json')).toBe(1);
    expect(none.ops()).toEqual(['myInterestProfile']);
    expect(last(none.h)).toMatchObject({ error: { code: 'INTERESTS_CHOICE_NOT_OFFERED' } });
    expect(await none.h.run('interests', 'choose')).toBe(2);
    expect(await none.h.run('interests', 'choose', '--skip', '--tags', 'velo')).toBe(2);
  });

  it('tells the suggestions, the first of the country marked', async () => {
    const { h, calls } = scripted({ onboardingSuggestions: { universes: [{ universe: '%lyon', reason: 'country', preselected: true, description: 'The city' }, { universe: '%velo', reason: 'active', preselected: false, description: null }], tags: [{ tag: 'football' }], language: 'fr', country: 'FR' } });
    expect(await h.run('interests', 'suggestions', '--language', 'fr', '--country', 'FR')).toBe(0);
    expect(calls[0].variables).toEqual({ language: 'fr', country: 'FR' });
    expect(h.lines.at(-1)).toBe('%lyon  (suggested first)  The city\n%velo\n#football');
  });

  it('no command chooses fields any more', async () => {
    const { h, sent } = start();
    expect(await h.run('interests', 'fields', 'SPORT')).toBe(2);
    expect(sent).toEqual([]);
  });
});

describe('the folding of the posts, withdrawn', () => {
  it('is neither read nor offered', () => {
    expect(selection('Post', 1)).not.toMatch(/\bfolded\b/);
    expect(selection('UniverseGovernance', 2)).not.toMatch(/\bfolding\b/);
    expect(JSON.stringify(inputSchema('FileProposalInput!'))).not.toMatch(/fold/i);
    const input = JSON.stringify(commands().map((c) => c.input));
    expect(input).not.toMatch(/foldingCoefficient|FOLDING_COEFFICIENT/);
  });
  it('is refused before anything is sent; an old proposal still reads', async () => {
    const { h, sent } = start();
    expect(await h.run('proposals', 'file', '%paris', '--kind', 'FOLDING_COEFFICIENT', '--title', 'x', '--text', 'x')).toBe(2);
    expect(await h.run('universes', 'private', 'reputation', 'set', '%club.', '--turned-on', '--folding-coefficient', '1.5')).toBe(2);
    expect(sent).toEqual([]);
    expect(JSON.stringify(outputSchema('Proposal!', 1))).toContain('FOLDING_COEFFICIENT');
  });
});
