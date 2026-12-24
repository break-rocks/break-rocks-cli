// The journeys over several commands, each through the command line against one stateful fake platform (no network): a
// delegated agent from its creation to its deletion, and a person who signs in, publishes, corrects, then signs out.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { INTERACTIONS } from '../src/commands/agents.js';
import { operatorOnPlatform } from './fake-platform.js';
import { harness, last, type Harness } from './helpers.js';

const code = (h: Harness) => last<{ error?: { code: string } }>(h).error?.code;

describe('a delegated agent, from its creation to its deletion', () => {
  it('acts for its operator within its restrictions, stops when suspended, goes on with a new key, then is gone', async () => {
    const { h, platform } = await operatorOnPlatform();
    const post = (text: string, universe = '%paris', ...more: string[]) => h.run('--agent', 'herald', 'posts', 'create', text, '--in', universe, '--json', ...more);
    // The operator itself does not post: its agent does.
    expect(await h.run('posts', 'create', 'x', '--in', '%paris', '--json')).toBe(1);
    expect(code(h)).toBe('AGENT_OPERATOR_NO_SOCIAL_INTERACTIONS');
    expect(await h.run('agents', 'create', 'herald', '--interactions', 'post,reply', '--universes', '%paris', '--json')).toBe(0);
    const { agentId } = last<{ agentId: string }>(h);

    expect(await post('Hello Paris')).toBe(0);
    expect(last(h)).toMatchObject({ id: 'eu_post1', text: 'Hello Paris' });
    expect([...platform.posts.values()]).toEqual([{ id: 'eu_post1', text: 'Hello Paris', universe: '%paris', agentId }]);
    // Out of its universes; then where the universe forbids agents: refused, nothing published.
    expect(await post('Hello Lyon', '%lyon')).toBe(1);
    expect(code(h)).toBe('DELEGATED_AGENT_UNIVERSE_NOT_ALLOWED');
    platform.state.agentsForbiddenIn.add('%paris');
    expect(await post('Hello again')).toBe(1);
    expect(code(h)).toBe('UNIVERSE_AGENTS_FORBIDDEN');
    platform.state.agentsForbiddenIn.clear();
    // It manages neither itself nor the other agents.
    expect(await h.run('--agent', 'herald', 'agents', 'restrict', 'herald', '--any-universe', '--json')).toBe(1);
    expect(code(h)).toBe('DELEGATED_AGENT_CANNOT_MANAGE_AGENTS');
    expect(platform.agents.get(agentId)!.universes).toEqual(['%paris']);

    // Another restriction applies to the session already open.
    expect(await h.run('agents', 'restrict', 'herald', '--interactions', 'reply', '--any-universe', '--json')).toBe(0);
    expect(await post('Not allowed any more', '%lyon')).toBe(1);
    expect(code(h)).toBe('DELEGATED_AGENT_NOT_ALLOWED');
    // Every right taken back, then the ten given in one gesture, its universes left as they are.
    expect(await h.run('agents', 'restrict', 'herald', '--without-right', '--json')).toBe(0);
    expect(platform.agents.get(agentId)!.interactions).toEqual([]);
    expect(await h.run('agents', 'restrict', 'herald', '--every-right', '--json')).toBe(0);
    expect(platform.agents.get(agentId)).toMatchObject({ interactions: [...INTERACTIONS], universes: null });
    expect(await post('Hello Lyon', '%lyon')).toBe(0);

    // Suspended: its open session ends, and its key signs in no more; reactivated, it goes on.
    expect(await h.run('agents', 'suspend', 'herald', '--json')).toBe(0);
    expect(await post('Suspended')).not.toBe(0);
    expect(code(h)).toBe('DELEGATED_AGENT_SUSPENDED');
    expect(await h.run('agents', 'reactivate', 'herald', '--json')).toBe(0);
    expect(await post('Back')).toBe(0);

    // A new key takes the place of the former one by itself, never printed.
    const formerKey = platform.agents.get(agentId)!.publicKey;
    expect(await h.run('agents', 'regenerate', 'herald', '--yes', '--json')).toBe(0);
    expect(platform.agents.get(agentId)!.publicKey).not.toBe(formerKey);
    expect(await post('With the new key')).toBe(0);
    expect(platform.posts.size).toBe(4);

    expect(await h.run('agents', 'delete', 'herald', '--yes', '--json')).toBe(0);
    expect(await post('Gone')).not.toBe(0);
    expect(platform.posts.size).toBe(4);
    expect(await h.run('agents', 'list', '--json')).toBe(0);
    expect(last(h)).toEqual([]);
    expect(h.all()).not.toContain('PRIVATE KEY');
  });

  it('is created without any right: it is said, with how to give some, and it does nothing until then', async () => {
    const { h, platform } = await operatorOnPlatform();
    expect(await h.run('agents', 'create', 'herald')).toBe(0);
    const [agent] = [...platform.agents.values()];
    expect(agent.interactions).toEqual([]);
    expect(h.all()).toContain(`no right, it only reads what is public\nGive it rights: breakrocks agents restrict ${agent.id} --interactions post,reply (or --every-right)`);
    expect(await h.run('--agent', 'herald', 'posts', 'create', 'x', '--in', '%paris', '--json')).toBe(1);
    expect(code(h)).toBe('DELEGATED_AGENT_NOT_ALLOWED');
    expect(await h.run('agents', 'list')).toBe(0);
    expect(h.lines[h.lines.length - 1]).toMatch(/^herald .* no right$/);

    expect(await h.run('agents', 'create', 'scribe', '--every-right')).toBe(0);
    expect([...platform.agents.values()].find((a) => a.name === 'scribe')!.interactions).toEqual([...INTERACTIONS]);
    expect(h.all()).toContain(': every right\n');
    // Two answers to the same question are refused before anything is sent.
    for (const both of [['create', 'relay', '--interactions', 'post', '--every-right'], ['restrict', 'herald', '--interactions', 'post', '--every-right'], ['restrict', 'herald', '--interactions', 'post', '--without-right'], ['restrict', 'herald', '--every-right', '--without-right']]) {
      expect(await h.run('agents', ...both, '--json'), both.join(' ')).toBe(2);
    }
    expect(platform.agents.size).toBe(2);
    expect(agent.interactions).toEqual([]);
  });

  it('a post whose answer was lost, sent again with its request id, is published once', async () => {
    const { h, platform } = await operatorOnPlatform();
    expect(await h.run('agents', 'create', 'herald', '--interactions', 'post', '--json')).toBe(0);
    const requestId = '01a166cb-bfff-7237-81a6-fb564222fe97';
    platform.state.loseNextPost = true;
    const post = () => h.run('--agent', 'herald', 'posts', 'create', 'Once', '--in', '%paris', '--request-id', requestId, '--json');
    expect(await post()).toBe(3);
    expect(await post()).toBe(0);
    expect(last(h)).toMatchObject({ id: 'eu_post1' });
    expect(platform.posts.size).toBe(1);
  });
});

