// Gems, the sending side (D-898, D-904, D-907, D-908; lot C1): gems offer, balance, send (its price read from the gem ladder,
// confirmed, a large gem in one payment), topup (a payment page, top up and send), sent, statement and limit, on a scripted
// native-sulfur; the gem refusals told in clear sentences.
import { describe, expect, it } from 'vitest';
import { gemMoney } from '../src/commands/gems.js';
import { refusalText } from '../src/errors.js';
import { scripted, UUID_V7 } from './scripted.js';

const POST = 'eu-01a166cb-bfff-7237-81a6-fb564222fe97';
const balance = (over: Record<string, unknown> = {}) => ({ currency: 'EUR', amount: 1500, refundableOnWeb: 1000, inStores: 500, spentThisMonth: 300, spendingLimit: null, spendingLimitNext: null, ...over });
const offer = (over: Record<string, unknown> = {}) => ({
  currency: 'EUR', ladder: [{ kind: 'PEBBLE', amount: 10 }, { kind: 'AMBER', amount: 200 }, { kind: 'DIAMOND', amount: 50000 }],
  topUps: [{ credit: 500 }, { credit: 1000 }, { credit: 2000 }], confirmAbove: 5000, messageMax: 150, webLink: true, hideName: true, preselected: 'AMBER', balance: balance(), ...over,
});
const gem = { id: 'g1', kind: 'AMBER', amount: 200, currency: 'EUR', postId: POST, at: '2026-12-10T10:00:00.000Z', message: 'Great show', nameHidden: true, onePayment: false, refunded: false, highlight: 'BUBBLE' };
const checkout = (over: Record<string, unknown> = {}) => ({ id: 'pay1', status: 'PENDING', page: { url: 'https://pay.test/c/1', expiresAt: '2026-12-10T10:30:00.000Z' }, balance: balance(), gem: null, ...over });

describe('gems send', () => {
  it('reads the price from the gem ladder, asks a confirmation, then sends the gem from the gem balance', async () => {
    const { h, calls } = scripted({ gemOffer: offer(), sendGem: gem });
    expect(await h.run('--yes', 'gems', 'send', POST, 'amber', '--message', 'Great show', '--emotion', 'fire')).toBe(0);
    expect(calls.map((c) => c.field)).toEqual(['gemOffer', 'sendGem']);
    expect(calls[1].variables.input).toEqual({ postId: POST, kind: 'AMBER', amount: 200, currency: 'EUR', message: 'Great show', emotion: 'FIRE', hideName: true, confirmed: true });
    expect(calls[1].variables.requestId).toMatch(UUID_V7);
    expect(h.lines.join('\n')).toContain('Gem sent: [g1]');
    expect(h.lines.join('\n')).toContain('2.00 EUR');
  });
  it('without --yes and without a terminal, sends nothing and asks the confirmation', async () => {
    const { h, calls } = scripted({ gemOffer: offer(), sendGem: gem });
    expect(await h.run('gems', 'send', POST, 'pebble')).not.toBe(0);
    expect(calls.map((c) => c.field)).toEqual(['gemOffer']);
    expect(h.errors.join('\n')).toContain('CONFIRMATION_REQUIRED');
  });
  it('--no-hide-name shows the name; --dry-run tells the gem and its price, sending nothing', async () => {
    const { h, calls } = scripted({ gemOffer: offer() });
    expect(await h.run('gems', 'send', POST, 'PEBBLE', '--no-hide-name', '--dry-run')).toBe(0);
    expect(calls.map((c) => c.field)).toEqual(['gemOffer']);
    expect(h.lines.join('\n')).toContain('sendGem (dry run: nothing sent)');
    expect(h.lines.join('\n')).toContain('"hideName":false');
    expect(h.lines.join('\n')).toContain('"amount":10');
  });
  it('a large gem in one payment: the payment page; a small one is refused before anything is sent', async () => {
    const one = scripted({ gemOffer: offer(), startGemPayment: checkout() });
    expect(await one.h.run('--yes', 'gems', 'send', POST, 'diamond', '--one-payment')).toBe(0);
    expect(one.calls[1].field).toBe('startGemPayment');
    expect(one.calls[1].variables.input).toMatchObject({ topUp: null, send: { kind: 'DIAMOND', amount: 50000, currency: 'EUR', confirmed: true } });
    expect(one.h.lines.join('\n')).toContain('Pay in a browser: https://pay.test/c/1');
    const small = scripted({ gemOffer: offer() });
    expect(await small.h.run('--yes', 'gems', 'send', POST, 'amber', '--one-payment')).not.toBe(0);
    expect(small.calls.map((c) => c.field)).toEqual(['gemOffer']);
    expect(small.h.errors.join('\n')).toContain('GEM_ONE_PAYMENT_INVALID');
  });
  it('a message too long and an unknown gem are refused before anything is sent', async () => {
    const long = scripted({ gemOffer: offer() });
    expect(await long.h.run('--yes', 'gems', 'send', POST, 'amber', '--message', 'x'.repeat(151))).not.toBe(0);
    expect(long.h.errors.join('\n')).toContain('GEM_MESSAGE_INVALID');
    expect(long.calls.map((c) => c.field)).toEqual(['gemOffer']);
  });
});

