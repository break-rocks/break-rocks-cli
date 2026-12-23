// Gems, the sending side (contracts/api-v2/gems.graphql,
// payments.md § Gems, errors.md § Gems; features/billing/gem-sending.feature, gem-balance.feature): the gem offer of the
// account (the gem ladder in the currency of its gem balance, the gem top-ups, the gems confirmed above confirmAbove), its gem
// balance, a gem sent on a live video (its price read from the current gem ladder, never typed: the platform refuses a price
// it did not show, GEM_PRICE_INVALID), a large gem paid in one payment, a gem top-up (a payment page of the provider, never
// paid from the CLI), the gem statement of a month, the gems sent, and the gem spending limit. Receiving gems (earnings,
// payouts, the recipient agreement) comes with the receiving lot. The unused gem balance topped up on the web is refunded
// to its cards (contracts/payments.md § Gems), group after group. Every amount is an integer in the minor unit of its
// currency (1000 EUR = 10.00 EUR). Written against the schema the server serves (`served`, SERVED), sent as they are.
import { apiCommand } from '../api/command.js';
import { SERVED, type Contract } from '../api/graphql.js';
import type { Context } from '../context.js';
import { CliError, EXIT, usageError } from '../errors.js';
import { IDEMPOTENCY_KEY_HELP, IDEMPOTENCY_KEY_PATTERN, unfinishedOf, withIdempotencyKey } from '../idempotency.js';
import type { Command } from '../registry.js';
import { bool, int, object, str } from '../schema.js';
import { callApi } from '../api/session.js';
import { pageText } from './shared.js';

export const GEM_KINDS = ['PEBBLE', 'QUARTZ', 'AMBER', 'TURQUOISE', 'JADE', 'AMETHYST', 'TOPAZ', 'OPAL', 'SAPPHIRE', 'EMERALD', 'RUBY', 'DIAMOND'] as const;
export const LIVE_REACTIONS = ['HEART', 'KISS', 'BRAVO', 'LAUGH', 'WOW', 'FIRE', 'SUPPORT', 'MOVED'] as const;
export type GemKind = (typeof GEM_KINDS)[number];

type Balance = { currency?: string | null; amount: number; refundableOnWeb?: number; inStores?: number; spentThisMonth?: number; spendingLimit?: number | null; spendingLimitNext?: { amount?: number | null; at?: string } | null };
export type GemOffer = { currency: string; ladder: { kind: GemKind; amount: number }[]; topUps: { credit: number }[]; confirmAbove: number; messageMax: number; webLink?: boolean; hideName: boolean; preselected?: GemKind | null; balance: Balance };
type Gem = { id?: string; kind?: string; amount?: number; currency?: string; postId?: string; at?: string; message?: string | null; nameHidden?: boolean; onePayment?: boolean; refunded?: boolean; highlight?: string };
type Checkout = { id?: string; status?: string; page?: { url?: string; expiresAt?: string } | null; balance?: Balance; gem?: Gem | null };
type Statement = { month: string; currency: string; toppedUp: number; onePayments: number; gemCount: number; sent: number; broadcasterCount: number; refunded: number; balanceAtEnd: number; byBroadcaster?: { broadcaster?: { handle?: string; id?: string }; gemCount: number; amount: number }[]; downloads?: { url?: string; expiresAt?: string }[] };

/**
 * The served schema as the gems commands read it: an account's card (AccountRef) and a page of the payment provider
 * (PaymentPage) with the fields they have always shown, in that order, so that their output schemas stay as they are when
 * the server adds a field or orders them otherwise.
 */
const GEMS = SERVED.view({
  AccountRef: ['id', 'handle', 'displayName', 'kind', 'avatar', 'deleted', 'disappearsAt'],
  PaymentPage: ['url', 'expiresAt', 'accessFrom'],
});

const BALANCE = '{ currency amount refundableOnWeb inStores spentThisMonth spendingLimit spendingLimitNext { amount at } }';
const OFFER = `{ currency ladder { kind amount } topUps { credit } confirmAbove messageMax webLink hideName preselected balance ${BALANCE} }`;
const GEM = '{ id kind amount currency postId at message nameHidden onePayment refunded highlight }';
const CHECKOUT = `{ id status page { url expiresAt } balance ${BALANCE} gem ${GEM} }`;

