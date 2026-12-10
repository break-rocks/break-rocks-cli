// share: the canonical URL of a post, a universe, a universe event or a profile (D-888 brick A, D-891; lot C1 of
// local/reframing/public-pages-d888.md; contracts/public-pages.md § Paths, urls.md § Places), the URL every app shares: one
// URL for everyone, the public page to a person who is not signed in (where the public pages are open), the app to an
// account. A profile is shared by its account id (/accounts/<id>, a link that survives a change of handle), never by its
// handle: a @handle given is resolved to its id first. Nothing else is read; nothing is written.
import { accountIdOf } from '../api/command.js';
import type { Context } from '../context.js';
import { usageError } from '../errors.js';
import type { Command } from '../registry.js';
import { object, str } from '../schema.js';
import { SULFUR_SITES } from '../sulfur/http.js';

export const SHARE_KINDS = ['post', 'universe', 'event', 'profile'] as const;
export type ShareKind = (typeof SHARE_KINDS)[number];
type ShareInput = { target: string; kind?: ShareKind; universe?: string };
type Shared = { kind: ShareKind; url: string; path: string; private?: boolean };

/**
 * The web host of the public pages of the environment: break.rocks in production (the site, never the protected beta host),
 * <env>.break.rocks elsewhere; BREAKROCKS_PAGES_URL replaces it (a test, another host).
 */
export const pagesOrigin = (ctx: Context) => new URL(ctx.env.BREAKROCKS_PAGES_URL ?? `https://${SULFUR_SITES[ctx.profile().env]}`).origin;

/** The levels of a universe address (%paris/velo → ["paris", "velo"]); a malformed one refused. */
export function levelsOf(address: string): string[] {
  const a = address.trim().replace(/^%/, '');
  const levels = a.split('/');
  if (!a || levels.some((l) => !l || /[\s#@&*!?]/.test(l))) throw usageError('INVALID_INPUT', `${address}: a universe is %name or %name/sub`, { universe: address });
  return levels;
}
const universePath = (levels: string[]) => `/u/${levels.map(encodeURIComponent).join('/')}`;
const isPrivate = (levels: string[]) => levels[0].endsWith('.');

/** The kind and the path of what is shared, from the target and --kind (an address says its kind; a bare id is a post). */
export function sharedPath(target: string, kind?: ShareKind, universe?: string): { kind: ShareKind; path: string; private?: boolean } {
  const t = target.trim();
  // An experience instance address of a universe event: %paris*event!id=<id>.
  const instance = /^%([^*]+)\*event!id=([^!&\s]+)$/.exec(t);
  if (instance) {
    const levels = levelsOf(instance[1]);
    return { kind: 'event', path: `${universePath(levels)}/e/event/i/${encodeURIComponent(instance[2])}`, ...(isPrivate(levels) ? { private: true } : {}) };
  }
  const as = kind ?? (t.startsWith('%') ? 'universe' : t.startsWith('@') ? 'profile' : 'post');
  if (as === 'universe') { const levels = levelsOf(t); return { kind: as, path: universePath(levels), ...(isPrivate(levels) ? { private: true } : {}) }; }
  if (as === 'event') {
    if (!universe) throw usageError('INVALID_INPUT', 'An event by its id: give its universe (--universe %name), or its address %name*event!id=<id>');
    const levels = levelsOf(universe);
    return { kind: as, path: `${universePath(levels)}/e/event/i/${encodeURIComponent(t)}`, ...(isPrivate(levels) ? { private: true } : {}) };
  }
  if (!t || /[\s/?#]/.test(t)) throw usageError('INVALID_INPUT', `${target}: an id`, { target });
  return { kind: as, path: as === 'post' ? `/p/${encodeURIComponent(t)}` : `/accounts/${encodeURIComponent(t)}` };
}

export const share: Command<ShareInput, Shared> = {
  name: 'share', summary: 'The link to share of a post, universe, event or profile',
  description: 'The canonical URL of a content, as every app shares it: /p/<post id>, /u/<path>, /u/<path>/e/event/i/<event id>, /accounts/<account id>. A person who is not signed in reads its public page there (where the public pages are open), an account the app. A profile is shared by its account id: a @handle is resolved to its id (the link keeps working after a change of handle). Nothing of a private universe has a public page: its link leads its members to the app. The target: a post id (by default), %universe, %universe*event!id=<id>, @handle; --kind says what a bare id is.',
  examples: ['breakrocks share 01a166cb-bfff-7237-81a6-fb564222fe97', 'breakrocks share %paris/velo', 'breakrocks share "%paris*event!id=01a166cb-bfff-7237-81a6-fb564222fe97"', 'breakrocks share ev-1 --kind event --universe %paris', 'breakrocks share @ada', 'breakrocks share 01a0f2d4-7a3e-7c11-9d2b-5be1c0a2d3e4 --kind profile'],
  input: object({
    target: str('What to share: a post id, %universe, %universe*event!id=<id>, @handle, or an id with --kind'),
    kind: str('What a bare id is: post (by default), event (with --universe) or profile', { enum: [...SHARE_KINDS] }),
    universe: str('The universe of an event given by its id (%name, %name/sub)'),
  }, ['target']),
  output: object({ kind: str('post, universe, event or profile'), url: str('The URL to share'), path: str('Its path') }),
  args: { positionals: ['target'] },
  run: async (ctx, i) => {
    let target = i.target;
    const asProfile = i.kind === 'profile' || (!i.kind && target.trim().startsWith('@'));
    if (asProfile) target = await accountIdOf(ctx, target);
    const shared = sharedPath(target, asProfile ? 'profile' : i.kind, i.universe);
    return { ...shared, url: `${pagesOrigin(ctx)}${shared.path}` };
  },
  text: (r) => (r.private ? `${r.url}\n(a private universe: no public page; its members open it in the app)` : r.url),
  quiet: (r) => r.url,
};

export const shareCommands = [share];
