// The signature of the executables of a release (scripts/sign-sea.mjs), its programs faked: a secret missing or a step refused
// is never a signed executable, and the SHA-256 given is the one of the signed file.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain script, without types
import { SECRETS as NEEDED, signBinary } from '../scripts/sign-sea.mjs';
import { tempDir } from './helpers.js';

const SECRETS = NEEDED as { darwin: string[]; win32: string[] };

describe('the signature', () => {
  const binary = () => { const file = join(tempDir(), 'breakrocks-test'); writeFileSync(file, 'unsigned'); return file; };
  const all = Object.fromEntries([...SECRETS.darwin, ...SECRETS.win32].map((name) => [name, 'c2VjcmV0']));
  /** Programs that all succeed; signing changes the file; Apple answers [status]. */
  const programs = (status = 'Accepted', fails?: string) => {
    const calls: string[] = [];
    return { calls, run: (program: string, args: string[]) => {
      calls.push(`${program} ${args[0]}`);
      if (fails && `${program} ${args[0]}`.startsWith(fails)) throw new Error(`${fails} failed`);
      if (args[0] === '--force' || args[0] === 'sign') writeFileSync(args.at(-1)!, 'signed');
      if (args[0] === 'list-keychains') return '    "/Users/x/login.keychain-db"\n';
      return args[0] === 'notarytool' ? JSON.stringify({ id: 'n1', status }) : '';
    } };
  };

  it.each(['darwin', 'win32'] as const)('without a secret on %s: refused, the missing one named, nothing run nor written', (platform) => {
    for (const name of SECRETS[platform]) {
      const file = binary();
      const { calls, run } = programs();
      expect(() => signBinary(file, { platform, env: { ...all, [name]: '' }, run })).toThrow(`secrets missing: ${name}`);
      expect(calls).toEqual([]);
      expect(existsSync(`${file}.sha256`)).toBe(false);
    }
  });

  it('refuses a system that has no signature, and a file that is not there', () => {
    expect(() => signBinary(binary(), { platform: 'linux', env: all })).toThrow('no signature exists for linux');
    expect(() => signBinary('/nowhere/bo', { platform: 'darwin', env: all })).toThrow('does not exist');
  });

  it('macOS: signs, checks, notarises, then writes the SHA-256 of the signed file and drops its keychain', () => {
    const file = binary();
    const { calls, run } = programs();
    const digest = signBinary(file, { platform: 'darwin', env: all, run });
    expect(digest).toBe(createHash('sha256').update('signed').digest('hex'));
    expect(readFileSync(`${file}.sha256`, 'utf8')).toBe(`${digest}  breakrocks-test\n`);
    expect(calls.slice(-7)).toEqual(['codesign --force', 'security list-keychains', 'security delete-keychain', 'codesign --verify', 'ditto -c', 'xcrun notarytool', `${file} --version`]);
  });

  it('macOS: Apple refuses the notarisation though its tool exits 0: not signed', () => {
    const file = binary();
    expect(() => signBinary(file, { platform: 'darwin', env: all, run: programs('Invalid').run })).toThrow('did not notarise it: Invalid');
    expect(existsSync(`${file}.sha256`)).toBe(false);
  });

  it.each([['darwin', 'codesign --verify'], ['win32', 'signtool verify']] as const)('%s: a signature that does not check is a failure', (platform, fails) => {
    const file = binary();
    expect(() => signBinary(file, { platform, env: { ...all, SIGNTOOL: 'signtool' }, run: programs('Accepted', fails).run })).toThrow(`${fails} failed`);
    expect(existsSync(`${file}.sha256`)).toBe(false);
  });
});