/** The digits after the decimal point of a currency (ISO 4217: 2 for EUR, 0 for JPY, 3 for KWD). */
export function minorDigits(currency: string): number {
  try { return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2; } catch { return 2; }
}
/** An amount in the minor unit of its currency, told ("1050", "EUR" → "10.50 EUR"; "500", "JPY" → "500 JPY"). */
export function gemMoney(amount: number | null | undefined, currency: string | null | undefined): string {
  if (amount == null) return '-';
  if (!currency) return String(amount);
  const digits = minorDigits(currency);
  return `${(amount / 10 ** digits).toFixed(digits)} ${currency}`;
}

/** The gem balance in a few lines. */
export function balanceText(r: unknown): string {
  const b = r as Balance | null;
  if (!b) return '(none)';
  const c = b.currency;
  const lines = [`balance ${gemMoney(b.amount, c)}${c ? '' : ' (no gem top-up yet)'}`, `  topped up on the web ${gemMoney(b.refundableOnWeb ?? 0, c)} (refundable), in the stores ${gemMoney(b.inStores ?? 0, c)}`, `  sent this month ${gemMoney(b.spentThisMonth ?? 0, c)}`];
  lines.push(`  spending limit ${b.spendingLimit == null ? 'none' : `${gemMoney(b.spendingLimit, c)} a month`}`);
  if (b.spendingLimitNext) lines.push(`  from ${b.spendingLimitNext.at}: ${b.spendingLimitNext.amount == null ? 'no limit' : `${gemMoney(b.spendingLimitNext.amount, c)} a month`}`);
  return lines.join('\n');
}

export function offerText(r: unknown): string {
  const o = r as GemOffer | null;
  if (!o) return '(none)';
  return [
    `Gem ladder (${o.currency}); above ${gemMoney(o.confirmAbove, o.currency)} a gem is confirmed and may be paid in one payment:`,
    ...o.ladder.map((p) => `  ${p.kind.padEnd(9)} ${gemMoney(p.amount, o.currency)}${p.kind === o.preselected ? '  (last sent)' : ''}`),
    `Gem top-ups: ${o.topUps.map((t) => gemMoney(t.credit, o.currency)).join(', ') || '-'}`,
    `Message: ${o.messageMax} characters at most; name hidden by default: ${o.hideName ? 'yes' : 'no'}`,
    balanceText(o.balance),
  ].join('\n');
}

export const gemLine = (g: Gem) => [
  `[${g.id}]`, g.at ?? '', g.kind ?? '', gemMoney(g.amount, g.currency), g.postId ? `live ${g.postId}` : '', g.onePayment ? 'one payment' : '', g.nameHidden ? 'name hidden' : '',
  g.refunded ? 'refunded' : '', g.message ? JSON.stringify(g.message) : '',
].filter(Boolean).join('  ');

export function checkoutText(r: unknown): string {
  const c = r as Checkout | null;
  if (!c) return '(none)';
  const lines = [`Payment ${c.id ?? ''}: ${c.status ?? '?'}`];
  if (c.page?.url) lines.push(`Pay in a browser: ${c.page.url}${c.page.expiresAt ? ` (until ${c.page.expiresAt})` : ''}`, 'Nothing is paid from the command line; the gem balance changes once the payment provider confirms (breakrocks gems balance).');
  if (c.gem) lines.push(`Gem sent: ${gemLine(c.gem)}`);
  if (c.status === 'HELD') lines.push('Held: the payment is checked before it applies (payments.md § Safety limits).');
  if (c.balance) lines.push(balanceText(c.balance));
  return lines.join('\n');
}

const graphemes = (s: string) => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)].length;

/** The gem offer of the account, as the platform prices it now. */
export const readOffer = async (ctx: Context): Promise<GemOffer> => {
  const { gemOffer } = await callApi<{ gemOffer: GemOffer | null }>(ctx, `{ gemOffer ${OFFER} }`);
  if (!gemOffer) throw usageError('GEMS_NOT_OPEN', 'No gem offer: the gems are not on sale for this account');
  return gemOffer;
};

type SendInput = { postId: string; kind: string; message?: string; emotion?: string; hideName?: boolean; onePayment?: boolean; returnPath?: string; dryRun?: boolean; idempotencyKey?: string };

