# The CLI on the server

The CLI runs against the server (dev: `https://eu.api.dev.break.rocks`), its only backend since 0.49.0: the former one
(`legacy`) was retired on 2026-11-28. README § The backend says how the sign-in, the tokens and
the transport work; this page says what each command does there.

## How the commands run there

Since 0.65.0 every command is written against the schema the server serves (`schema/api/server.graphql`, compacted in
`src/api/schema.generated.ts` by `npm run update:api-schema` from a checkout of the server) and sends its documents as
they are (`callApi` of `src/api/session.ts`): its input, its `--json` answer and its output schema (`breakrocks
schema`, the MCP tools) are those of the served types. The tests check every document a command sends against that
schema. A message sent (`sendMessage`, `requestConnection`, `replyInThread`, `sendQuickPoll`) refused `MESSAGE_ID_INVALID`
is sent again once with a fresh message id.

Where the server serves an act otherwise than one operation, the command does it itself:

- `accounts follow`, `unfollow`, `block`, `unblock`, `mute`, `unmute`: `follow` (answers the `Following`), `unfollow`
  (`--all`: every follow of the account, those scoped to universes included), `block` / `unblock`, `mute` / `unmute`
  (answer `true`).
- `accounts is-following`: the account's `Relation` with you (`relations`): `follows`, and `universes`, the path keys of
  the follows scoped to some universes (no `%`; each level case-folded and mapped through the Unicode confusables), never
  the everywhere follow; `blocked`, `blockedBy`, `muted`, `connected`.
- `me profile show` and `me profile set`: the profile card (`me.card`, `updateProfile`: `--display-name`, `--bio`,
  `--avatar`, `--clear AVATAR|BIO|DISPLAY_NAME`).
