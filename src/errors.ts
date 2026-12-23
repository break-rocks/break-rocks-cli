import { voteRefusalSentence } from './vote-requirement.js';

/**
 * Exit codes (README § Output and exit codes): 0 done; 1 refused, by the platform (the code of
 * the contract) or by a guard of the CLI (a payment cap, a missing key; `source: "cli"`); 2 usage
 * (an unknown command or option, a value out of its schema, a confirmation missing); 3 network or
 * session (no answer, or a session to open again).
 */
export const EXIT = { OK: 0, REFUSED: 1, USAGE: 2, NETWORK: 3 } as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

/** Who refused: the platform (a code of the contract) or the CLI itself. */
export type ErrorSource = 'platform' | 'cli';

/** A refusal or a failure, by its stable code: the message is for people, the code for programs. */
export class CliError extends Error {
  readonly code: string;
  readonly exit: ExitCode;
  readonly details: Record<string, unknown>;
  readonly source: ErrorSource;
  constructor(code: string, message: string, exit: ExitCode = EXIT.REFUSED, details: Record<string, unknown> = {}, source: ErrorSource = 'cli') {
    super(message);
    this.code = code; this.exit = exit; this.details = details; this.source = source;
  }
  /** `{ error: { code, message, source, … } }`, the JSON of every refusal. */
  toJSON() { return { error: { code: this.code, message: this.message, source: this.source, ...this.details } }; }
}

export const usageError = (code: string, message: string, details: Record<string, unknown> = {}) => new CliError(code, message, EXIT.USAGE, details);
export const cliRefusal = (code: string, message: string, details: Record<string, unknown> = {}) => new CliError(code, message, EXIT.REFUSED, details);
export const platformRefusal = (code: string, message: string, details: Record<string, unknown> = {}) => new CliError(code, message, EXIT.REFUSED, details, 'platform');
/** A command the CLI keeps whose service the server does not serve yet, or the CLI does not reach yet: NOT_AVAILABLE (exit 1). */
export const commandNotAvailable = (command: string, why: string) => cliRefusal('NOT_AVAILABLE', `"breakrocks ${command}" is not available yet: ${why}`, { command, backend: 'api' });
export const networkError = (code: string, message: string, details: Record<string, unknown> = {}, source: ErrorSource = 'cli') => new CliError(code, message, EXIT.NETWORK, details, source);

/** The sentence of a platform code the API answers without one (its message empty or the code itself). */
export const REFUSAL_SENTENCES: Record<string, string> = {
  PLATFORM_APPEAL_EXISTS: 'This measure is already appealed: one appeal per measure, whoever filed it',
  EXPERIENCES_NOT_OPEN: 'Experiences are not open on this platform yet (the switch experiences.open is off); what was done is kept',
  MY_PLACES_NOT_OPEN: 'My places is not open on this platform yet (the switch map.savePlace is off); what was saved is kept',
  DELEGATED_AGENT_NOT_ALLOWED: 'A delegated agent may not do this: ask the human the agent acts for',
  PLATFORM_APPEAL_LEADERSHIP_ONLY: 'A measure against a universe is appealed by its leadership only',
};
export const refusalSentence = (code: string, message?: string) => (!message || message === code ? REFUSAL_SENTENCES[code] ?? message ?? code : message);

/**
 * The refusals of the cell family (the server's codes that name a cell: ACCOUNT_IN_OTHER_CELL, UNIVERSE_IN_OTHER_CELL,
 * CROSS_CELL_NOT_SUPPORTED and any later one): how the platform is hosted is never told to people, whatever the server's
 * message says; the code stays for programs, the errorInfo (which names the cell) is not passed on.
 */
export const isCellRefusal = (code: string) => /(^|_)CELLS?(_|$)/.test(code) && !code.startsWith('MAP_');
export const CELL_REFUSAL_SENTENCE = "This isn't available yet.";

/**
 * The refusals of the limits and the closed provider, told for people (the server's documented deviations, scalability
 * audit 2026-11-26). A function answers undefined when its errorInfo lacks the fact it tells: the API's message then.
 */
