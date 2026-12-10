// share (D-888 brick A, D-891; lot C1 of the public pages): the canonical URL of a post, a universe, a universe event or a
// profile (by its account id, a @handle resolved), on the web host of the public pages of the environment.
import { describe, expect, it } from 'vitest';
import { sharedPath } from '../src/commands/share.js';
import { last } from './helpers.js';
import { scripted } from './scripted.js';

describe('share', () => {
  it('the path of each kind', () => {
    expect(sharedPath('p-1')).toEqual({ kind: 'post', path: '/p/p-1' });
    expect(sharedPath('%paris/velo')).toEqual({ kind: 'universe', path: '/u/paris/velo' });
    expect(sharedPath('%zürich').path).toBe('/u/z%C3%BCrich');
    expect(sharedPath('%paris*event!id=ev-1')).toEqual({ kind: 'event', path: '/u/paris/e/event/i/ev-1' });
    expect(sharedPath('ev-1', 'event', '%paris/velo').path).toBe('/u/paris/velo/e/event/i/ev-1');
    expect(sharedPath('acc-1', 'profile')).toEqual({ kind: 'profile', path: '/accounts/acc-1' });
    expect(sharedPath('%team-fra.')).toMatchObject({ path: '/u/team-fra.', private: true });
  });
  it('refuses what is not a target', () => {
    expect(() => sharedPath('ev-1', 'event')).toThrow(/--universe/);
    expect(() => sharedPath('%paris#tag')).toThrow(/universe/);
    expect(() => sharedPath('a/b')).toThrow(/an id/);
  });
  it('a post: its URL on the site of the environment (production: break.rocks, never the beta host), nothing read', async () => {
    const { h, calls } = scripted();
    expect(await h.run('share', 'p-1')).toBe(0);
    expect(calls).toEqual([]);
    expect(h.lines).toEqual(['https://break.rocks/p/p-1']);
  });
  it('a profile by @handle: resolved to its account id', async () => {
    const { h, calls } = scripted({ accountByHandle: { id: 'eu-ada' } });
    expect(await h.run('--json', 'share', '@ada')).toBe(0);
    expect(calls[0]).toMatchObject({ field: 'accountByHandle', variables: { h: 'ada' } });
    expect(last(h)).toMatchObject({ kind: 'profile', url: 'https://break.rocks/accounts/eu-ada', path: '/accounts/eu-ada' });
  });
  it('a private universe: its link, told without a public page', async () => {
    const { h } = scripted();
    expect(await h.run('share', '%team-fra.')).toBe(0);
    expect(h.lines.join('\n')).toContain('no public page');
  });
});