/** The gem to send, priced from the current gem ladder; the message checked as the platform checks it. */
export function gemToSend(offer: GemOffer, i: Omit<SendInput, 'onePayment' | 'returnPath' | 'dryRun'>, confirmed: boolean): Record<string, unknown> {
  const kind = i.kind.trim().toUpperCase();
  const price = offer.ladder.find((p) => p.kind === kind);
  if (!price) throw usageError('INVALID_INPUT', `No gem ${i.kind}: one of ${GEM_KINDS.join(', ')}`, { kind: i.kind });
  if (i.message !== undefined && graphemes(i.message) > offer.messageMax) throw usageError('GEM_MESSAGE_INVALID', `The message of a gem has at most ${offer.messageMax} characters`, { max: offer.messageMax });
  if (i.emotion !== undefined && !(LIVE_REACTIONS as readonly string[]).includes(i.emotion.toUpperCase())) throw usageError('INVALID_INPUT', `--emotion: one of ${LIVE_REACTIONS.join(', ')}`);
  return {
    postId: i.postId, kind, amount: price.amount, currency: offer.currency,
    ...(i.message ? { message: i.message } : {}), ...(i.emotion ? { emotion: i.emotion.toUpperCase() } : {}),
    hideName: i.hideName ?? offer.hideName, confirmed,
  };
}

const sendProperties = {
  postId: str('The post of the live video'),
  kind: str(`The gem: ${GEM_KINDS.join(', ')} (its price read from the gem ladder: breakrocks gems offer)`, { enum: [...GEM_KINDS, ...GEM_KINDS.map((k) => k.toLowerCase())] }),
  message: str('Its message (150 characters at most), shown in the live chat'),
  emotion: str(`Its emotion, a live reaction: ${LIVE_REACTIONS.join(', ')}`),
  hideName: bool('Hide my name from the viewers (the broadcaster still sees it); by default as for my last gem'),
};

export const gemsSend: Command<SendInput, unknown> = {
  name: 'gems send', summary: 'Send a gem on a live video, from my gem balance',
  description: 'sendGem: the price of the gem read from the gem offer of the account (gemOffer), in the currency of its gem balance, then the gem sent from the gem balance once confirmed (every gem is a payment: --yes). A large gem (above confirmAbove, 50 in euros) may be paid in one payment instead (--one-payment: startGemPayment, a payment page opened in a browser). Refusals: GEMS_NOT_OPEN, GEMS_HUMANS_ONLY, GEM_TO_SELF, GEMS_NOT_ACCEPTED, GEMS_UNAVAILABLE, GEMS_PAUSED, GEM_PRICE_INVALID, GEM_MESSAGE_INVALID, GEM_SPENDING_LIMIT, GEM_BALANCE_TOO_LOW (top up and send: gems topup), LIVE_NOT_FOUND, LIVE_ENDED, LIVE_CUT, GEMS_CAPACITY. A run again after no answer (a network failure, an outage of the platform) pays once: the same command within 24 hours sends the same idempotency key (told on stderr; --idempotency-key gives one).',
  api: 'sendGem', interactive: true,
  examples: ['breakrocks gems send 01a166cb-bfff-7237-81a6-fb564222fe97 amber --message "Great show" --yes', 'breakrocks gems send 01a166cb-bfff-7237-81a6-fb564222fe97 diamond --one-payment --yes', 'breakrocks gems send 01a166cb-bfff-7237-81a6-fb564222fe97 pebble --dry-run'],
  input: object({
    ...sendProperties,
    onePayment: bool('A large gem paid in one payment (a payment page), outside the gem balance'),
    returnPath: str('With --one-payment: where the payment page comes back (a path of the web app)'),
    dryRun: bool('Tell the gem and its price, without sending anything'),
    idempotencyKey: str(IDEMPOTENCY_KEY_HELP, { pattern: IDEMPOTENCY_KEY_PATTERN }),
  }, ['postId', 'kind']),
  output: { description: 'The gem sent (sendGem), or the payment started (startGemPayment) with --one-payment' },
  args: { positionals: ['postId', 'kind'] },
  run: async (ctx, i) => {
    const offer = await readOffer(ctx);
    const large = (send: Record<string, unknown>) => (send.amount as number) > offer.confirmAbove;
    const send = gemToSend(offer, i, true);
    if (i.onePayment && !large(send)) throw usageError('GEM_ONE_PAYMENT_INVALID', `Only a large gem (above ${gemMoney(offer.confirmAbove, offer.currency)}) is paid in one payment; this one is sent from the gem balance`, { kind: send.kind, amount: send.amount });
    const price = `${String(send.kind)} (${gemMoney(send.amount as number, offer.currency)})`;
    if (i.dryRun) return { dryRun: true, operation: i.onePayment ? 'startGemPayment' : 'sendGem', variables: i.onePayment ? { input: { topUp: null, send, ...(i.returnPath ? { returnPath: i.returnPath } : {}) } } : { input: send } };
    if (i.onePayment) {
      await ctx.confirm(`Pay ${price} in one payment for the live video ${i.postId}? A payment page opens in a browser.`, { kind: send.kind, amount: send.amount, currency: offer.currency });
      const input = { topUp: null, send, ...(i.returnPath ? { returnPath: i.returnPath } : {}) };
      return withIdempotencyKey(ctx, 'gems send --one-payment', input, i.idempotencyKey, async (requestId) => (await callApi<{ startGemPayment: Checkout }>(ctx, `mutation($input: GemPaymentInput!, $requestId: ID!) { startGemPayment(input: $input, requestId: $requestId) ${CHECKOUT} }`, { input, requestId })).startGemPayment);
    }
    // Every gem sent from the CLI is confirmed (a payment), not only above confirmAbove as in the apps (a choice still to
    // be confirmed).
    await ctx.confirm(`Send ${price} on the live video ${i.postId} from your gem balance (${gemMoney(offer.balance.amount, offer.currency)})?`, { kind: send.kind, amount: send.amount, currency: offer.currency });
    return withIdempotencyKey(ctx, 'gems send', send, i.idempotencyKey, async (requestId) => (await callApi<{ sendGem: Gem }>(ctx, `mutation($input: SendGemInput!, $requestId: ID!) { sendGem(input: $input, requestId: $requestId) ${GEM} }`, { input: send, requestId })).sendGem);
  },
  text: (r) => {
    const x = r as Record<string, unknown> | null;
    if (x?.dryRun) return [`${String(x.operation)} (dry run: nothing sent)`, JSON.stringify(x.variables)].join('\n');
    if (x && 'status' in x) return checkoutText(x);
    return x ? `Gem sent: ${gemLine(x as Gem)}` : '(none)';
  },
  quiet: (r) => ((r as { id?: string } | null)?.id ?? undefined),
};

