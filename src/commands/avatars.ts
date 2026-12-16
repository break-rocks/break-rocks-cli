// The living map avatars (specs features/map/map-effects.feature, portrait-generator.feature,
// features/universes/universe-wardrobe.feature, contracts/map.md § Generated portraits, effects and portrait marks): the map
// effects (the catalog, those held and worn, a map emote, the included effects of Plus and Premium, the mute of another
// person's effects), the effect collections on sale (EFFECT_SALES_NOT_OPEN while not sold), the universe map effects of a
// universe, the portrait generator's quota and the generated portrait, the universe wardrobe of a universe and one's universe
// outfits. Nothing here pays: an effect collection is bought in the apps. The map reads (map locatable, map presences, map
// live-share positions) answer each person's portrait, marks and effects.
import { apiCommand } from '../api/command.js';
import { doneText, listText, pageText } from './shared.js';

type Effect = { id: string; kind: string; name: string; included?: boolean; collectionId?: string | null };
type Shown = { ring?: string | null; aura?: string | null; emote?: string | null; emoteEndsAt?: string | null; still?: boolean };
type MyEffects = { held?: Effect[]; shown?: Shown; includedLeft?: number; emotesToday?: number } | null;

const effectLine = (e: Effect) => `${e.id}  ${e.kind}  ${e.name}${e.included ? '  included' : ''}${e.collectionId ? `  collection ${e.collectionId}` : ''}`;
const shownText = (s: Shown | undefined) => `worn: ring ${s?.ring ?? '-'}, aura ${s?.aura ?? '-'}; emote ${s?.emote ? `${s.emote} until ${s.emoteEndsAt ?? '-'}` : '-'}`;
const myEffectsText = (r: unknown) => {
  const m = r as MyEffects;
  if (!m) return '(none)';
  return [shownText(m.shown), `included effects left this month: ${m.includedLeft ?? 0}`, `map emotes today: ${m.emotesToday ?? 0}`, 'held:', listText(effectLine)(m.held)].join('\n');
};
const accountLine = (a: { handle?: string; id?: string }) => (a.handle ? `@${a.handle}` : a.id ?? '?');

// ---- Map effects ----

export const effectsCatalog = apiCommand({
  name: 'map effects catalog', summary: 'The map effects of the catalog', kind: 'query', op: 'mapEffectCatalog',
  description: 'The ring effects, auras and map emotes of the catalog, named in --language. MAP_EFFECTS_NOT_OPEN while the map effects are closed.',
  text: pageText(effectLine), examples: ['breakrocks map effects catalog', 'breakrocks map effects catalog --language fr --json'],
});
export const effectsShow = apiCommand({
  name: 'map effects show', summary: 'Your map effects: held, worn, your map emote', kind: 'query', op: 'myMapEffects',
  description: 'The map effects you hold, the ring effect and the aura you wear, the map emote you sent and until when, the included effects left this month, the map emotes sent today.',
  text: myEffectsText, examples: ['breakrocks map effects show'],
});
export const effectsWear = apiCommand({
  name: 'map effects wear', summary: 'Wear a ring effect and an aura you hold, or none', kind: 'mutation', op: 'wearMapEffects', rename: { ringId: 'ring', auraId: 'aura' },
  description: 'One ring effect and one aura at most, among those you hold; one left out is taken off (none given: both taken off). Refusals: MAP_EFFECTS_NOT_OPEN, MAP_EFFECT_NOT_HELD, MAP_EFFECT_KIND_INVALID, DELEGATED_AGENT_NOT_ALLOWED.',
  descriptions: { ring: 'The ring effect (its id, map effects catalog)', aura: 'The aura (its id)' }, dry: true,
  text: myEffectsText, examples: ['breakrocks map effects wear --ring <effect id> --aura <effect id>', 'breakrocks map effects wear'],
});
export const effectsEmote = apiCommand({
  name: 'map effects emote', summary: 'Send a map emote you hold, shown 30 minutes', kind: 'mutation', op: 'sendMapEmote', positionals: ['effectId'],
  description: 'Shown on your map portrait for 30 minutes, 10 a UTC day (MAP_EMOTE_LIMIT_REACHED). Refusals: MAP_EFFECT_NOT_HELD, MAP_EFFECT_KIND_INVALID, DELEGATED_AGENT_NOT_ALLOWED.',
  descriptions: { effectId: 'The map emote (its id)' }, dry: true, text: myEffectsText, examples: ['breakrocks map effects emote <effect id>'],
});
export const effectsAddIncluded = apiCommand({
  name: 'map effects add-included', summary: 'Add an included effect of the month (Plus, Premium)', kind: 'mutation', op: 'addIncludedEffect', positionals: ['effectId'],
  description: '1 a month with Plus, 3 with Premium; worn while the paid tier is in force. Refusals: INCLUDED_EFFECTS_TIER_REQUIRED, INCLUDED_EFFECTS_USED.',
  descriptions: { effectId: 'The included effect (its id)' }, dry: true, text: myEffectsText, examples: ['breakrocks map effects add-included <effect id>'],
});
const mute = (muted: boolean) => apiCommand({
  name: `map effects ${muted ? 'mute' : 'unmute'}`, summary: muted ? 'Mute the map effects of a person, never told' : 'See the map effects of a person again',
  kind: 'mutation', op: 'setMapEffectsMuted', fixed: { muted }, positionals: ['account'], rename: { accountId: 'account' },
  description: muted ? 'Their map effects are no longer drawn for you; they are never told. 1,000 accounts at most (MAP_EFFECTS_MUTED_FULL).' : 'Their map effects are drawn for you again.',
  descriptions: { account: 'The account: @handle or its id' }, text: doneText, examples: [`breakrocks map effects ${muted ? 'mute' : 'unmute'} @alice`],
});
export const effectsMute = mute(true);
export const effectsUnmute = mute(false);
export const effectsMuted = apiCommand({
  name: 'map effects muted', summary: 'The people whose map effects you mute', kind: 'query', op: 'myMutedMapEffects',
  text: pageText(accountLine), examples: ['breakrocks map effects muted', 'breakrocks map effects muted --all'],
});
type Collection = { id: string; name: string; rung: string; price: number; currency: string; held: boolean; effects?: Effect[] };
export const effectsCollections = apiCommand({
  name: 'map effects collections', summary: 'The effect collections on sale and their price', kind: 'query', op: 'effectCollections',
  description: 'The effect collections on sale, priced in your currency (the store price with --store). They are bought in the apps; EFFECT_SALES_NOT_OPEN while they are not sold.',
  text: pageText((c: Collection) => `${c.id}  ${c.name}  ${c.rung}  ${c.price} ${c.currency}${c.held ? '  held' : ''}`), examples: ['breakrocks map effects collections'],
});
export const universeMapEffects = apiCommand({
  name: 'universes map-effects', summary: 'Set the map effects drawn on the map of a universe', kind: 'mutation', op: 'setUniverseMapEffects', positionals: ['universe', 'value'],
  description: 'ALL (the default), STILL (drawn still) or NONE, on the map of that universe only, never on the map of Explore; by the leadership of a public universe, or the owner and the admins of a private one (UNIVERSE_MAP_EFFECTS_NOT_ALLOWED).',
  descriptions: { value: 'ALL, STILL or NONE' }, dry: true, text: (r) => String(r ?? '(none)'), examples: ['breakrocks universes map-effects %paris STILL'],
});

