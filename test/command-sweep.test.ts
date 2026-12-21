// Every command through its command line, against a fake API (test/sweep.ts): it succeeds on an answer of the served
// schema's shape, it passes a refusal of the server on (exit 1, the server's code, source "platform"), and it refuses
// bad usage (exit 2: an unknown option; its required input missing). What a command does otherwise is written in
// test/sweep-exceptions.ts with the reason; an exception that no longer happens fails too (remove it).
import { describe, expect, it } from 'vitest';
import { commands, type AnyCommand } from '../src/registry.js';
import { REFUSAL_EXCEPTIONS, SUCCESS_EXCEPTIONS, USAGE_EXCEPTIONS } from './sweep-exceptions.js';
import { answering, argvOf, NOT_SWEPT, refusing, sampleArgv, sweep, TEST_REFUSAL, type Outcome } from './sweep.js';

const swept = () => commands().filter((c) => !(c.name in NOT_SWEPT));
const told = (o: Outcome) => `exit ${o.exit}, ${o.requests} request(s)${o.error ? `, ${o.error.code} (${o.error.source})` : ''}`;

/** Runs [check] on every swept command: the ones that fail it and are not excepted, the exceptions that no longer apply. */
async function every(exceptions: Readonly<Record<string, string>>, run: (c: AnyCommand) => Promise<Outcome>, passes: (c: AnyCommand, o: Outcome) => boolean) {
  const unexpected: string[] = [];
  const stale: string[] = [];
  for (const c of swept()) {
    const o = await run(c);
    const ok = passes(c, o);
    if (!ok && !(c.name in exceptions)) unexpected.push(`${c.name}: ${told(o)}`);
    if (ok && c.name in exceptions) stale.push(`${c.name}: passes now (${told(o)}), remove its exception`);
  }
  return { unexpected, stale };
}

describe('every command, against a fake API', () => {
  it('names only commands that exist in its exceptions', () => {
    const names = new Set(commands().map((c) => c.name));
    const unknown = [NOT_SWEPT, SUCCESS_EXCEPTIONS, REFUSAL_EXCEPTIONS, USAGE_EXCEPTIONS].flatMap((e) => Object.keys(e)).filter((n) => !names.has(n));
    expect(unknown).toEqual([]);
  });

  it('succeeds on an answer of the served schema\'s shape (exit 0)', async () => {
    const r = await every(SUCCESS_EXCEPTIONS, (c) => sweep(c, sampleArgv(c), answering), (_c, o) => o.exit === 0);
    expect(r).toEqual({ unexpected: [], stale: [] });
  }, 120_000);

  it('passes a refusal of the server on: exit 1, its code, source platform', async () => {
    // A command that sends nothing (offline, or stopped by a local check first) has no refusal to pass on.
    const r = await every(REFUSAL_EXCEPTIONS, (c) => sweep(c, sampleArgv(c), refusing), (c, o) => (o.requests === 0 ? !!c.offline : o.exit === 1 && o.error?.code === TEST_REFUSAL && o.error.source === 'platform'));
    expect(r).toEqual({ unexpected: [], stale: [] });
  }, 120_000);

  it('refuses an unknown option (exit 2, UNKNOWN_OPTION), nothing sent', async () => {
    const r = await every(USAGE_EXCEPTIONS, (c) => sweep(c, [...argvOf(c, {}), '--not-an-option-of-this-command'], refusing), (_c, o) => o.exit === 2 && o.error?.code === 'UNKNOWN_OPTION' && o.requests === 0);
    expect(r).toEqual({ unexpected: [], stale: [] });
  }, 120_000);

  it('refuses a command line without its required input (exit 2), nothing sent', async () => {
    const needing = swept().filter((c) => c.input.required?.length);
    const failing: string[] = [];
    for (const c of needing) {
      const o = await sweep(c, argvOf(c, {}), refusing);
      if (!(o.exit === 2 && o.requests === 0)) failing.push(`${c.name}: ${told(o)}`);
    }
    expect(failing).toEqual([]);
    expect(needing.length).toBeGreaterThan(300);
  }, 120_000);
});