type TopUpInput = { credit: number; postId?: string; kind?: string; message?: string; emotion?: string; hideName?: boolean; returnPath?: string; dryRun?: boolean; idempotencyKey?: string };

export const gemsTopup: Command<TopUpInput, unknown> = {
  name: 'gems topup', summary: 'Top up my gem balance on the web, and send a gem once paid',
  description: 'startGemPayment: a gem top-up of the currency of the gem balance (5, 10, 20, 50 or 100 in euros: breakrocks gems offer), in the minor unit (1000 = 10.00); the address of the payment page, paid in a browser, never from the CLI; the gem balance grows once the payment provider confirms. With --post-id and --kind, the gem is sent once it is paid (top up and send). The stores\' top-ups are the apps\'. Refusals: GEMS_NOT_OPEN, PROVIDER_NOT_AVAILABLE, GEM_TOP_UP_INVALID, and those of gems send for a gem. A run again after no answer (a network failure, an outage of the platform) pays once: the same command within 24 hours sends the same idempotency key (told on stderr; --idempotency-key gives one).',
  api: 'startGemPayment', interactive: true,
  examples: ['breakrocks gems topup 1000 --yes', 'breakrocks gems topup 2000 --post-id 01a166cb-bfff-7237-81a6-fb564222fe97 --kind amber --yes'],
  input: object({
    credit: int('The gem top-up, in the minor unit of the currency (1000 = 10.00): one of the gem offer'),
    postId: str('Send a gem once paid: the post of the live video'),
    kind: sendProperties.kind, message: sendProperties.message, emotion: sendProperties.emotion, hideName: sendProperties.hideName,
    returnPath: str('Where the payment page comes back (a path of the web app)'),
    dryRun: bool('Tell what would be sent, without sending anything'),
    idempotencyKey: str(IDEMPOTENCY_KEY_HELP, { pattern: IDEMPOTENCY_KEY_PATTERN }),
  }, ['credit']),
  output: { description: 'The payment started (startGemPayment): its state, the page of the payment provider, the gem balance' },
  args: { positionals: ['credit'] },
  run: async (ctx, i) => {
    if ((i.postId === undefined) !== (i.kind === undefined)) throw usageError('INVALID_INPUT', 'Top up and send: give both --post-id and --kind');
    const offer = await readOffer(ctx);
    if (!offer.topUps.some((t) => t.credit === i.credit)) throw usageError('GEM_TOP_UP_INVALID', `A gem top-up is one of ${offer.topUps.map((t) => `${t.credit} (${gemMoney(t.credit, offer.currency)})`).join(', ')}`, { credit: i.credit, topUps: offer.topUps.map((t) => t.credit) });
    const send = i.postId && i.kind ? gemToSend(offer, { postId: i.postId, kind: i.kind, message: i.message, emotion: i.emotion, hideName: i.hideName }, true) : undefined;
    const input = { topUp: i.credit, ...(send ? { send } : {}), ...(i.returnPath ? { returnPath: i.returnPath } : {}) };
    if (i.dryRun) return { dryRun: true, operation: 'startGemPayment', variables: { input } };
    await ctx.confirm(`Top up ${gemMoney(i.credit, offer.currency)}${send ? ` and send ${String(send.kind)} (${gemMoney(send.amount as number, offer.currency)}) on the live video ${i.postId}` : ''}? A payment page opens in a browser.`, { credit: i.credit, currency: offer.currency });
    return withIdempotencyKey(ctx, 'gems topup', input, i.idempotencyKey, async (requestId) => (await callApi<{ startGemPayment: Checkout }>(ctx, `mutation($input: GemPaymentInput!, $requestId: ID!) { startGemPayment(input: $input, requestId: $requestId) ${CHECKOUT} }`, { input, requestId })).startGemPayment);
  },
  text: (r) => { const x = r as Record<string, unknown> | null; return x?.dryRun ? [`${String(x.operation)} (dry run: nothing sent)`, JSON.stringify(x.variables)].join('\n') : checkoutText(x); },
  quiet: (r) => ((r as { page?: { url?: string } | null } | null)?.page?.url ?? undefined),
};