// ---- Portraits ----

export const portraitQuota = apiCommand({
  name: 'map portrait quota', summary: 'Your free portrait generations this month', kind: 'query', op: 'myPortraitQuota',
  text: (r) => { const q = r as { freePerMonth?: number; freeLeft?: number; resetsAt?: string } | null; return q ? `${q.freeLeft ?? 0} of ${q.freePerMonth ?? 0} free left, until ${q.resetsAt ?? '-'}` : '(none)'; },
  examples: ['breakrocks map portrait quota'],
});
export const portraitShow = apiCommand({
  name: 'map portrait show', summary: 'Your generated portrait, and whether the map shows it', kind: 'query', op: 'myGeneratedPortrait',
  description: 'The generated portrait you chose (its image, its alternative text) and whether it is your map portrait; none when you have none. PORTRAIT_GENERATOR_NOT_OPEN while the portrait generator is closed.',
  text: (r) => { const p = r as { portrait?: { id?: string; alt?: string }; isMapPortrait?: boolean } | null; return p ? `${p.portrait?.id ?? '?'}  ${p.portrait?.alt ?? ''}${p.isMapPortrait ? '  (your map portrait)' : ''}` : '(none)'; },
  examples: ['breakrocks map portrait show'],
});

// ---- Universe wardrobes ----

type Piece = { id: string; kind: string; state: string; image?: { name?: string } | null };
const pieceLine = (p: Piece) => `${p.id}  ${p.kind}  ${p.state}${p.image?.name ? `  ${p.image.name}` : ''}`;
export const universeWardrobe = apiCommand({
  name: 'universes wardrobe', summary: 'The universe wardrobe of a universe', kind: 'query', op: 'universeWardrobe', positionals: ['universe'],
  description: 'Its universe coat of arms, its ring color, its wardrobe pieces (30 at most), its universe map effects and, to its governance, the approved pieces it may add. WARDROBES_NOT_OPEN while the universe wardrobes are closed.',
  text: (r) => {
    const w = r as { universe?: string; coatOfArmsUrl?: string | null; ringColor?: string; mapEffects?: string; pieces?: Piece[]; approved?: Piece[] } | null;
    if (!w) return '(none)';
    return [`${w.universe}  ring color ${w.ringColor ?? '-'}  coat of arms ${w.coatOfArmsUrl ?? '-'}  map effects ${w.mapEffects ?? '-'}`, 'pieces:', listText(pieceLine)(w.pieces), ...(w.approved?.length ? ['approved, to add:', listText(pieceLine)(w.approved)] : [])].join('\n');
  },
  examples: ['breakrocks universes wardrobe %paris'],
});
export const outfits = apiCommand({
  name: 'map outfits', summary: 'Your universe outfits, and the one shown on Explore', kind: 'query', op: 'myUniverseOutfits',
  description: 'One universe outfit per universe (its coat of arms, its ring color, its frame and held object), and the universe of the one shown on the map of Explore. WARDROBES_NOT_OPEN while the universe wardrobes are closed.',
  text: (r) => {
    const o = r as { outfits?: { universe: string; coatOfArms?: boolean; ringColor?: boolean; frame?: Piece | null; heldObject?: Piece | null }[]; exploreUniverse?: string | null } | null;
    if (!o) return '(none)';
    const line = (x: NonNullable<typeof o.outfits>[number]) => `${x.universe}${x.coatOfArms ? '  coat of arms' : ''}${x.ringColor ? '  ring color' : ''}${x.frame ? `  frame ${x.frame.id}` : ''}${x.heldObject ? `  held object ${x.heldObject.id}` : ''}`;
    return [listText(line)(o.outfits), `shown on Explore: ${o.exploreUniverse ?? '-'}`].join('\n');
  },
  examples: ['breakrocks map outfits'],
});

export const avatarCommands = [effectsCatalog, effectsShow, effectsWear, effectsEmote, effectsAddIncluded, effectsMute, effectsUnmute, effectsMuted, effectsCollections, universeMapEffects, portraitQuota, portraitShow, universeWardrobe, outfits];