const REFUSAL_TELLERS: Record<string, (info: Record<string, unknown>) => string | undefined> = {
  FOLLOWING_LIMIT: (i) => (typeof i.max === 'number' ? `You follow the most accounts allowed (${i.max}): unfollow an account to follow another` : undefined),
  AUDIENCE_QUOTA: () => 'You have posted as much as your audience allows for this hour: try again later',
  PROVIDER_NOT_AVAILABLE: () => 'Not available yet: payments are closed on this platform until its payment provider is set up',
  INVALID_REQUEST_ID: () => 'This request id is not a UUIDv7, or is the one of another act: nothing was done; give a new one, or none (the CLI makes it)',
  MESSAGE_ID_INVALID: () => 'The identifier of the message is too far from the platform clock (a message is dated within the last minute): check the date and time of this machine, then send it again',
  CURSOR_INVALID: () => 'This cursor is no longer valid (it belongs to another list, or the list changed): start again from the first page, without --after',
  // Memes (errors.md § Memes).
  MEME_NOT_FOUND: () => 'No such meme: it does not exist, was refused, or is still being checked (seen by its author only until then)',
  MEME_REMOVED: () => 'This meme was removed (deleted by its author or by the platform team): it can no longer be kept, added, sent or given as a reaction',
  MEME_UPLOAD_INVALID: () => 'The upload of this meme does not match: it is not a file you sent for a meme, or not the same file (SHA-256); run memes create again',
  MEME_TOO_LARGE: (i) => `This file is too large for a meme: a still meme has 2 MB at most, an animated meme 5 MB${typeof i.max === 'number' ? ` (at most ${i.max / 1_000_000} MB here)` : ''}`,
  MEME_TOO_LONG: () => 'This animated meme is too long: 6 seconds at most',
  MEME_KEYWORDS_INVALID: () => 'A meme has at most 5 keywords, each of 1 to 32 characters',
  MEME_ALT_TOO_LONG: () => 'The alternative text of a meme has at most 1,000 characters',
  MEMES_DAILY_LIMIT: (i) => `You created as many memes as allowed today${typeof i.max === 'number' ? ` (${i.max})` : ''}: try again${typeof i.retryAt === 'string' ? ` from ${i.retryAt}` : ' tomorrow (UTC)'}; a meme of a file that exists already never counts`,
  MY_MEMES_FULL: (i) => `My memes is full${typeof i.max === 'number' ? ` (${i.max} memes)` : ''}: forget a meme (memes forget) to keep or create another`,
  MEME_AUTHOR_ONLY: () => 'Only the author of a meme deletes it (to take it out of My memes: memes forget)',
  MEME_COLLECTION_RESIDENTS_ONLY: () => 'Only a resident adds a meme to the meme collection of a public universe',
  MEME_COLLECTION_ADDERS_ONLY: () => 'The meme collection of this private universe takes memes from its owner and admins only, as they chose',
  MEME_REMOVAL_MODERATORS_ONLY: () => 'Only the account that added this meme, a moderator of the universe, or the owner or an admin of a private universe removes it',
  MEME_REMOVAL_ARTICLE_REQUIRED: () => 'A moderator removes the meme of another account under an article of the charter: give the article',
  MEME_NOT_IN_COLLECTION: () => 'A featured meme is a meme of the meme collection of the universe: add it first',
  FEATURED_MEMES_LIMIT: (i) => `A universe has at most ${typeof i.max === 'number' ? i.max : 12} featured memes`,
  FEATURED_MEMES_LEADERSHIP_ONLY: () => 'Only the leadership of a public universe (the owner or an admin of a private universe) sets its featured memes',
  MEME_SHAPE: () => 'A meme is sent alone or with a text: never with images, a clip, a voice message, a place, a meet-up nor an arrival notice',
  // Copyright infringements (reports.md § Copyright infringements, errors.md § Memes).
  COUNTER_NOTICE_NOT_AVAILABLE: () => 'A counter-notice contests only a removal for a copyright infringement: appeal another measure with me measures appeal',
  COUNTER_NOTICE_GOOD_FAITH_REQUIRED: () => 'A counter-notice carries the good-faith declaration (--good-faith): the removal is a mistake, or the use is allowed (a license, a quotation, a parody or a pastiche)',
  MEDIA_REFUSED: (i) => removedFileSentence(i.reason),
  // A removal for a copyright infringement is contested by a counter-notice, not an ordinary appeal (errorInfo { use }).
  PLATFORM_APPEAL_NOT_AVAILABLE: (i) => (i.use === 'fileCounterNotice' ? `A removal for a copyright infringement is contested by a counter-notice: breakrocks me measures counter-notice ${typeof i.measureId === 'string' ? i.measureId : '<measure id>'} --good-faith --text "…"` : undefined),
  // Gems (errors.md § Gems): amounts in the minor unit of the currency of the gem balance.
  GEMS_NOT_OPEN: () => 'The gems are not on sale on this platform yet',
  GEMS_HUMANS_ONLY: () => 'An AI agent neither sends nor receives gems: the human of the account sends them',
  GEM_TO_SELF: (i) => (i.reason === 'OWN_AGENT' ? 'No gem to the live video of one of your own delegated agents' : 'No gem to your own live video'),
  GEMS_NOT_ACCEPTED: (i) => (i.reason === 'PRIVATE_UNIVERSE' ? 'Gems are sent on the live videos of public universes only for now' : 'The broadcaster does not accept gems on this live video'),
  GEMS_UNAVAILABLE: () => 'Gems are not available on this live video',
  GEMS_PAUSED: () => 'The gems of this live video are paused for now: nothing was charged',
  GEM_PRICE_INVALID: (i) => `The price of this gem changed${typeof i.amount === 'number' ? ` (now ${i.amount}${typeof i.currency === 'string' ? ` ${i.currency}, minor unit` : ''})` : ''}: nothing was charged; send it again (breakrocks gems offer)`,
  GEM_CONFIRMATION_REQUIRED: () => 'A large gem is confirmed: send it again with --yes',
  GEM_BALANCE_TOO_LOW: (i) => `Your gem balance does not cover this gem${typeof i.missing === 'number' ? ` (${i.missing} missing, minor unit)` : ''}: ${typeof i.topUp === 'number' ? `top up and send it: breakrocks gems topup ${i.topUp} --post-id <post> --kind <gem>` : 'a large gem may be paid in one payment (gems send --one-payment)'}`,
  GEM_SPENDING_LIMIT: (i) => `Your gem spending limit is reached${typeof i.limit === 'number' ? ` (${typeof i.spent === 'number' ? `${i.spent} of ` : ''}${i.limit}, minor unit)` : ''}${typeof i.resetsAt === 'string' ? `, until ${i.resetsAt}` : ''}: change it with breakrocks gems limit`,
  GEM_NOTHING_TO_REFUND: () => 'Nothing to refund: no part of the gem balance was topped up on the web, or it is refunded already',
  GEM_TOP_UP_INVALID: () => 'A gem top-up is one of the gem offer (breakrocks gems offer)',
};

