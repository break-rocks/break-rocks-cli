// D-864 (lots B2, B3; the CLI lot C1): the private universes' declarations, own domains and lifetime on native-sulfur —
// a creation waiting for its DNS proof, a universe read-only or archived, the declaration found false and the private
// universes' notification kinds told.
import { describe, expect, it } from 'vitest';
import { Context, NO_FLAGS } from '../src/context.js';
import { saveSulfurSession, type SulfurSession } from '../src/sulfur/session.js';
import { harness } from './helpers.js';

const BASE = 'https://sulfur.test';
const jwt = (claims: Record<string, unknown>) => `${Buffer.from('{"alg":"EdDSA"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;
const HUMAN: SulfurSession = { backend: 'sulfur', env: 'dev', cell: 'eu', accountId: 'eu_a', handle: 'ada', kind: 'untrusted', method: 'email', signedInAt: '2026-10-23T10:00:00.000Z', accessExpiresAt: '2099-10-23T11:00:00.000Z', storage: 'file', access: jwt({ sub: 'eu_a' }), refresh: 'rt' };

type Sent = { query: string; variables: Record<string, unknown> };

/** A cell answering GraphQL with [graphql] (a Response as is; null: an error); every request kept. */
function cell(graphql: (query: string, variables: Record<string, unknown>) => unknown) {
  const sent: Sent[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (new URL(String(input)).pathname !== '/graphql') return Response.json({}, { status: 404 });
    const entry = { query: String(body.query), variables: (body.variables ?? {}) as Record<string, unknown> };
    sent.push(entry);
    const data = graphql(entry.query, entry.variables);
    if (data instanceof Response) return data;
    return data === null ? Response.json({ errors: [{ message: 'unknown', extensions: { code: 'BAD_REQUEST' } }] }) : Response.json({ data });
  }) as typeof globalThis.fetch;
  const h = harness({ fetch, env: { BREAKROCKS_SULFUR_URL: BASE, BREAKROCKS_BACKEND: 'sulfur' } });
  const ctx = new Context(h.io, NO_FLAGS);
  ctx.saveProfile({ env: 'dev', kind: 'human' } as never);
  saveSulfurSession(ctx, HUMAN);
  return { h, sent };
}

const PROOF = { recordType: 'TXT', recordName: '_breakrocks.example.org', value: 'br-proof=abc', expiresAt: '2026-12-12T10:00:00.000Z', universe: '%example.org.' };

describe('an own domain and its DNS proof', () => {
  it('create-private sends the declaration and prints the TXT record to publish', async () => {
    const { h, sent } = cell((q) => (q.includes('createPrivateUniverse') ? { createPrivateUniverse: { status: 'DNS_PROOF_REQUIRED', universe: null, dnsProof: PROOF } } : null));
    expect(await h.run('universes', 'private', 'create', '--domain', 'example.org', '--declaration-kind', 'OPEN_SOURCE', '--declaration-reference', 'https://github.com/example/club', '--join-mode', 'REQUEST', '--legal-space', 'fra')).toBe(0);
    expect(sent[0].variables.input).toMatchObject({ domain: 'example.org', declarationKind: 'OPEN_SOURCE', declarationReference: 'https://github.com/example/club' });
    expect(h.lines.join('\n')).toContain('DNS_PROOF_REQUIRED  TXT _breakrocks.example.org "br-proof=abc"  expires 2026-12-12T10:00:00.000Z');
  });
  it('domains check prints the universe created', async () => {
    const { h } = cell((q) => (q.includes('checkDnsProof') ? { checkDnsProof: { status: 'CREATED', universe: { name: '%example.org.' }, dnsProof: null } } : null));
    expect(await h.run('universes', 'private', 'domains', 'check', 'example.org')).toBe(0);
    expect(h.lines.join('\n')).toContain('CREATED  %example.org.');
  });
});

describe('where a private universe stands', () => {
  it('a mutation answering the universe tells read-only, archived, the member tier to choose', async () => {
    const { h, sent } = cell((q) => (q.includes('chooseTeamMemberTier') ? { chooseTeamMemberTier: { name: '%club-fra.', memberCount: 14, readOnly: 'BEYOND_MEMBER_TIER', archivedAt: null, memberTierChoiceUntil: null } } : null));
    expect(await h.run('universes', 'private', 'team-tier', '%club-fra.', '--yes')).toBe(0);
    for (const f of ['readOnly', 'archivedDeletionAt', 'memberTierChoiceUntil']) expect(sent[0].query).toContain(f);
    expect(h.lines.join('\n')).toContain('%club-fra.  14 member(s)  (read-only: beyond its member tier)');
  });
  it('universes show asks the statement and prints the declaration found false and the archive', async () => {
    const universe = { id: 'eu_u1', name: '%club-fra.', kind: 'PRIVATE', private: true, pages: [], declaration: { kind: 'ASSOCIATION', reference: 'W123', status: 'REJECTED', declaredAt: '2026-11-01T10:00:00.000Z', rejectedAt: '2026-12-05T10:00:00.000Z' }, memberTierChoiceUntil: '2027-01-04T10:00:00.000Z', declarationStatement: 'No association under this number.', readOnly: 'ARCHIVED', archivedAt: '2026-12-01T00:00:00.000Z', archivedDeletionAt: '2027-03-01T00:00:00.000Z' };
    const { h, sent } = cell((q) => (q.includes('universe(name') ? { universe } : q.includes('universeGovernance') ? { universeGovernance: null } : null));
    expect(await h.run('universes', 'show', '%club-fra.')).toBe(0);
    expect(sent[0].query).toContain('declarationStatement');
    const out = h.lines.join('\n');
    expect(out).toContain('declaration: ASSOCIATION W123  found false 2026-12-05T10:00:00.000Z');
    expect(out).toContain('member tier to choose until 2027-01-04T10:00:00.000Z');
    expect(out).toContain('statement of the platform team: No association under this number.');
    expect(out).toContain('archived 2026-12-01T00:00:00.000Z, deleted for good 2027-03-01T00:00:00.000Z');
  });
});

describe('the private universes\' notification kinds', () => {
  const n = (kind: string, extra: Record<string, unknown> = {}) => ({ id: `n-${kind}`, kind, category: 'universes', mandatory: true, createdAt: '2026-12-05T10:00:00.000Z', updatedAt: '2026-12-05T10:00:00.000Z', read: false, count: 1, link: '/me/universes', actors: [], actorFollowedByMe: false, waiting: false, universe: '%club-fra.', facts: [], ...extra });
  it('asks the facts and tells each kind in a line', async () => {
    const items = [
      n('UNIVERSE_DECLARATION_REJECTED', { facts: [{ name: 'reason', value: 'No association under this number.' }] }),
      n('UNIVERSE_INACTIVE', { days: 7 }),
      n('UNIVERSE_DELETED', { days: 30, read: true }),
      n('POST_REPLY'),
    ];
    const { h, sent } = cell((q) => (q.includes('notifications(') ? { notifications: { items, next: null, unread: 3 } } : null));
    expect(await h.run('me', 'notifications')).toBe(0);
    expect(sent[0].query).toContain('facts { name value }');
    const out = h.lines.join('\n');
    expect(out).toContain('* 2026-12-05T10:00:00.000Z  the declaration of %club-fra. was found false: 30 days to choose a member tier, no new member meanwhile — No association under this number.');
    expect(out).toContain('%club-fra. is archived in 7 days without activity');
    expect(out).toContain('  2026-12-05T10:00:00.000Z  %club-fra. is deleted: deleted for good in 30 days');
    expect(out).toContain('POST_REPLY  %club-fra.');
    expect(out).toContain('unread: 3');
  });
});
