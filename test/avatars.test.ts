// The living map avatars: the map effects (catalog, show, wear, emote, mute), the portrait generator's quota, the universe
// wardrobe with its universe map effects and the outfits, on a scripted server.
import { describe, expect, it } from 'vitest';
import { last } from './helpers.js';
import { scripted, UUID_V7 } from './scripted.js';

const RING = { id: 'fx_ring1', kind: 'RING', name: 'Ember ring', baseUrl: 'https://media.test/fx/ring1/', included: false, collectionId: 'col1' };
const SHOWN = { ring: 'fx_ring1', aura: null, emote: null, emoteEndsAt: null, still: false };
const MINE = { held: [RING], shown: SHOWN, includedLeft: 0, emotesToday: 0 };

describe('map effects', () => {
  it('catalog reads mapEffectCatalog, one line a map effect', async () => {
    const { h, calls } = scripted({ mapEffectCatalog: { items: [RING], next: null } });
    expect(await h.run('map', 'effects', 'catalog')).toBe(0);
    expect(calls[0].field).toBe('mapEffectCatalog');
    expect(h.lines.join('\n')).toBe('fx_ring1  RING  Ember ring  collection col1');
  });
  it('wear sends wearMapEffects with the ring and the aura under their names; none given takes both off', async () => {
    const { h, calls } = scripted({ wearMapEffects: MINE });
    expect(await h.run('map', 'effects', 'wear', '--ring', 'fx_ring1')).toBe(0);
    expect(calls[0]).toMatchObject({ field: 'wearMapEffects', variables: { ringId: 'fx_ring1' } });
    expect(calls[0].variables.requestId).toMatch(UUID_V7);
    expect(h.lines.join('\n')).toContain('worn: ring fx_ring1, aura -');
    expect(await h.run('map', 'effects', 'wear', '--json')).toBe(0);
    expect(calls[1].variables).not.toHaveProperty('ringId');
    expect(last(h)).toMatchObject({ shown: SHOWN });
  });
  it('emote sends sendMapEmote with the effect', async () => {
    const { h, calls } = scripted({ sendMapEmote: MINE });
    expect(await h.run('map', 'effects', 'emote', 'fx_wave')).toBe(0);
    expect(calls[0]).toMatchObject({ field: 'sendMapEmote', variables: { effectId: 'fx_wave' } });
  });
  it('mute and unmute send setMapEffectsMuted for an account given by its handle', async () => {
    const { h, calls } = scripted({ accountByHandle: { id: 'eu_b' }, setMapEffectsMuted: (v: { muted: boolean }) => v.muted });
    expect(await h.run('map', 'effects', 'mute', '@bob', '--json')).toBe(0);
    expect(calls.map((c) => c.field)).toEqual(['accountByHandle', 'setMapEffectsMuted']);
    expect(calls[1].variables).toMatchObject({ accountId: 'eu_b', muted: true });
    expect(last(h)).toBe(true);
    expect(await h.run('map', 'effects', 'unmute', '@bob')).toBe(0);
    expect(calls[3].variables).toMatchObject({ accountId: 'eu_b', muted: false });
  });
  it('muted lists the accounts by their handle', async () => {
    const { h } = scripted({ myMutedMapEffects: { items: [{ id: 'eu_b', handle: 'bob' }], next: null } });
    expect(await h.run('map', 'effects', 'muted')).toBe(0);
    expect(h.lines.join('\n')).toBe('@bob');
  });
});

describe('portraits, wardrobes and outfits', () => {
  it('portrait quota reads myPortraitQuota', async () => {
    const { h, calls } = scripted({ myPortraitQuota: { freePerMonth: 3, freeLeft: 2, resetsAt: '2027-01-01T00:00:00.000Z' } });
    expect(await h.run('map', 'portrait', 'quota')).toBe(0);
    expect(calls[0].field).toBe('myPortraitQuota');
    expect(h.lines.join('\n')).toBe('2 of 3 free left, until 2027-01-01T00:00:00.000Z');
  });
  it('universes wardrobe reads universeWardrobe with its universe map effects', async () => {
    const { h, calls } = scripted({ universeWardrobe: { universe: '%paris', coatOfArmsUrl: null, ringColor: '#1E90FF', pieces: [], approved: [], mapEffects: 'STILL' } });
    expect(await h.run('universes', 'wardrobe', '%paris')).toBe(0);
    expect(calls[0]).toMatchObject({ field: 'universeWardrobe', variables: { universe: '%paris' } });
    expect(calls[0].query).toContain('mapEffects');
    expect(h.lines.join('\n')).toContain('%paris  ring color #1E90FF  coat of arms -  map effects STILL');
  });
  it('universes map-effects sends setUniverseMapEffects; --dry-run sends nothing', async () => {
    const { h, calls } = scripted({ setUniverseMapEffects: 'NONE' });
    expect(await h.run('universes', 'map-effects', '%paris', 'NONE', '--dry-run')).toBe(0);
    expect(calls).toEqual([]);
    expect(await h.run('universes', 'map-effects', '%paris', 'NONE')).toBe(0);
    expect(calls[0]).toMatchObject({ field: 'setUniverseMapEffects', variables: { universe: '%paris', value: 'NONE' } });
  });
  it('map outfits reads myUniverseOutfits', async () => {
    const { h } = scripted({ myUniverseOutfits: { outfits: [{ universe: '%paris', coatOfArms: true, ringColor: false, frame: null, heldObject: null }], exploreUniverse: '%paris' } });
    expect(await h.run('map', 'outfits')).toBe(0);
    expect(h.lines.join('\n')).toBe('%paris  coat of arms\nshown on Explore: %paris');
  });
});