/**
 * The media reason REMOVED_FILE (contracts/api/errors.md): the file of a content the platform team removed,
 * refused for every later upload and meme with the same content; undefined for another reason (the API's message then).
 */
export function removedFileSentence(reason: unknown): string | undefined {
  return typeof reason === 'string' && reason.toUpperCase() === 'REMOVED_FILE'
    ? 'This file was refused: it is the file of a content the platform team removed (the law, the platform rules or a copyright infringement), refused for every new upload and meme until a counter-notice granted accepts it again'
    : undefined;
}

/** The sentence of a refusal told above, from its errorInfo; undefined for another code. */
export function refusalTold(code: string, errorInfo: unknown): string | undefined {
  const info = parsedInfo(errorInfo);
  return REFUSAL_TELLERS[code]?.(info && typeof info === 'object' ? info as Record<string, unknown> : {});
}

/**
 * A rejoin refused while the delay after leaving runs (the server's joinUniverse answers REJOIN_WAIT with the instant
 * one may join again as its message; Universe.joinRefusal says REJOIN_TOO_SOON, as the former API): told with that instant.
 */
function rejoinSentence(code: string, message: string | undefined, errorInfo: unknown): string | undefined {
  if (code !== 'REJOIN_WAIT' && code !== 'REJOIN_TOO_SOON') return undefined;
  const info = parsedInfo(errorInfo) as Record<string, unknown> | undefined;
  const at = [message, info?.at, info?.canJoinAt].find((v): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v));
  return `You left this universe recently: you can join it again from ${at ?? 'the end of the rejoin delay'}`;
}

/** The sentence of a platform refusal: neutral for the cell family; from its errorInfo when it tells more (the vote requirement; the limits; the rejoin delay), else as refusalSentence. */
export const refusalText = (code: string, message: string | undefined, errorInfo: unknown) => (isCellRefusal(code) ? CELL_REFUSAL_SENTENCE : undefined) ?? voteRefusalSentence(code, parsedInfo(errorInfo)) ?? refusalTold(code, errorInfo) ?? rejoinSentence(code, message, errorInfo) ?? refusalSentence(code, message);

/** An errorInfo as an object: the former API's AWSJSON may come as a JSON string. */
function parsedInfo(info: unknown): unknown {
  if (typeof info !== 'string') return info;
  // best-effort: an errorInfo that is no JSON tells no fact; the message of the platform is shown.
  try { return JSON.parse(info); } catch { return undefined; }
}

/** Any thrown value as a CliError (an unexpected one keeps its message, code INTERNAL_ERROR). */
export function asCliError(error: unknown): CliError {
  if (error instanceof CliError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new CliError('INTERNAL_ERROR', message, EXIT.REFUSED);
}

/** What the server does not serve (an operation, one of its arguments): NOT_AVAILABLE, [what] named. */
export const notServed = (what: string, detail?: string): CliError => cliRefusal('NOT_AVAILABLE', `${what} is not available yet: the server does not serve it${detail ? ` (${detail})` : ''}`, { operation: what });
