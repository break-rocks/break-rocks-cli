# Removing the former API layer

The CLI was written against the former API contract (API v2, specs v192.15.0). Since that backend was retired, every
request of a command written against it goes through a translation layer at run time: its document is fitted to the
schema the server serves, a field the server lacks is left out and answered `null`, and a few operations are rewritten by
an adapter. This document tracks how that layer goes away, group by group, with no change for the user: same commands,
options, outputs (`--json` included), output schemas (`breakrocks schema`, the MCP tools) and exit codes.

## What the layer is

| Part | Size | Role |
|---|---|---|
| `schema/api-v2/*.graphql` | 30,793 lines (21 files) | The copy of the former contract, frozen, shrinking |
| `src/api/schema.generated.ts` | 228 KB (one line) | Its compact form (`npm run gen:schema`) |
| `src/sulfur/fit.ts`, `src/api/tokens.ts` | 351 lines | Fits a document to the served schema, fills what it left out |
| `src/sulfur/talc.ts` | 453 lines | The seam: sends fitted documents, 23 adapters, the proposal guards, the message id retry |
| `scripts/gen-schema.mjs` | 35 lines | Generates the compact form |
| `scripts/sulfur-table.ts`, `scripts/sulfur-verified.ts`, `docs/sulfur.md` | 1,096 lines | The table of each command on the server |
| `scripts/prune-former-contract.ts` | 100 lines | Shrinks the copy as commands move (below) |

What stays: `schema/sulfur/server.graphql` (the served schema), `src/sulfur/schema.generated.ts`,
`scripts/gen-sulfur-schema.mjs`, `scripts/gen-schema-lib.mjs` (shared by both generators), `src/api/graphql.ts` and
`src/api/command.ts` (they read either schema).

## The state of the commands

681 commands. **Translated**: written against the former contract, sent through the fit. **Adapted**: an adapter of the
seam rewrites one of their operations. **Served**: written against the served schema, sent as they are. **Direct**: the
server's own auth or REST routes. **Offline**: no request. **Not available**: answer `NOT_AVAILABLE` (the server does not
serve their operation).

| Domain | Translated | Adapted | Served | Direct | Offline | Not available | Total |
|---|---|---|---|---|---|---|---|
| account | 40 | 6 | | 4 | | | 50 |
| agents | 17 | 1 | | 7 | 7 | 1 | 33 |
| content | 81 | 6 | | | | | 87 |
| events | 38 | | | | 2 | | 40 |
| explore | 28 | 9 | | | | | 37 |
| governance | 74 | 1 | | | | | 75 |
| look | 36 | 2 | | | 4 | 1 | 43 |
| map | 59 | 1 | | | | | 60 |
| money | 36 | | | | | | 36 |
| talk | 94 | 9 | 14 (`memes`) | | | | 117 |
| tools | 5 | | | 1 | 13 | | 19 |
| universes | 80 | 2 | | | | 2 | 84 |
| **All** | **588** | **37** | **14** | **12** | **26** | **4** | **681** |

The per-command detail is the table of [sulfur.md](sulfur.md) (`npx tsx scripts/sulfur-table.ts`); a migrated command
reads "written against the served schema" there. A few "translated" commands send only hand-written requests of the
server (the media upload): the table's scan does not see them.

## Done

1. **Dead code of the former contract.** 132 operations no command sends (and that the server serves, so `doctor`
   counts the same operations as before) and 92 types no operation left reaches are gone from the copy;
   `theme-versions.graphql` went with them. `npm run update:schema` no longer copies the former contract (it still
   copies `schema/experiences/`): the copy only shrinks.
2. **Group 1, `memes` (14 commands, 14 operations).** Written against the served schema (`served` in `apiCommand`,
   `sulfurApi` for the two hand-written commands). The served `AccountRef` has two fields more than the former one
   (`name`, `agent`) and its fields in another order: the commands read a view of the served schema
   (`SERVED.view({ AccountRef: [...], Image: [...] })`) that keeps their documents, answers and output schemas byte for
   byte. The 14 operations and the five types only they used are gone from `memes.graphql` (`Meme` stays: messages and
   posts carry one).

