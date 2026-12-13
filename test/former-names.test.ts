// The names renamed in 0.66.0 (src/former-names.ts): still read until the next major version, each with a one-line
// deprecation warning on stderr. The former names come from the module itself, so that no other file spells them.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeKeychain, harness, last } from './helpers.js';
import { Context, NO_FLAGS } from '../src/context.js';
import { apiBase } from '../src/api/http.js';
import { readApiSession, saveApiSession, type ApiSession } from '../src/api/session.js';
import { currentSessionFile, envValue, FORMER_BACKEND, formerKeychainAccount, formerSessionFile, RENAMED_ENV } from '../src/former-names.js';

const warnings = (errors: string[]) => errors.filter((e) => e.startsWith('warning: '));

describe('the former names of the environment variables', () => {
  it('are read when the current ones are not set, with one warning per run', () => {
    const h = harness({ env: { [RENAMED_ENV.BREAKROCKS_CELL_URL]: 'https://former.test/' } });
    const ctx = new Context(h.io, NO_FLAGS);
    expect(apiBase(ctx, 'dev')).toBe('https://former.test');
    expect(apiBase(ctx, 'prod')).toBe('https://former.test');
    expect(warnings(h.errors)).toEqual([`warning: ${RENAMED_ENV.BREAKROCKS_CELL_URL} is deprecated, use BREAKROCKS_CELL_URL (still read until the next major version)`]);
  });
  it('give way to the current ones, without a warning', () => {
    const env = Object.fromEntries(Object.entries(RENAMED_ENV).flatMap(([current, former]) => [[current, `https://${current.toLowerCase()}.test`], [former, 'https://former.test']]));
    const h = harness({ env });
    const ctx = new Context(h.io, NO_FLAGS);
    for (const current of Object.keys(RENAMED_ENV) as (keyof typeof RENAMED_ENV)[]) expect(envValue(ctx, current)).toBe(`https://${current.toLowerCase()}.test`);
    expect(apiBase(ctx, 'dev')).toBe('https://breakrocks_cell_url.test');
    expect(h.errors).toEqual([]);
  });
  it('are not read at all when neither is set', () => {
    const h = harness();
    expect(apiBase(new Context(h.io, NO_FLAGS), 'dev')).toBe('https://eu.api.dev.break.rocks');
    expect(h.errors).toEqual([]);
  });
});

describe('the former name of the backend', () => {
  it('is taken by --backend and BREAKROCKS_BACKEND with a warning; api is taken silently', async () => {
    const option = harness();
    expect(await option.run('--backend', FORMER_BACKEND, 'whoami', '--json')).toBe(3);
    expect(last(option)).toMatchObject({ error: { code: 'SIGN_IN_REQUIRED' } });
    expect(warnings(option.errors)).toEqual([expect.stringMatching(/^warning: --backend \S+ is deprecated, use --backend api or leave it out/)]);
    const variable = harness({ env: { BREAKROCKS_BACKEND: FORMER_BACKEND } });
    expect(await variable.run('whoami', '--json')).toBe(3);
    expect(warnings(variable.errors)).toEqual([expect.stringMatching(/^warning: BREAKROCKS_BACKEND \S+ is deprecated, use BREAKROCKS_BACKEND=api/)]);
    const current = harness({ env: { BREAKROCKS_BACKEND: 'api' } });
    expect(await current.run('--backend', 'api', 'whoami', '--json')).toBe(3);
    expect(warnings(current.errors)).toEqual([]);
  });
  it('stays quiet with --quiet', async () => {
    const h = harness();
    expect(await h.run('--backend', FORMER_BACKEND, '--quiet', 'whoami', '--json')).toBe(3);
    expect(warnings(h.errors)).toEqual([]);
  });
});

describe('a session saved under the former names', () => {
  const session = (storage: 'keychain' | 'file'): ApiSession => ({
    backend: 'api', env: 'prod', cell: 'eu', accountId: 'eu_a', handle: 'ada', kind: 'untrusted', method: 'email', signedInAt: '2026-10-23T10:00:00.000Z',
    accessExpiresAt: '2099-01-01T00:00:00.000Z', storage, access: 'a.b.c', refresh: 'r1',
  });
  /** Saves [s] for the profile, then puts it back under its former file name, backend value and keychain entry. */
  const saveFormer = (ctx: Context, s: ApiSession, keychain: ReturnType<typeof fakeKeychain>) => {
    saveApiSession(ctx, s);
    const file = join(ctx.store.dir, 'sessions', 'default.session.json');
    const meta = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    writeFileSync(formerSessionFile(file), JSON.stringify({ ...meta, backend: FORMER_BACKEND }));
    renameSync(file, `${file}.gone`);
    for (const [account, secret] of [...keychain.entries]) { keychain.entries.delete(account); keychain.entries.set(formerKeychainAccount(account), secret); }
    return file;
  };

  it('is moved to the current names the first time it is read: its file, its backend value, its keychain entry', () => {
    const keychain = fakeKeychain(true);
    const h = harness({ keychain });
    const ctx = new Context(h.io, NO_FLAGS);
    const file = saveFormer(ctx, session('keychain'), keychain);
    expect(readApiSession(ctx)).toMatchObject({ accountId: 'eu_a', access: 'a.b.c', refresh: 'r1', storage: 'keychain' });
    expect(existsSync(file)).toBe(true);
    expect(existsSync(formerSessionFile(file))).toBe(false);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ backend: 'api' });
    expect([...keychain.entries.keys()].every((k) => k.startsWith('session:'))).toBe(true);
    expect(warnings(h.errors)).toEqual([expect.stringMatching(/^warning: moved sessions\/\S+ to sessions\/default\.session\.json: the former file name is deprecated/)]);
    // Read again: nothing more to move, no second warning.
    expect(readApiSession(ctx)).toMatchObject({ accountId: 'eu_a' });
    expect(warnings(h.errors)).toHaveLength(1);
  });
  it('keeps its tokens when they are in its file', () => {
    const keychain = fakeKeychain(false);
    const h = harness({ keychain });
    const ctx = new Context(h.io, NO_FLAGS);
    saveFormer(ctx, session('file'), keychain);
    expect(readApiSession(ctx)).toMatchObject({ accountId: 'eu_a', access: 'a.b.c', storage: 'file' });
  });
  it('is gone (sign in again) when its keychain entry is missing', () => {
    const keychain = fakeKeychain(true);
    const h = harness({ keychain });
    const ctx = new Context(h.io, NO_FLAGS);
    const file = saveFormer(ctx, session('keychain'), keychain);
    keychain.entries.clear();
    expect(readApiSession(ctx)).toBeUndefined();
    expect(existsSync(file)).toBe(false);
  });
  it('moves the other files of the sessions folder (a pending sign-in, an e-mail change) the same way', () => {
    const h = harness();
    const ctx = new Context(h.io, NO_FLAGS);
    for (const name of ['default.sign-in-pending.json', 'default.email-change.json']) {
      const path = join(ctx.store.dir, 'sessions', name);
      saveApiSession(ctx, session('file')); // creates the folder
      writeFileSync(formerSessionFile(path), '{"email":"ada@example.com"}');
      expect(currentSessionFile(ctx, path)).toBe(path);
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ email: 'ada@example.com' });
      expect(existsSync(formerSessionFile(path))).toBe(false);
    }
    expect(warnings(h.errors)).toHaveLength(2);
  });
});
