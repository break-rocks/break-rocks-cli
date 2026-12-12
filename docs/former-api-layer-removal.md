# Removing the former API layer

The CLI was written against the former API contract (API v2, specs v192.15.0). Once that backend was retired, every
request of a command written against it went through a translation layer at run time: its document was fitted to the
schema the server serves, a field the server lacked was left out and answered `null`, and a few operations were
rewritten by an adapter. This document tracked how that layer went away.

**Status: done in 0.65.0.** Every command is written against the schema the server serves and sends its documents as
they are. The layer is removed.

## What was removed

| Part | Role |
|---|---|
| `schema/api-v2/*.graphql` (30,284 lines, 21 files) | The copy of the former contract |
| `src/api/schema.generated.ts` (224 KB), `scripts/gen-schema.mjs` | Its compact form and its generator |
| `src/sulfur/fit.ts`, `src/api/tokens.ts` | Fitted a document to the served schema, filled what it left out |
| `src/sulfur/former-api.ts` | The seam: sent fitted documents, 23 adapters, the proposal guards, the message id retry |
| `api()` of `src/session.ts` | The sender of the translated commands |
| `scripts/prune-former-contract.ts` | Shrank the copy as commands moved |
| `scripts/sulfur-table.ts`, `scripts/sulfur-verified.ts`, the table of `docs/sulfur.md` | The table of each command on the server |
| `doctor`'s check `operations` and its fields `missingOperations`, `replacedOperations`, `missingFields`, `missingDeprecatedFields` | Counted what the former contract had and the server lacked |

What stays: `schema/sulfur/server.graphql` (the served schema), `src/sulfur/schema.generated.ts`,
`scripts/gen-sulfur-schema.mjs`, `scripts/gen-schema-lib.mjs`, `src/api/graphql.ts` and `src/api/command.ts`. What the
seam did that still matters moved next to the commands or into `sulfurApi` (`src/sulfur/session.ts`):

- the message id retry: a message sent (`sendMessage`, `requestConnection`, `replyInThread`, `sendQuickPoll`) refused
  `MESSAGE_ID_INVALID` is sent again once with a fresh id (`redate` in `sulfurApi`);
- the adapters: each command does the server's operations itself (follow, unfollow, block, mute, the relation, the
  profile card, the e-mail change, the deletion read back, the message removal, the page publication, the clip feed,
  the theme deletion and publication, the quick poll's discussion, a place saved, the history pauses);
- the proposal guards: the server refuses the kinds it does not file itself (`PROPOSAL_KIND_NOT_AVAILABLE`).

The test harness (`test/helpers.ts`) validates every document a command sends against the served schema; a test of
`test/api.test.ts` checks the document of every operation command.

## How it went

1. **Dead code of the former contract**: 132 operations no command sent and 92 types no operation reached.
2. **Groups 1 to 4, byte for byte** (earlier in 0.65.0): `memes`, `gems`, `lives watch`, `lives allowance`, `links`,
   `usage`, through views of the served schema that kept their answers and output schemas the same.
3. **Everything else, in 0.65.0.** A view of the served schema can drop a field the server adds; it cannot bring back
   what the served schema does not have. Where the former type of an answer had fields the served one lacks (answered
   `null` by the translation), or described a field otherwise (a format, an enumeration, a nullable field said
   required), the command could not keep its output byte for byte. The decision: the output of every command follows
   the served schema, a minor version, with no double contract and no `null` standing for a field the server never
   answers. The visible changes are listed in the CHANGELOG (0.65.0).

## What is left

Nothing of the layer. Five commands are kept and answer `NOT_AVAILABLE` (exit 1), sending nothing, because the server
does not serve what they do: `look themes apply`, `look personal saved`, `universes private reputation`,
`universes private reputation set` (no operation of the server) and `agents tier` (not sold there). They come back
when the server serves them.