export const gemsOffer = apiCommand({
  name: 'gems offer', summary: 'The gem ladder, the gem top-ups and my gem balance',
  description: 'gemOffer: the twelve gems and their prices in the currency of the gem balance (the billing country before the first top-up), the gem top-ups, the amount above which a gem is confirmed and may be paid in one payment, the gem balance. GEMS_NOT_OPEN, PROVIDER_NOT_AVAILABLE, COUNTRY_NOT_SERVED, CURRENCY_NOT_SUPPORTED.',
  kind: 'query', op: 'gemOffer', schema: GEMS, hide: ['store'], select: OFFER, text: offerText,
  examples: ['breakrocks gems offer', 'breakrocks gems offer --json'],
});

export const gemsBalance = apiCommand({
  name: 'gems balance', summary: 'My gem balance and gem spending limit',
  description: 'myGemBalance: what it holds (real currency, for gems only, never transferable nor withdrawable), the part topped up on the web (refundable) and in the stores, the gems sent this month, the gem spending limit and a change waiting 24 hours.',
  kind: 'query', op: 'myGemBalance', schema: GEMS, select: BALANCE, text: balanceText,
  examples: ['breakrocks gems balance', 'breakrocks gems balance --json'],
});

export const gemsSent = apiCommand({
  name: 'gems sent', summary: 'The gems I sent, the newest first',
  description: 'myGemsSent: 1 to 50 a page (20 by default); --all follows the pages.', kind: 'query', op: 'myGemsSent', schema: GEMS, select: `{ items ${GEM} next }`, text: pageText(gemLine),
  examples: ['breakrocks gems sent', 'breakrocks gems sent --all --json'],
});

export function statementText(r: unknown): string {
  const s = r as Statement | null;
  if (!s) return 'Not ready: a gem statement is ready on the 1st of the next month (UTC)';
  const m = (n: number) => gemMoney(n, s.currency);
  return [
    `Gem statement ${s.month} (${s.currency})`,
    `  topped up ${m(s.toppedUp)}, paid in one payment ${m(s.onePayments)}, refunded ${m(s.refunded)}`,
    `  ${s.gemCount} gem(s) sent for ${m(s.sent)} to ${s.broadcasterCount} broadcaster(s); balance at the end ${m(s.balanceAtEnd)}`,
    ...(s.byBroadcaster ?? []).map((l) => `  @${l.broadcaster?.handle ?? l.broadcaster?.id ?? '?'}  ${l.gemCount} gem(s)  ${m(l.amount)}`),
    ...(s.downloads ?? []).map((d) => `  download: ${d.url}${d.expiresAt ? ` (until ${d.expiresAt})` : ''}`),
  ].join('\n');
}