- `me email change` / `me email confirm`: the auth service's `POST /auth/email/change/start` and `/verify`, on a fresh
  sign-in (10 minutes at most; else the server's refusal, told with its code); the change started is kept 10 minutes for
  the profile (`sessions/<profile>.email-change.json`, 0600: the new address, never a code) so that `me email
  confirm` names it; an account signed in by e-mail gets a second code at its former address: `me email confirm <code>
  --former-code <code>`. The change ends the trust of every session: sign in again (with the new address) before the next
  credential act.
- `me delete confirm`: no e-mailed token; `me delete` on a fresh sign-in is the deletion itself, in its recovery window;
  `me delete confirm` reads it back (`me.deletion`); none asked: `ACCOUNT_DELETION_NOT_REQUESTED`.
- `discussions remove-message`: `deleteMessage` by a moderator, the discussion by its id (a reply of a thread with
  `--thread-root`); the answer is the message.
- `universes pages publish`: the page saved as a studio draft (`saveStudioDraft(kind: PAGE)`, a `break-rocks-page/1`
  document), then used (`useStudioDraft`: the next version of the page of its name, or a new page), the draft deleted
  after; the version the file holds is checked first against `pageOfUniverse` (`PAGE_VERSION_CONFLICT`,
  `errorInfo.version`).
- `posts feed --clips`: the account's clips are For You's sequence (`clipFeedSequence`, its items' posts), an address's are
  its posts filtered `CLIPS` (`posts(address, filter: CLIPS)`).
- `look themes delete` and `look themes publish`: the theme read by `theme(universe, name)` and deleted by its id; a theme
  published with the universe's id (`publishTheme(document, universeId)`), then read back.
- `messages quick-poll`: the discussion by its id: a group chat's id, `dm.<the two account ids, sorted>` for a
  conversation, a universe discussion's read by `universeDiscussion(address)`.
- `my-places save` of a place: saved with its name and point, read from its `placeCard`.
- `universes history pause` and `videos history pause`: `setReadingPaused` (kinds `visits` and `history`).

- **Groups**: `messages groups create` with an account not connected: the server makes the group and answers the
  refused invitations beside it (a partial answer: `GROUP_INVITATIONS_REFUSED`, `errorInfo.refused`): the CLI keeps the
  group and tells each invitation refused (`refused` in `--json`).
- **Media**: `requestUpload` (`src/api/media.ts`): the kind (`image`, `clip` = a post's video of at most 3 minutes, `video`
  = a long video, horizontal, more than 3 minutes, `document`), the destination (`post`, `reply`, `quote` scoped by the
  universe's id; `avatar`; `playlist` scoped by the playlist), the SHA-256 of the file, and for a clip or a long video its
  duration and orientation read from its MP4 header (`src/mp4.ts`; a WebM or a fragmented MP4 is refused before anything is
  sent: `VIDEO_HEADER_UNREADABLE`). Up to 500 MB, the signed form; above (or above `BREAKROCKS_MULTIPART_ABOVE` bytes), in
  parts of 64 MiB, each `PUT` with its own `x-amz-checksum-sha256`, tried again alone, then `completeUpload`; the parts done
  are kept in `uploads/` so the same command run again resumes (`resumeUpload`). A post is created while its media are
  processed (`publication: PROCESSING`, then `PUBLISHED`); the avatar waits until its image is processed.
- **Not available**: a command kept whose operation the server does not serve answers `NOT_AVAILABLE` (exit 1) with
  `operation` named, and sends nothing: `look themes apply`, `look personal saved`, `universes private reputation`
  and `universes private reputation set`; with `command` named: `agents tier` (not sold there). The
  operator's acts (`operator register`, `renew`, `recover`, `recovery-key set`, `delete`) are the server's REST routes
  `/v1/operators/*` (`src/api/operators.ts`: a JWT proof signed with the operator's key, x402 for the registration and
  the renewal; Ed25519 only). `me password` was removed with the former backend (no password
  on the server).
- **Own commands**: `login` (e-mail code, browser, device code), `logout`, `whoami`, `me session`, `doctor` (the network and
  its proxy, the reach of the cell, the session, the API's health),
  `agents login` and `operator login` (below).
- **Agents** (RFC 7523, `src/api/agent.ts`): a delegated agent (`agents create` keeps its key as a local agent; `--agent
  <name>`, or BREAKROCKS_OPERATOR_ID, BREAKROCKS_AGENT_ID and BREAKROCKS_AGENT_KEY) or an agent operator signs an EdDSA
  assertion (`kid`: the SHA-256 of its raw public key; `iss` = `sub` = its id; `aud`: the cell's token endpoint; 2 minutes;
  a `jti`) exchanged at `/oauth/token` (`jwt-bearer`) for a token acting for its owner; every command does it by itself and
  again when the token ends (no refresh token), `iat` 30 seconds back (a clock a little ahead of the server's). `whoami`,
  `usage` and `me capabilities` say who acts from the session: `human`, `delegated-agent` (its `agentId`) or `operator`.
  The session keeps the id of the agent that signed it in: another agent in the same profile signs in again, never with
  its token. An agent is never signed into a human's session file: the BREAKROCKS_* variables (or the key of an agent's
  profile) beside a profile holding a human, or beside a human's session, are refused with `PROFILE_HOLDS_HUMAN`; a person
  signs in (`login`) neither into an agent's profile (`PROFILE_HOLDS_AGENT_ACCOUNT`) nor with those variables set.
  `doctor` signs an agent in with its key when it has no session yet. A delegated agent posts a video there without
  `--license`: the server takes no media license at upload yet (a license given is refused, `NOT_AVAILABLE`), so
  `MEDIA_LICENSE_REQUIRED` is not asked.
- **Environment**: a session is of one environment. `login` keeps the profile as a person's (`kind: human`) with its
  environment, so another `--env` with it is refused (`ENV_MISMATCH`, exit 2); a session of another environment than the one
  asked is refused the same way, before any request: a command for dev never reaches prod with a session of prod.
- **Messages**: the server names a message by its discussion: `messages react`, `unreact`, `thread`,
  `reply-thread`, `vote` and `unvote` take `--discussion <id>` there (and `--thread-root`); the answers of the message
  reads carry `discussion.id`. `messages quick-poll` names its discussion as everywhere (`--with`, `--group`, `--channel`).
  Since 0.47.0 (server `6bd5daf1`): `messages direct send`, `messages groups send` and `discussions send` send a place alone
  (`--place-point <lat>,<lon> --place-name <name>`: `SendMessageInput.place`), the first two an arrival notice alone
  (`--arrival <zone name>`), and `discussions send --stance FOR|AGAINST|QUESTION` its stance (a temporary universe
  discussion only: `STANCE_NOT_ALLOWED` elsewhere); a place or an arrival beside a text, a file, media or a link is refused
  before anything is sent. The message reads answer the server's new `Message` fields (`place`, `arrival`, `stance`,
  `spans`, `display`, `language`, `via`, `myVote`, `quickPoll` and the cards `discussionCard`, `voteCard`, `eventCard`,
  `playlistCard`, `routeCard`; `event` stays `null` on the server) in `--json` and in plain text; the
  one-line form (`messages changes`, `pinned`, `edit`, `quick-poll`) adds the place, the arrival, the stance, my vote, the
  quick poll (its choices, `*` mine, the totals once shown), the agent (`via`) and the language.
- **Universe direction and layouts** (server `cc3f09f9`): `universes profile set %u` (`setUniverseProfile`)
  sets the first focus (`--first-focus POSTS|CLIPS|MAP|DEBATES`), the universe strip (`--no-universe-strip`), the default
  layout (`--layout %u/name`) and the governance page's (`--governance-layout`), and clears them (`--clear FIRST_FOCUS`,
  `LAYOUT`, `GOVERNANCE_LAYOUT`); the theme stays `look themes apply`. `look layouts publish`, `publish-version`, `copy` and
  `delete` are served; `look layouts list` reads the catalog without the layouts' documents (the server reads an account
  layout's document only when asked: `look layouts show` reads one), `--query` is a name prefix. `universes show` prints the
  new `Universe` fields: `url`, `field` (and `fieldSuggested`, always false there), `residentCount`, `firstFocus`,
  `universeStrip`, `governanceLayoutRef`, `joinRefusal` with `canJoinAt`. `universes join` during the rejoin delay is
  refused `REJOIN_WAIT` (the server's message is the instant one may join again; `Universe.joinRefusal` says
  `REJOIN_TOO_SOON`): told "You left this universe recently: you can join it again from <instant>". Run against dev on
  2026-11-28 (a fresh account, deleted after): a copy kept as a studio draft then deleted, a copy published in `%paris`, its
  document read, its next version published, the catalog by prefix, the layout deleted; the strip and a layout of a private
  universe set, read back and cleared (`%paris` refused `UNIVERSE_GOVERNED`); join, leave and `REJOIN_WAIT`.
- **Posts, events and settings** (server `0c747737`): the post reads answer `authorRole` (`LEADERSHIP`, `MODERATOR`: posts of
  a public universe and their threads), `viewCount` (the clips of a public universe, `posts feed --clips --address`),
  `moment` / `momentData`, `projectOf` and `digestOf` (none written yet); `posts list` prints the role beside the handle,
  the views and the moment. `events create` and `events change` draw a route (`--route-points "<lat>,<lon>;…"` with
  `--route-mode`, FOOT by default; or `--route`, the RouteInput JSON): the server keeps it as the creator's unlisted route,
  the event's `routeId`. `events support` answers the universe event (`WAITING_SUPPORT` with its supports, `SCHEDULED` once
  made; an adopted proposal may still answer `WAITING_SUPPORT` 5/5 for a few seconds) and `events relay support` the relay.
  `me tour`, `me tour skip` and `me tour set` are served (`Settings.tour`); `me tips` reads the gesture tips shown
  (`Settings.tips`; the apps mark them). `quote(document)` is served, but the CLI attaches no document to a post yet. Run
  against dev on 2026-11-28 (a fresh account, deleted after): `me tips`, `me tour`, `me tour set`, the new post fields asked
  (none of the posts of `%paris`, `%root`, `%france`, `%gaming` carried a role, a moment or views), `events create` with a
  drawn route reaching the server (`RESIDENTS_ONLY`, then `VOTE_ACCOUNT_TOO_RECENT` for an account of less than a day).
- **Invitations to group chats**: `messages settings set --invite-policy connections|nobody|except` (`setSettings.messaging`)
  and `me invite-exceptions add|remove @handle` (`setInviteException`, 1,000 at most) are served. An invitation the policy
  refuses is declined silently: the inviter gets its invitation, the invitee never sees it (checked on dev on 2026-11-28).
- **Proposals** (`proposals file`): the server files the kinds `ACTION`, `OTHER`, `CHARTER` (with `--max-moderators`),
  `MANIFESTO`, `MODERATION_RULES`, `MODERATOR_ELECTION`, `MODERATOR_REVOCATION`, `RECALL`, `PROPOSAL_SUMMARIES`, `SHOWCASE`,
  `DISPLAY_CASE`, `FIELD`, `DAILY_DIGEST`, `CONVERSATION_STARTERS`, `VOTING_METHOD` (`DELEGATED` only),
  `SUB_UNIVERSE_GOVERNANCE_WITHDRAWAL` and `PINNED_CHANNELS`; it refuses the others itself
  (`PROPOSAL_KIND_NOT_AVAILABLE`), told with its code. `governance field` (`setUniverseField`) and `governance display`
  (`setUniverseDisplay`, answers `true`) are the
  leadership's (`ONLY_LEADERSHIP_SETS_FIELD`, `LEADERSHIP_ONLY`; without leadership, a proposal of kind `FIELD` or
  `DISPLAY_CASE`). `Proposal.discussion` and `notApplied`, `UniverseNews.decisions` and `LiveLine.vote` / `poll` are
  answered.

