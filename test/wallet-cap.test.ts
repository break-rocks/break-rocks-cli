// The cap of the wallet guards the payments of an agent: raised only by a person at an interactive terminal who confirms
// it (never with --yes alone); through MCP, wallet set only lowers (a lower cap, --no-extra-usage), never a new key, a
// higher cap nor --extra-usage.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Context, NO_FLAGS } from '../src/context.js';
import { createServer } from '../src/mcp/server.js';
import { paidRequest, signPayment, spentToday, type PaymentRequired } from '../src/x402.js';
import { harness, last } from './helpers.js';

/** A profile with a wallet whose cap is 2 US dollars a day; [answers]: what the person types at the terminal. */
async function withWallet(options: { interactive?: boolean; answers?: string[] } = {}) {
  const h = harness(options);
  writeFileSync(join(h.dir, 'wallet.key'), `0x${'11'.repeat(32)}\n`);
  expect(await h.run('wallet', 'set', '--key', join(h.dir, 'wallet.key'), '--max-usd-per-day', '2', '--json')).toBe(0);
  return h;
}
const capOf = (h: ReturnType<typeof harness>) => new Context(h.io, NO_FLAGS).profile().wallet?.maxUsdPerDay;
const extraUsageOf = (h: ReturnType<typeof harness>) => new Context(h.io, NO_FLAGS).profile().wallet?.extraUsage;

async function mcpClient(h: ReturnType<typeof harness>) {
  const server = createServer(h.io);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(b);
  return client;
}
const codeOf = (r: any) => (r.isError ? JSON.parse((r.content as { text: string }[])[0].text).error?.code : undefined);

describe('wallet set at a terminal', () => {
  it('lowers the cap at once', async () => {
    const h = await withWallet();
    expect(await h.run('wallet', 'set', '--max-usd-per-day', '1', '--json')).toBe(0);
    expect(capOf(h)).toBe(1);
  });
  it('raises it only when a person at an interactive terminal confirms it', async () => {
    const yes = await withWallet({ interactive: true, answers: ['y'] });
    expect(await yes.run('wallet', 'set', '--max-usd-per-day', '50', '--json')).toBe(0);
    expect(capOf(yes)).toBe(50);
    const no = await withWallet({ interactive: true, answers: ['n'] });
    expect(await no.run('wallet', 'set', '--max-usd-per-day', '50', '--json')).toBe(1);
    expect(last<{ error: { code: string } }>(no).error.code).toBe('CANCELLED');
    expect(capOf(no)).toBe(2);
  });
  it('without a terminal, a raise is refused, --yes or not', async () => {
    const h = await withWallet();
    for (const argv of [['wallet', 'set', '--max-usd-per-day', '50', '--json'], ['--yes', 'wallet', 'set', '--max-usd-per-day', '50', '--json']]) {
      expect(await h.run(...argv)).toBe(1);
      expect(last<{ error: { code: string } }>(h).error.code).toBe('WALLET_CAP_RAISE_NOT_ALLOWED');
    }
    expect(capOf(h)).toBe(2);
  });
  it('a first wallet above the default cap is a raise too', async () => {
    const h = harness();
    writeFileSync(join(h.dir, 'wallet.key'), `0x${'11'.repeat(32)}\n`);
    expect(await h.run('wallet', 'set', '--key', join(h.dir, 'wallet.key'), '--max-usd-per-day', '10000', '--json')).toBe(1);
    expect(last<{ error: { code: string } }>(h).error.code).toBe('WALLET_CAP_RAISE_NOT_ALLOWED');
    expect(capOf(h)).toBeUndefined();
  });
});