export const gemsStatement = apiCommand({
  name: 'gems statement', summary: 'My gem statement of a month',
  description: 'myGemStatement: a month (YYYY-MM, UTC), ready on the 1st of the next month (none before): topped up, paid in one payment, the gems sent and to whom (100 broadcasters at most), refunded, the gem balance at its end, and its document and table (links of 15 minutes).',
  kind: 'query', op: 'myGemStatement', schema: GEMS, positionals: ['month'], descriptions: { month: 'The month, YYYY-MM (UTC)' },
  select: '{ month currency toppedUp onePayments gemCount sent broadcasterCount refunded balanceAtEnd byBroadcaster { broadcaster { id handle } gemCount amount } downloads { url expiresAt } }',
  text: statementText, examples: ['breakrocks gems statement 2026-11', 'breakrocks gems statement 2026-11 --json'],
});

type LimitInput = { amount?: string; dryRun?: boolean; idempotencyKey?: string };
export const gemsLimit: Command<LimitInput, unknown> = {
  name: 'gems limit', summary: 'Read or set my monthly gem spending limit',
  description: 'Without an amount: the gem spending limit (myGemBalance). With one (in the minor unit of the currency of the gem balance, 5000 = 50.00) or "none": setGemSpendingLimit; a lower limit applies at once, a higher one or none 24 hours later (spendingLimitNext). GEM_SPENDING_LIMIT_INVALID: 0 or less, or above the most of the currency. A run again after no answer (a network failure, an outage of the platform) pays once: the same command within 24 hours sends the same idempotency key (told on stderr; --idempotency-key gives one).',
  api: 'setGemSpendingLimit',
  examples: ['breakrocks gems limit', 'breakrocks gems limit 5000', 'breakrocks gems limit none'],
  input: object({ amount: str('The limit a month, in the minor unit of the currency (5000 = 50.00), or "none"'), dryRun: bool('Tell what would be sent, without sending anything'), idempotencyKey: str(IDEMPOTENCY_KEY_HELP, { pattern: IDEMPOTENCY_KEY_PATTERN }) }),
  output: { description: 'The gem balance (its spending limit, and the change waiting 24 hours)' },
  args: { positionals: ['amount'] },
  run: async (ctx, i) => {
    if (i.amount === undefined) return (await callApi<{ myGemBalance: Balance | null }>(ctx, `{ myGemBalance ${BALANCE} }`)).myGemBalance;
    const given = i.amount.trim().toLowerCase();
    if (given !== 'none' && !/^\d+$/.test(given)) throw usageError('INVALID_INPUT', 'The gem spending limit: a whole number in the minor unit of the currency (5000 = 50.00), or "none"');
    const amount = given === 'none' ? null : Number(given);
    if (amount !== null && amount <= 0) throw usageError('GEM_SPENDING_LIMIT_INVALID', 'A gem spending limit is above 0 (or "none")');
    if (i.dryRun) return { dryRun: true, operation: 'setGemSpendingLimit', variables: { amount } };
    return withIdempotencyKey(ctx, 'gems limit', { amount }, i.idempotencyKey, async (requestId) => (await callApi<{ setGemSpendingLimit: Balance }>(ctx, `mutation($amount: Int, $requestId: ID!) { setGemSpendingLimit(amount: $amount, requestId: $requestId) ${BALANCE} }`, { amount, requestId })).setGemSpendingLimit);
  },
  text: (r) => { const x = r as Record<string, unknown> | null; return x?.dryRun ? [`${String(x.operation)} (dry run: nothing sent)`, JSON.stringify(x.variables)].join('\n') : balanceText(x); },
};

type Refund = { refunded: number; pending: number; leftInStores?: number; balance?: Balance | null; asOf?: string | null; leftToRefund?: number | null };
type RefundTotal = Refund & { calls: number };