Together: 3,282 lines of the copy (34,075 → 30,793) and 25 KB of generated code (253 KB → 228 KB).

## How a group moves

1. Snapshot before: for each command of the group, its `input`, `output`, `api`, and the documents it sends and the
   result it gives against a scripted server (`test/scripted.ts`).
2. Mark its `apiCommand` definitions `served: true`; turn its `api(...)` calls into `sulfurApi(...)` and its
   `selection(...)` into `SERVED.selection(...)`.
3. Where a served type differs from the former one (a field more, another order, another type), read a view:
   `SERVED.view({ Type: [the former fields, in their order] })`, passed as `served`. Where an argument differs (its name,
   its type), rename or map it in the command: the translation did it before.
4. A command with an adapter (`ADAPTERS` in `src/sulfur/talc.ts`) takes the adapter's requests into its own `run`, and
   the adapter goes.
5. Snapshot after: identical. Then `npm run prune:former-contract -- --write`, `npm run gen:schema`, the counts of
   `test/api.test.ts`, `npx tsx scripts/sulfur-table.ts --write`, and `npm run check`.

## What is left, in order

Each group is a top-level command group; the operations are those of the former contract it sends (a shared operation
counts in each group). Smallest first: each one removes its operations from the copy, and the types that only they
used.

| Order | Group | Commands | Operations | Adapted | Note |
|---|---|---|---|---|---|
| 2 | `gems` | 7 | 7 | 0 | Its own file, `gems.graphql` (452 lines): only `GemAmount` and two enums stay, read by `lives` and notifications |
| 3 | `lives` | 6 | 6 | 0 | Its own file, `lives.graphql` (677 lines) |
| 4 | `search`, `links`, `usage` | 4 | 7 | 0 | |
| 5 | `jury`, `polls`, `gift-codes` | 15 | 14 | 0 | |
| 6 | `operator`, `agents` | 14 | 13 | 1 | Next to the REST routes and the server's own auth |
| 7 | `drafts`, `interests`, `connections` | 20 | 19 | 1 | `connections request`: the message id retry of the seam |
| 8 | `videos`, `subscription`, `accounts` | 29 | 25 | 8 | `accounts`: the follow, block, mute and account adapters |
| 9 | `routes`, `events`, `my-places` | 37 | 37 | 1 | |
| 10 | `proposals`, `ads`, `explore` | 39 | 40 | 1 | `proposals file`: the guards of the proposal kinds |
| 11 | `moderation`, `playlists`, `experiences` | 68 | 63 | 1 | |
| 12 | `map`, `posts` | 70 | 62 | 4 | `posts`: the media upload and the clip feed |
| 13 | `look`, `discussions` | 84 | 64 | 3 | The theme and the message removal adapters |
| 14 | `governance`, `me` | 85 | 78 | 7 | `me`: the e-mail change, the deletion and the profile adapters |
| 15 | `messages` | 52 | 44 | 8 | Messages keyed by their discussion; the message id retry |
| 16 | `universes` | 82 | 71 | 2 | The largest; last before the end |

Sixteen more commands send only hand-written requests the table's scan does not attribute (`agents list`,
`discussions send`, `messages groups send`, `map boundary`, `share`…): each moves with its group.

Then the end, once no command sends an operation of the former contract:

- remove `schema/api-v2/` (what is left: the operations the server does not serve, counted by `doctor`, and nothing
  else), `src/api/schema.generated.ts`, `scripts/gen-schema.mjs`, `scripts/prune-former-contract.ts`, `src/sulfur/fit.ts`,
  `src/api/tokens.ts`, the translation part of `src/sulfur/talc.ts` (its helpers used by commands move next to them),
  `api()` of `src/session.ts` (every command uses `sulfurApi`), `scripts/sulfur-table.ts`, `scripts/sulfur-verified.ts`
  and the table of `docs/sulfur.md`;
- `doctor`'s check `operations` and its `missingOperations` and `replacedOperations` count the operations of the former
  contract the server does not serve: removing them changes `doctor`'s output, a decision of its own.

Size of what is left: about 30,800 lines of the copy, 228 KB of generated code and about 1,900 lines of hand-written
code, scripts and table.