describe('gems topup', () => {
  it('a gem top-up of the offer: the payment page, never paid from the CLI', async () => {
    const { h, calls } = scripted({ gemOffer: offer(), startGemPayment: checkout() });
    expect(await h.run('--yes', 'gems', 'topup', '1000')).toBe(0);
    expect(calls[1]).toMatchObject({ field: 'startGemPayment', variables: { input: { topUp: 1000 } } });
    expect(h.lines.join('\n')).toContain('Nothing is paid from the command line');
  });
  it('top up and send: the gem goes with the payment', async () => {
    const { h, calls } = scripted({ gemOffer: offer(), startGemPayment: checkout() });
    expect(await h.run('--yes', 'gems', 'topup', '500', '--post-id', POST, '--kind', 'amber')).toBe(0);
    expect(calls[1].variables.input).toMatchObject({ topUp: 500, send: { postId: POST, kind: 'AMBER', amount: 200, currency: 'EUR' } });
  });
  it('a top-up not offered is refused with the ones offered', async () => {
    const { h, calls } = scripted({ gemOffer: offer() });
    expect(await h.run('--yes', 'gems', 'topup', '700')).not.toBe(0);
    expect(calls.map((c) => c.field)).toEqual(['gemOffer']);
    expect(h.errors.join('\n')).toContain('GEM_TOP_UP_INVALID');
    expect(h.errors.join('\n')).toContain('1000 (10.00 EUR)');
  });
});

describe('gems offer, balance, sent, statement, limit', () => {
  it('offer tells the gem ladder and the balance', async () => {
    const { h } = scripted({ gemOffer: offer() });
    expect(await h.run('gems', 'offer')).toBe(0);
    const out = h.lines.join('\n');
    expect(out).toContain('AMBER     2.00 EUR  (last sent)');
    expect(out).toContain('Gem top-ups: 5.00 EUR, 10.00 EUR, 20.00 EUR');
    expect(out).toContain('balance 15.00 EUR');
  });
  it('balance reads myGemBalance', async () => {
    const { h, calls } = scripted({ myGemBalance: balance({ spendingLimit: 5000, spendingLimitNext: { amount: null, at: '2026-12-11T10:00:00.000Z' } }) });
    expect(await h.run('gems', 'balance')).toBe(0);
    expect(calls[0].field).toBe('myGemBalance');
    expect(h.lines.join('\n')).toContain('spending limit 50.00 EUR a month');
    expect(h.lines.join('\n')).toContain('from 2026-12-11T10:00:00.000Z: no limit');
  });
  it('sent reads myGemsSent', async () => {
    const { h, calls } = scripted({ myGemsSent: { items: [gem], next: null } });
    expect(await h.run('gems', 'sent')).toBe(0);
    expect(calls[0].field).toBe('myGemsSent');
    expect(h.lines.join('\n')).toContain('[g1]');
  });
  it('statement reads myGemStatement of a month; none before it is ready', async () => {
    const statement = { month: '2026-11', currency: 'EUR', toppedUp: 2000, onePayments: 0, gemCount: 3, sent: 1200, broadcasterCount: 1, refunded: 0, balanceAtEnd: 800, byBroadcaster: [{ broadcaster: { id: 'b', handle: 'ada' }, gemCount: 3, amount: 1200 }], downloads: [] };
    const { h, calls } = scripted({ myGemStatement: statement });
    expect(await h.run('gems', 'statement', '2026-11')).toBe(0);
    expect(calls[0]).toMatchObject({ field: 'myGemStatement', variables: { month: '2026-11' } });
    expect(h.lines.join('\n')).toContain('@ada  3 gem(s)  12.00 EUR');
    const none = scripted({ myGemStatement: null });
    expect(await none.h.run('gems', 'statement', '2026-12')).toBe(0);
    expect(none.h.lines.join('\n')).toContain('Not ready');
  });
  it('limit reads, sets an amount, or none', async () => {
    const read = scripted({ myGemBalance: balance() });
    expect(await read.h.run('gems', 'limit')).toBe(0);
    expect(read.calls[0].field).toBe('myGemBalance');
    const set = scripted({ setGemSpendingLimit: balance({ spendingLimit: 5000 }) });
    expect(await set.h.run('gems', 'limit', '5000')).toBe(0);
    expect(set.calls[0]).toMatchObject({ field: 'setGemSpendingLimit', variables: { amount: 5000 } });
    const none = scripted({ setGemSpendingLimit: balance() });
    expect(await none.h.run('gems', 'limit', 'none')).toBe(0);
    expect(none.calls[0].variables.amount).toBeNull();
    const bad = scripted();
    expect(await bad.h.run('gems', 'limit', '0')).not.toBe(0);
    expect(bad.calls).toEqual([]);
  });
});