/** The document of refundGemBalance on [contract]: `asOf` and `leftToRefund` are named only once the schema served has them (a request naming an unknown field is refused whole). */
export function refundDocument(contract: Contract): { byGroups: boolean; document: string } {
  const byGroups = 'asOf' in contract.operation('mutation', 'refundGemBalance').args && 'leftToRefund' in contract.fieldsOf('GemRefund');
  const fields = `refunded pending leftInStores balance ${BALANCE}`;
  return { byGroups, document: byGroups
    ? `mutation($asOf: AWSDateTime, $requestId: ID!) { refundGemBalance(asOf: $asOf, requestId: $requestId) { ${fields} asOf leftToRefund } }`
    : `mutation($requestId: ID!) { refundGemBalance(requestId: $requestId) { ${fields} } }` };
}

/**
 * The refund, group after group: [first] asks without a date, the platform fixes it and answers it (`asOf`); while something
 * is left of what was topped up until then, [next] asks again with that same date, so nothing topped up since is taken. Ends
 * when nothing is left or it no longer goes down. [before]: what an unfinished run refunded, [first] being then the request it
 * had no answer to. A failure half way tells what is refunded already, and whether the last request is confirmed.
 */
export async function refundByGroups(first: () => Promise<Refund>, next: (asOf: string, so: RefundTotal) => Promise<Refund>, before?: RefundTotal): Promise<RefundTotal> {
  let total = before;
  let ask = first;
  for (;;) {
    const leftBefore = total?.leftToRefund;
    let answer: Refund;
    try { answer = await ask(); } catch (error) {
      if (!total || !(error instanceof CliError)) throw error;
      // Nothing left up to that date (another device of the person asked too): the end, not a refusal.
      if (error.code === 'GEM_NOTHING_TO_REFUND') return { ...total, leftToRefund: 0 };
      const rest = error.exit === EXIT.NETWORK
        ? 'the last request is NOT CONFIRMED and may have refunded more: run gems refund again within 24 hours, it goes on with that same request'
        : 'what is left stays in the gem balance: run gems refund again';
      throw new CliError(error.code, `${error.message}. Already refunded: ${gemMoney(total.refunded, total.balance?.currency)}; ${rest}`, error.exit, { ...error.details, refunded: total.refunded, pending: total.pending }, error.source);
    }
    total = total ? { ...total, ...answer, refunded: total.refunded + answer.refunded, pending: total.pending + answer.pending, calls: total.calls + 1 } : { ...answer, calls: 1 };
    const { asOf, leftToRefund } = answer;
    if (!asOf || !leftToRefund || (typeof leftBefore === 'number' && leftToRefund >= leftBefore)) return total;
    const so = total;
    ask = () => next(asOf, so);
  }
}

/** The waits before a later group without an answer is sent again, the same request. */
const GROUP_WAITS_S = [2, 4, 8];
const REFUND_GROUP = 'gems refund, next group';
type Unfinished = Pick<RefundTotal, 'refunded' | 'pending' | 'calls' | 'leftToRefund'> & { asOf: string };

/**
 * A later group of the refund asked at [asOf]: sent again, the same request, after 2, 4 and 8 seconds without an answer.
 * Its key, its date and what is refunded [so] far are kept until it is answered, so that the next run goes on with it.
 */
function refundGroup(ctx: Context, ask: (variables: Record<string, unknown>) => Promise<Refund>, asOf: string, so: Omit<Unfinished, 'asOf'>): Promise<Refund> {
  const kept: Unfinished = { asOf, refunded: so.refunded, pending: so.pending, calls: so.calls, leftToRefund: so.leftToRefund };
  return withIdempotencyKey(ctx, REFUND_GROUP, { asOf }, undefined, async (requestId) => {
    for (const wait of [...GROUP_WAITS_S, undefined]) {
      try { return await ask({ asOf, requestId }); } catch (error) {
        // A request still being applied was waited for already (src/api/session.ts), a session is opened by the person.
        if (wait === undefined || !(error instanceof CliError) || error.exit !== EXIT.NETWORK || ['CONFLICT', 'SESSION_EXPIRED', 'SIGN_IN_REQUIRED'].includes(error.code)) throw error;
        ctx.progress(`No answer (${error.code}): asking for the same refund again in ${wait} s`);
        await ctx.io.sleep(wait * 1000);
      }
    }
    throw new Error('unreachable');
  }, kept);
}