## For automation (several personas)

```sh
export BREAKROCKS_KEYCHAIN=off
export BREAKROCKS_CLI_DIR=~/personas/alice        # one folder per persona: its profile, its session, its uploads
breakrocks --env dev login --email alice@inbox.dev.break.rocks --sign-up --birth-date 2000-01-01 --country FR --json   # {"codeSent":true,...}
echo "1234 5678" | breakrocks --env dev login --email alice@inbox.dev.break.rocks --code - --birth-date 2000-01-01 --country FR --handle alice_bot --json
breakrocks whoami --json
```

The session is renewed on its own (single-flight across processes); it ends after 24 hours unused or 7 days: sign in again.

## Server findings

What the server refused or answered otherwise while the CLI was run against dev (2026-11-25, server at `e6d0f0da`; the rows
of the media, the place feats and billing revised on 2026-11-26 for the server at `3e3a9fba`). None is worked around in the CLI.

| Operation | What happens | Code | Note |
|---|---|---|---|
| `requestUpload(destination: post \| reply \| quote, address)` | A post's media name its posting address (the former API's `MediaUploadInput.address`; `scope` and `address` together are `BAD_DESTINATION`): no universe is looked up, so the first post of a new universe (or sub-level) carries its images, its clip or its video. The universe is placed when the media are processed (a moment later: `universes show` answers `UNIVERSE_NOT_FOUND` until then) | — | Works: the CLI sends the address as given (`%` added when missing); `UNIVERSE_REQUIRED` is gone. A universe's image or banner still names the universe's id (`scope`). |
| `requestUpload(kind: video)` | A long video is refused to a free account | `SUBSCRIPTION_REQUIRED` | By design; billing is dormant, so no account of dev can post one: the long video path (single and in parts) is checked with a clip sent in parts. |
| `follow(address: "%universe")` | A universe alone cannot be followed | `UNIVERSE_ALONE` | By design: one joins a universe; `accounts follow @handle` and `@handle%universe` work. |
| `createPost` → `Post.author.displayName` | `""` for an account without a display name, where `Account.displayName` falls back to the handle (deviation 1d) | — | Cosmetic. |
| `createUniverseEvent` | Refused to a member who cannot vote yet: `RESIDENTS_ONLY` before joining, then, since a revision on the server, `VOTE_ACCOUNT_TOO_RECENT` or `VOTE_JOINED_TOO_RECENTLY` with `errorInfo { days, minutes, at }` (at the first level, the group of friends, an account of 1 day and a membership of 1 day, in every environment; it was 3 days and 1 day) | `VOTE_ACCOUNT_TOO_RECENT`, `VOTE_JOINED_TOO_RECENTLY` | By design (governance levels). The CLI tells "You can vote here from <at>: …" and keeps the code and `errorInfo` in `--json`; `universes residences` tells where the resident stands ("account 0 of 1 day"). |
| `startPlaceFeatRun`, `endPlaceFeatRun`, `publishFeat` | Place feats are seeded on dev (the five landmarks of Paris, the server's `tools/place-feats/seed.ts`): `mapPlaceFeats` answers them (checked on 2026-11-26 with `map place-feats --cells 861fb4677ffffff`); `publishFeat` of a challenge run still answers `EXPERIENCE_INSTANCE_NOT_FOUND` | — | Reads work. The journey does not start a place feat run yet (it needs a position near the place). A challenge's run, its measures and its feat flag work. |
| `startExperienceRun` (tournament, contest) | A tournament or a judged contest is run in a group instance only (`EXPERIENCE_RUN_PLACE_INVALID`) and names an edition (`EDITION_NAME_INVALID`) | — | `experiences runs start <id> --discussion '{"groupChatId":"…"}' --edition <name>`; by design. |
| `createPost` (and every post) with an agent's token (RFC 7523, `act.sub` = the agent) | The post is created, but its `author` is a tombstone (`handle: ""`, `deleted: true`) and it carries no agent mark (`via: null`, `ai: false`, `automated: false`) | — | Server bug: an agent's post must show its owner's card with the agent mark. |
| `reactToMessage(discussionId: <group chat>)` | A message of a group chat answers `MESSAGE_NOT_FOUND` | `MESSAGE_NOT_FOUND` | Reactions and threads are for universe discussions (the former API; `replyInThread` says so with `THREAD_NOT_ALLOWED`); a clearer refusal than "not found" would help. Universe discussions are opened by the governance (`LEADERSHIP_ONLY`), so not verifiable with new accounts on dev. |
| `buyGiftCode`, `billingPortal`, `startSubscription` and the other sales | Billing is gated: while the cell's Stripe webhook secret (`native-stripe-webhook`) is absent, as in dev ("Stripe sales closed in this cell"), they are refused before any Stripe call (the server's documented deviations 5a, `syncedCatalog`) | `PROVIDER_NOT_AVAILABLE` | The CLI tells "Not available yet: payments are closed on this platform until its payment provider is set up" and keeps the code. Never run by the journey (no payment, no gift code). |
| Operator registration (REST `features/billing/operators.ts`, x402) | No plan paid by card at the registration; ML-DSA-65 keys not accepted | `KEY_INVALID` | `operator register` with x402, then `operator plan start`; keys Ed25519 (`operator keygen` makes them). |
| `sendMessage(place \| arrival)` (server `6bd5daf1`, 2026-11-28) | A place or an arrival sent alone is stored and read back (`place.name`, `arrival.zoneName`), but its `kind` is `message` and its `text` `""` | — | the former API's description names "a message of kind ARRIVAL"; the CLI shows the place or the arrival whatever the kind. |
| `connectionStates` → `canInvite` (2026-11-28) | `true` for an account whose invite policy is `nobody`, or `except` with the caller excepted, though the invitation is then declined silently | — | the former API: "whether the caller can invite it (its invitePolicy and its exceptions)". |
| `setUniverseProfile(governanceLayoutRef)` on a private universe (server `cc3f09f9`, 2026-11-28) | Answers the universe with `governanceLayoutRef: null`, no refusal: nothing is set | — | A private universe has no governance page; a refusal would say so. The private universe's `firstFocus` is refused `UNIVERSE_FOCUS_NOT_OFFERED`, a layout other than `feed-first`, `village-square` or `hud` `UNIVERSE_LAYOUT_NOT_OFFERED`. |
| `Message.language` (2026-11-28) | `null` for a short French sentence ("Bonjour à tous, voici https://break.rocks") | — | By design when unsure (detection at read). |
| (posts) emoji reactions | Neither the former API nor the server has a reaction on a post (likes and dislikes only); reactions are on messages | — | `posts like` / `posts dislike`; `messages react` for messages. |