describe('wallet set through MCP', () => {
  it('lowers the cap and turns the extra usage off', async () => {
    const h = await withWallet();
    const client = await mcpClient(h);
    expect(codeOf(await client.callTool({ name: 'breakrocks_wallet_set', arguments: { maxUsdPerDay: 1 } }))).toBeUndefined();
    expect(capOf(h)).toBe(1);
    expect(codeOf(await client.callTool({ name: 'breakrocks_wallet_set', arguments: { maxUsdPerDay: 1, extraUsage: false } }))).toBeUndefined();
    expect(extraUsageOf(h)).toBe(false);
  });
  it('never raises the cap, never turns the extra usage on, never sets a key', async () => {
    const h = await withWallet();
    const client = await mcpClient(h);
    expect(codeOf(await client.callTool({ name: 'breakrocks_wallet_set', arguments: { maxUsdPerDay: 10000 } }))).toBe('WALLET_CAP_RAISE_NOT_ALLOWED');
    expect(codeOf(await client.callTool({ name: 'breakrocks_wallet_set', arguments: { extraUsage: true } }))).toBe('WALLET_CAP_RAISE_NOT_ALLOWED');
    expect(codeOf(await client.callTool({ name: 'breakrocks_wallet_set', arguments: { maxUsdPerDay: 10000, yes: true } }))).toBe('INVALID_INPUT');
    expect(codeOf(await client.callTool({ name: 'breakrocks_wallet_set', arguments: { fromEnv: true } }))).toBe('WALLET_CHANGE_NOT_ALLOWED');
    expect(capOf(h)).toBe(2);
    expect(extraUsageOf(h)).toBeFalsy();
  });
  it('a batch through MCP is held to the same rule', async () => {
    const h = await withWallet();
    const server = createServer({ ...h.io, mcp: { workDir: h.dir } });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(b);
    writeFileSync(join(h.dir, 'raise.jsonl'), '{"command":"wallet set","input":{"maxUsdPerDay":10000}}\n');
    const r = await client.callTool({ name: 'breakrocks_batch', arguments: { file: 'raise.jsonl' } });
    expect(JSON.stringify(r.content)).toContain('WALLET_CAP_RAISE_NOT_ALLOWED');
    expect(capOf(h)).toBe(2);
  });
});

describe('the cap of the day, two payments at the same time', () => {
  const required = { x402Version: 2, resource: { url: 'https://agents.test/x', description: 'x', mimeType: 'application/json' }, accepts: [{ scheme: 'exact', network: 'eip155:8453', amount: '900000', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', payTo: '0x00000000000000000000000000000000000000aa', maxTimeoutSeconds: 300, extra: {} }] } as PaymentRequired;
  /** Two contexts of one folder, as two processes; each signature takes a moment. */
  async function two(cap: string) {
    const h = harness({ payer: async () => { await new Promise((r) => setTimeout(r, 30)); return { 'PAYMENT-SIGNATURE': 'signed' }; } });
    h.io.sleep = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5)));
    writeFileSync(join(h.dir, 'wallet.key'), `0x${'11'.repeat(32)}\n`);
    expect(await h.run('wallet', 'set', '--key', join(h.dir, 'wallet.key'), '--max-usd-per-day', cap)).toBe(0);
    return [0, 1].map(() => new Context(h.io, { ...NO_FLAGS, yes: true }));
  }
  it('are never both signed beyond it', async () => {
    const contexts = await two('1');
    const results = await Promise.allSettled(contexts.map((c) => signPayment(c, required, { what: 'x', confirmed: true })));
    expect(results.map((r) => (r.status === 'rejected' ? r.reason.code : 'signed')).sort()).toEqual(['PAYMENT_DAILY_CAP_EXCEEDED', 'signed']);
    expect(spentToday(contexts[0])).toBe(900000n);
  });
  it('an outage after the signature leaves the payment counted; a refusal does not', async () => {
    const [ctx] = await two('2');
    const pay = (status: number) => paidRequest(ctx, async (headers) => ({ status: headers['PAYMENT-SIGNATURE'] ? status : 402, json: headers['PAYMENT-SIGNATURE'] ? {} : required as unknown as Record<string, unknown>, headers: new Headers() }), { what: 'x', refusal: () => new Error('refused') });
    await expect(pay(400)).rejects.toThrow('refused');
    expect(spentToday(ctx)).toBe(0n);
    await expect(pay(503)).rejects.toThrow('refused');
    expect(spentToday(ctx)).toBe(900000n);
  });
});