function refundText(r: RefundTotal): string {
  const c = r.balance?.currency;
  const left = r.leftToRefund ?? r.balance?.refundableOnWeb ?? 0;
  return [
    `Refunded ${gemMoney(r.refunded, c)} to the cards of the gem top-ups`,
    ...(r.pending ? [`  ${gemMoney(r.pending, c)} not taken by a card yet: the platform tries again by itself`] : []),
    ...(r.leftInStores ? [`  ${gemMoney(r.leftInStores, c)} topped up in the stores stays in the gem balance`] : []),
    ...(left > 0 ? [`  ${gemMoney(left, c)} still to refund: run breakrocks gems refund again`] : []),
    balanceText(r.balance ?? null),
  ].join('\n');
}

/** `gems refund` on [contract]: group after group once it has `asOf` (refundDocument). */
export const refundCommand = (contract: Contract): Command<{ dryRun?: boolean; idempotencyKey?: string }, unknown> => ({
  name: 'gems refund', summary: 'Refund my unused gem balance topped up on the web',
  description: 'refundGemBalance: the part topped up on the web goes back to the cards that paid it, the oldest gem top-ups first; the part topped up in the stores stays. It covers the gem top-ups made until now, never one made since. GEM_NOTHING_TO_REFUND, GEMS_HUMANS_ONLY, PROVIDER_NOT_AVAILABLE. A run again after no answer (a network failure, an outage of the platform) refunds once: the same command within 24 hours sends the same idempotency key (told on stderr; --idempotency-key gives one).',
  api: 'refundGemBalance', interactive: true,
  examples: ['breakrocks gems refund --yes', 'breakrocks gems refund --dry-run'],
  input: object({ dryRun: bool('Tell what would be refunded, without refunding anything'), idempotencyKey: str(IDEMPOTENCY_KEY_HELP, { pattern: IDEMPOTENCY_KEY_PATTERN }) }),
  output: { description: 'What was refunded (refunded, pending: not taken by a card yet, leftInStores), the gem balance, the number of requests made' },
  run: async (ctx, i) => {
    const { myGemBalance: balance } = await callApi<{ myGemBalance: Balance | null }>(ctx, `{ myGemBalance ${BALANCE} }`);
    if (i.dryRun) return { dryRun: true, operation: 'refundGemBalance', refundableOnWeb: balance?.refundableOnWeb ?? 0, currency: balance?.currency ?? null };
    const { document, byGroups } = refundDocument(contract);
    const ask = async (variables: Record<string, unknown>) => (await callApi<{ refundGemBalance: Refund }>(ctx, document, variables)).refundGemBalance;
    const next = (asOf: string, so: RefundTotal) => refundGroup(ctx, ask, asOf, so);
    const unfinished = byGroups && !i.idempotencyKey ? unfinishedOf(ctx, REFUND_GROUP) as Unfinished | undefined : undefined;
    if (unfinished) {
      await ctx.confirm(`Go on with the refund of your gem balance asked on ${unfinished.asOf} (${gemMoney(unfinished.refunded, balance?.currency)} refunded, its last request not confirmed)? Nothing topped up since is refunded.`, { ...unfinished, currency: balance?.currency ?? null });
      return refundByGroups(() => refundGroup(ctx, ask, unfinished.asOf, unfinished), next, { ...unfinished, balance });
    }
    await ctx.confirm(`Refund ${gemMoney(balance?.refundableOnWeb ?? 0, balance?.currency)} of your gem balance to the cards that paid it?`, { refundableOnWeb: balance?.refundableOnWeb ?? 0, currency: balance?.currency ?? null });
    return refundByGroups(() => withIdempotencyKey(ctx, 'gems refund', {}, i.idempotencyKey, (requestId) => ask({ requestId })), next);
  },
  text: (r) => { const x = r as RefundTotal & { dryRun?: boolean; refundableOnWeb?: number; currency?: string | null }; return x.dryRun ? `refundGemBalance (dry run: nothing sent)\nrefundable: ${gemMoney(x.refundableOnWeb, x.currency)}` : refundText(x); },
});
export const gemsRefund = refundCommand(SERVED);

export const gemsCommands = [gemsOffer, gemsBalance, gemsSend, gemsTopup, gemsSent, gemsStatement, gemsLimit, gemsRefund];