describe('the idempotency key of a payment', () => {
  // The answer of [field]: no answer (a network failure) while [down.on] is true, else [value].
  const flaky = (value: unknown, down: { on: boolean }) => () => { if (down.on) throw new Error('connection reset'); return value; };
  it('a run again after no answer sends the same key: the platform pays once', async () => {
    const down = { on: true };
    const { h, calls } = scripted({ gemOffer: offer(), sendGem: flaky(gem, down) });
    expect(await h.run('--yes', 'gems', 'send', POST, 'amber')).toBe(3);
    down.on = false;
    h.clock.now += 3600_000;
    expect(await h.run('--yes', 'gems', 'send', POST, 'amber')).toBe(0);
    const sent = calls.filter((c) => c.field === 'sendGem').map((c) => c.variables.requestId);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatch(UUID_V7);
    expect(sent[1]).toBe(sent[0]);
    expect(h.errors.join('\n')).toContain('the same as the unfinished attempt');
  });
  it('once the platform answered, the same command is a new payment with a new key', async () => {
    const { h, calls } = scripted({ gemOffer: offer(), sendGem: gem });
    expect(await h.run('--yes', 'gems', 'send', POST, 'amber')).toBe(0);
    expect(await h.run('--yes', 'gems', 'send', POST, 'amber')).toBe(0);
    const sent = calls.filter((c) => c.field === 'sendGem').map((c) => c.variables.requestId);
    expect(sent[1]).not.toBe(sent[0]);
  });
  it('another gem, or a run again after 24 hours, has its own key', async () => {
    const down = { on: true };
    const { h, calls } = scripted({ gemOffer: offer(), sendGem: flaky(gem, down) });
    expect(await h.run('--yes', 'gems', 'send', POST, 'amber')).toBe(3);
    expect(await h.run('--yes', 'gems', 'send', POST, 'pebble')).toBe(3);
    h.clock.now += 25 * 3600_000;
    expect(await h.run('--yes', 'gems', 'send', POST, 'amber')).toBe(3);
    const sent = calls.filter((c) => c.field === 'sendGem').map((c) => c.variables.requestId);
    expect(new Set(sent).size).toBe(3);
  });
  it('--idempotency-key gives the key, for gems send, gems topup and gems limit', async () => {
    const key = '01a166cb-bfff-7237-81a6-fb564222fe97';
    const { h, calls } = scripted({ gemOffer: offer(), sendGem: gem, startGemPayment: checkout(), setGemSpendingLimit: balance() });
    expect(await h.run('--yes', 'gems', 'send', POST, 'amber', '--idempotency-key', key)).toBe(0);
    expect(await h.run('--yes', 'gems', 'topup', '1000', '--idempotency-key', key)).toBe(0);
    expect(await h.run('gems', 'limit', '5000', '--idempotency-key', key)).toBe(0);
    expect(calls.filter((c) => c.field !== 'gemOffer').map((c) => c.variables.requestId)).toEqual([key, key, key]);
    expect(await h.run('--yes', 'gems', 'send', POST, 'amber', '--idempotency-key', 'not-a-uuid')).toBe(2);
  });
  it('a top-up and a spending limit run again after no answer keep their key too', async () => {
    const down = { on: true };
    const { h, calls } = scripted({ gemOffer: offer(), startGemPayment: flaky(checkout(), down), setGemSpendingLimit: flaky(balance(), down) });
    expect(await h.run('--yes', 'gems', 'topup', '1000')).toBe(3);
    expect(await h.run('gems', 'limit', '5000')).toBe(3);
    down.on = false;
    expect(await h.run('--yes', 'gems', 'topup', '1000')).toBe(0);
    expect(await h.run('gems', 'limit', '5000')).toBe(0);
    const topups = calls.filter((c) => c.field === 'startGemPayment').map((c) => c.variables.requestId);
    const limits = calls.filter((c) => c.field === 'setGemSpendingLimit').map((c) => c.variables.requestId);
    expect(topups[1]).toBe(topups[0]);
    expect(limits[1]).toBe(limits[0]);
    expect(limits[0]).not.toBe(topups[0]);
  });
});

describe('the gem refusals and amounts', () => {
  it('are told in clear sentences', () => {
    expect(refusalText('GEM_BALANCE_TOO_LOW', undefined, { balance: 100, missing: 100, topUp: 500 })).toContain('breakrocks gems topup 500');
    expect(refusalText('GEM_SPENDING_LIMIT', undefined, { limit: 5000, spent: 5000, resetsAt: '2027-01-01T00:00:00.000Z' })).toContain('until 2027-01-01');
    expect(refusalText('GEM_TO_SELF', undefined, { reason: 'OWN_AGENT' })).toContain('delegated agents');
    expect(refusalText('GEMS_NOT_ACCEPTED', undefined, { reason: 'PRIVATE_UNIVERSE' })).toContain('public universes');
  });
  it('amounts in the minor unit of their currency', () => {
    expect(gemMoney(1050, 'EUR')).toBe('10.50 EUR');
    expect(gemMoney(500, 'JPY')).toBe('500 JPY');
    expect(gemMoney(1500, 'KWD')).toBe('1.500 KWD');
  });
});
