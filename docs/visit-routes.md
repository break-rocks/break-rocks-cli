# Visit routes with your own AI

Your AI plans the visit; the CLI finds every stage on the map of Break Rocks, checks the visit experience, and
creates it, private, when you say `--yes`. You publish it yourself, when you want. The AI is yours, and so is its
cost: the CLI calls none.

```
experiences visit prompt  ->  your AI  ->  draft.json  ->  experiences visit build  ->  (choose)  ->  build --yes
```

The outputs below are examples: the places, their ids and their points are those of the map of your environment.
The reference of the commands and of the draft: README § Visit routes with your own AI. An agent that runs the
whole loop for you (Claude, Codex, a local model): `visit-routes/` of break-rocks-agents.

## Example 1: Paris in 5 days

### 1. The prompt

```sh
breakrocks experiences visit prompt --language fr --days 5 --area Paris \
  --request "Paris en 5 jours : monuments, musées, un marché pour déjeuner" \
  --bounds 48.815,2.224,48.902,2.470 --out prompt.md
```

`prompt.md` holds the task, the format of the visit draft, the rules (real points of interest named as a map writes
them, the AI's own words, notes of 200 characters at most, no opening hours, prices or bookings, honest warnings),
an example, and what happens next. Give it to your AI: paste it in a chat, or

```sh
claude -p "$(cat prompt.md)" > paris.json                 # Claude Code
codex exec --skip-git-repo-check -s read-only "$(cat prompt.md)" > paris.json   # Codex
ollama run llama3.1 "$(cat prompt.md)" > paris.json       # a local model
```

### 2. The draft your AI answers

```json
{
  "format": "breakrocks.visit-draft/1",
  "name": "paris-in-5-days",
  "language": "fr",
  "bounds": "48.815,2.224,48.902,2.470",
  "days": 5,
  "order": "SUGGESTED",
  "title": { "fr": "Paris en 5 jours : monuments et musées", "en": "Paris in 5 days: monuments and museums" },
  "instruction": {
    "fr": "Cinq journées à pied, quatre étapes par jour, de l'île de la Cité à Montmartre. L'ordre est suggéré, pas imposé. Vérifiez horaires et réservations avant d'y aller : les lieux changent.",
    "en": "Five days on foot, four stages a day, from the Île de la Cité to Montmartre. The order is suggested, not required. Check opening times and bookings before you go: places change."
  },
  "warnings": ["PHYSICAL_EFFORT"],
  "stages": [
    { "name": "Cathédrale Notre-Dame de Paris", "wikidata": "Q2981", "radiusMetres": 120,
      "note": { "fr": "Jour 1. Faites le tour par le square Jean-XXIII pour voir le chevet.", "en": "Day 1. Walk round through the Square Jean-XXIII to see the apse." } },
    { "name": "Sainte-Chapelle", "note": { "fr": "Jour 1. Venez par temps clair : la lumière fait les vitraux.", "en": "Day 1. Come on a bright day: the light makes the stained glass." } },
    { "name": "Conciergerie", "note": { "fr": "Jour 1. L'ancien palais royal, devenu prison sous la Révolution.", "en": "Day 1. The former royal palace, a prison during the Revolution." } },
    { "name": "Pont Neuf", "note": { "fr": "Jour 1. Le plus vieux pont de Paris, malgré son nom.", "en": "Day 1. The oldest bridge in Paris, whatever its name says." } },
    { "name": "Musée du Louvre", "wikidata": "Q19675", "radiusMetres": 200, "note": { "fr": "Jour 2. Choisissez une aile plutôt que de tout voir.", "en": "Day 2. Pick one wing rather than trying to see it all." } },
    { "name": "Jardin des Tuileries", "radiusMetres": 200, "note": { "fr": "Jour 2. Une pause entre deux musées, au bord des bassins.", "en": "Day 2. A break between two museums, by the ponds." } },
    { "name": "Tour Eiffel", "wikidata": "Q243", "radiusMetres": 150, "note": { "fr": "Jour 3. Le Champ-de-Mars offre le meilleur recul pour la photo.", "en": "Day 3. The Champ-de-Mars gives the best distance for a photo." } },
    { "name": "Basilique du Sacré-Cœur", "radiusMetres": 100, "note": { "fr": "Jour 4. Montez tôt le matin, avant la foule.", "en": "Day 4. Go up early in the morning, before the crowds." } },
    { "name": "Musée de Montmartre", "optional": true },
    { "name": "Place des Vosges", "radiusMetres": 100, "note": { "fr": "Jour 5. La plus ancienne place planifiée de la ville, pour finir.", "en": "Day 5. The oldest planned square in the city, to end with." } }
  ]
}
```

(Shortened here; the whole 20-stage draft is `visit-routes/examples/paris-5-days/draft.json` of break-rocks-agents.) There is no
field for a day: the notes say "Day 1", and the order of the stages does the rest.

### 3. The map: a dry run

```sh
breakrocks experiences visit build paris.json
```

Each stage is searched on the map within the box, in French (the `language` of the draft). Nothing is created:

```
paris.json: 9 of 10 stages on the map (48.815,2.224,48.902,2.470, names in fr)
1. Cathédrale Notre-Dame de Paris (Q2981): found
     Cathédrale Notre-Dame de Paris, amenity:place_of_worship  placeId "<id>"  48.853,2.3499
…
8. Basilique du Sacré-Cœur: ambiguous, 2 places of the map are named "Basilique du Sacré-Cœur" within the area
     set "placeId" in this stage of the draft to one of:
     - Basilique du Sacré-Cœur, amenity:place_of_worship  placeId "<id 1>"  48.8867,2.3431
     - Basilique du Sacré-Cœur, tourism:viewpoint  placeId "<id 2>"  48.8863,2.3430
…
Nothing checked nor created: choose or rename the stages above in the draft, then run it again.
```

(The ids and the points are the map's; `<id>` stands for them here.) Exit 1. Choose: copy the `placeId` of the right
place into the stage, `{ "name": "Basilique du Sacré-Cœur", "placeId": "<id 1>", … }`, or write the name as the map
writes it, or remove the stage. A `placeId` is kept only when the map answers it for that name in that box: it can
never point somewhere else.

Run it again: every stage found, then the check of the platform (`checkExperience`, which writes nothing):

```
paris.json: 10 of 10 stages on the map (48.815,2.224,48.902,2.470, names in fr)
…
paris.json: OK, would create @alice*paris-in-5-days as PRIVATE (dry run: nothing written)
Dry run: nothing created. Run it again with --yes to create the visit experience, private.
```

### 4. Create it, private

```sh
breakrocks experiences visit build paris.json --yes --out paris.visit.json
```

```
created @alice*paris-in-5-days [<experience id>], version 1.0, PRIVATE
Private: publishing it stays your own gesture (breakrocks experiences publish <experience id> --visibility PUBLIC, after its experience check).
```

`paris.visit.json` is the visit experience document itself (visit/1): `experiences check` and `experiences import
--update` read it, for a later change.

## Example 2: a 2-hour walk in Lisbon, for an AI or an agent (`--json`)

A draft in English only, in a strict order:

```json
{
  "format": "breakrocks.visit-draft/1",
  "name": "lisbon-alfama-2-hours",
  "bounds": "38.705,-9.140,38.720,-9.125",
  "days": 1,
  "order": "STRICT",
  "title": { "en": "Lisbon: Alfama in two hours" },
  "instruction": { "en": "A two-hour walk uphill, from the cathedral to the castle, viewpoint after viewpoint. Steep lanes and stairs: wear good shoes. Check opening times before you go." },
  "warnings": ["PHYSICAL_EFFORT"],
  "stages": [
    { "name": "Sé de Lisboa", "note": { "en": "Start here: look for the rose window above the door." } },
    { "name": "Miradouro de Santa Luzia", "radiusMetres": 40, "note": { "en": "Tiled panels and the river below." } },
    { "name": "Miradouro das Portas do Sol", "radiusMetres": 40, "note": { "en": "The roofs of Alfama down to the water." } },
    { "name": "Castelo de São Jorge", "radiusMetres": 150, "note": { "en": "Walk the ramparts for the widest view of the city." } }
  ]
}
```

```sh
breakrocks experiences visit build lisbon.json --json
```

The answer an AI reads (shortened):

```json
{
  "result": "unresolved",
  "resolved": 3,
  "total": 4,
  "stages": [
    { "stage": 0, "name": "Sé de Lisboa", "status": "found", "place": { "id": "<id>", "name": "Sé de Lisboa", "point": { "lat": 38.7097, "lon": -9.1335 } } },
    { "stage": 3, "name": "Castelo de São Jorge", "status": "ambiguous",
      "reason": "no place of the map is named exactly \"Castelo de São Jorge\" within the area; 2 come close",
      "candidates": [
        { "id": "<id 1>", "name": "Castelo de São Jorge - Bilheteira", "kind": "tourism:information", "point": { "lat": 38.7133, "lon": -9.1337 } },
        { "id": "<id 2>", "name": "Miradouro do Castelo de São Jorge", "kind": "tourism:viewpoint", "point": { "lat": 38.7136, "lon": -9.1334 } }
      ] }
  ]
}
```

| `result` | Exit | What to do |
|---|---|---|
| `invalid` | 1 | the draft is not one: fix what `draftProblems` points at (`/openingHours`: no such field) |
| `unresolved` | 1 | ask the person to choose among `candidates` (their `placeId`), rename, or drop the stage; never choose for them |
| `refused` | 1 | the visit experience document has problems (`problems`, pointers into the document: `/visit/stages/2/note/en`) |
| `checked` | 0 | dry run passed: show the person, and create with `--yes` only after their yes |
| `created` | 0 | private; `experience.address` and `experience.id` |

Through MCP (`breakrocks mcp`), the same as tools: `breakrocks_experiences_visit_prompt` (or the prompt
`visit-route-prompt`), then `breakrocks_experiences_visit_build` with `"draft"` the JSON text of the draft (no file
needed), and `"yes": true` only after the person's yes.

## What the CLI never does

- Choose a place: an ambiguous stage is the person's choice.
- Publish: the visit experience is created PRIVATE; a delegated agent can never make it public.
- Call an AI, or the visit generator of the platform.
- Trust a name or a point of the AI: the names, ids and points of the stages are the map's.

## Limits

- The places search serves no Wikidata id yet: `wikidata` is shown to help the choice, never used to decide.
- 30 stages and 30 days at most (visit/1); one search per stage; the usual limits of the account (20 experiences
  created a day).
- The opening hours, prices and accessibility of the places are never written: check them before you go.