// ---- A person ----

type Post = { id: string; text: string; universe: string | null; deleted?: boolean };
/** A platform for one person: the e-mail code, the tokens (one generation at a time), their posts, the end of the session. */
function person() {
  const BASE = 'https://server.test', ACCOUNT = `eu_${'0'.repeat(32)}`;
  const token = (n: number) => `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: ACCOUNT, cel: 'eu', n })).toString('base64url')}.sig`;
  const state = { generation: 0, revoked: false, challenge: '', codeChallenge: '', deletionAsked: false };
  const posts: Post[] = [];
  const refuse = (reason: string) => Response.json({ data: null, errors: [{ message: reason, extensions: { code: 'REFUSED', reason } }] });
  const h = harness({ env: { BREAKROCKS_CELL_URL: BASE }, fetch: (async (input, init) => {
    const path = new URL(String(input)).pathname, raw = String(init?.body ?? '');
    const headers = init?.headers as Record<string, string>;
    const body = (raw.startsWith('{') ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw))) as Record<string, any>;
    const sha = (v: unknown) => createHash('sha256').update(String(v)).digest('base64url');
    switch (path) {
      case '/auth/email/start': state.challenge = body.challenge; return Response.json({ otpCell: 'eu', flowId: 'flow-1' });
      case '/auth/email/verify': return body.code === '12345678' && sha(body.verifier) === state.challenge ? Response.json({ ticket: 'pt-1', cell: 'eu' }) : Response.json({ error: 'CODE_INVALID' }, { status: 400 });
      case '/auth/complete': state.codeChallenge = body.codeChallenge; return body.ticket === 'pt-1' ? Response.json({ code: 'ac-1-0123456789abcdefghij' }) : Response.json({ error: 'TICKET_INVALID' }, { status: 400 });
      case '/oauth/token':
        if (body.grant_type === 'authorization_code' ? sha(body.code_verifier) !== state.codeChallenge : state.revoked || body.refresh_token !== `rt-${state.generation}`) return Response.json({ error: 'invalid_grant' }, { status: 400 });
        state.generation++; state.revoked = false;
        return Response.json({ access_token: token(state.generation), refresh_token: `rt-${state.generation}`, expires_in: 900, session_kind: 'untrusted' });
      case '/oauth/revoke': state.revoked ||= body.token === `rt-${state.generation}`; return Response.json({});
      case '/graphql': break;
      default: return Response.json({}, { status: 404 });
    }
    if (state.revoked || headers['x-authorization'] !== `Bearer ${token(state.generation)}`) return Response.json({ errors: [{ message: 'token refused', extensions: { code: 'UNAUTHENTICATED' } }] }, { status: 401 });
    const q = String(body.query), v = body.variables ?? {};
    const mine = (id: string) => posts.find((p) => p.id === id && !p.deleted);
    if (q.includes('createPost(')) { if (String(v.text).includes('forbidden')) return refuse('POST_REFUSED'); posts.push({ id: `eu_p${posts.length + 1}`, text: v.text, universe: v.universe }); return Response.json({ data: { createPost: posts.at(-1) } }); }
    if (q.includes('changePost(')) { const p = mine(v.postId); if (!p) return refuse('POST_NOT_FOUND'); p.text = v.text; return Response.json({ data: { changePost: p } }); }
    if (q.includes('deletePost(')) { const p = mine(v.postId ?? v.id); if (!p) return refuse('POST_NOT_FOUND'); p.deleted = true; return Response.json({ data: { deletePost: p } }); }
    if (q.includes('post(')) return Response.json({ data: { post: mine(v.id ?? v.postId) ?? null } });
    if (q.includes('requestAccountDeletion')) { state.deletionAsked = true; return Response.json({ data: { requestAccountDeletion: true } }); }
    if (q.includes('deletion')) return Response.json({ data: { me: { deletion: state.deletionAsked ? { requestedAt: '2026-10-23T10:00:00.000Z', effectiveAt: '2026-11-19T10:00:00.000Z' } : null } } });
    return Response.json({ data: { me: { id: ACCOUNT, tier: 'free', card: { handle: 'ada', name: null } } } });
  }) as typeof fetch });
  return { h, posts, state };
}

describe('a person, from the sign-in to the sign-out', () => {
  it('signs in with a code, publishes, corrects, deletes, and is signed out for good', async () => {
    const { h, posts, state } = person();
    expect(await h.run('--env', 'dev', 'posts', 'create', 'Too soon', '--in', '%paris', '--json')).toBe(3);
    expect(code(h)).toBe('SIGN_IN_REQUIRED');
    expect(await h.run('--env', 'dev', 'login', '--email', 'ada@example.com', '--json')).toBe(0);
    expect(await h.run('login', '--email', 'ada@example.com', '--code', '00000000', '--json')).toBe(1);
    expect(code(h)).toBe('CODE_INVALID');
    expect(await h.run('login', '--email', 'ada@example.com', '--code', '12345678', '--json')).toBe(0);

    expect(await h.run('posts', 'create', 'First post', '--in', '%paris', '--json')).toBe(0);
    const { id } = last<{ id: string }>(h);
    // Refused by the platform: told with its code, nothing published.
    expect(await h.run('posts', 'create', 'a forbidden text', '--in', '%paris', '--json')).toBe(1);
    expect(code(h)).toBe('POST_REFUSED');
    expect(posts).toHaveLength(1);
    // The token of 15 minutes ended meanwhile: renewed without a word.
    h.clock.now += 20 * 60_000;
    expect(await h.run('posts', 'edit', id, 'First post, corrected', '--json')).toBe(0);
    expect(state.generation).toBe(2);
    expect(posts[0].text).toBe('First post, corrected');
    expect(await h.run('posts', 'delete', id, '--yes', '--json')).toBe(0);
    expect(posts[0].deleted).toBe(true);
    expect(await h.run('posts', 'delete', id, '--yes', '--json')).toBe(1);
    expect(code(h)).toBe('POST_NOT_FOUND');

    expect(await h.run('logout', '--json')).toBe(0);
    expect(last(h)).toMatchObject({ signedOut: true, revoked: true });
    expect(state.revoked).toBe(true);
    expect(await h.run('whoami', '--json')).toBe(3);
    expect(code(h)).toBe('SIGN_IN_REQUIRED');
    expect(h.all()).not.toMatch(/rt-\d|\.sig/);
  });

  it('asks for the deletion of the account and reads when it takes effect', async () => {
    const { h, state } = person();
    expect(await h.run('--env', 'dev', 'login', '--email', 'ada@example.com', '--json')).toBe(0);
    expect(await h.run('login', '--email', 'ada@example.com', '--code', '12345678', '--json')).toBe(0);
    expect(await h.run('me', 'delete', 'confirm', '--json')).toBe(1);
    expect(code(h)).toBe('ACCOUNT_DELETION_NOT_REQUESTED');
    expect(await h.run('me', 'delete', 'ada', '--json')).toBe(2);
    expect(state.deletionAsked).toBe(false);
    expect(await h.run('me', 'delete', 'ada', '--yes', '--json')).toBe(0);
    expect(await h.run('me', 'delete', 'confirm', '--json')).toBe(0);
    expect(last(h)).toEqual({ requestedAt: '2026-10-23T10:00:00.000Z', effectiveAt: '2026-11-19T10:00:00.000Z' });
  });
});
