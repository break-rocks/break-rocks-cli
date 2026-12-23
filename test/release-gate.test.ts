// A tag publishes only signed executables, of a commit of main whose CI succeeded (scripts/release-gate.mjs, .github/workflows/release.yml).
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error a plain script, without types
import { isOn, refusal, signatureOff } from '../scripts/release-gate.mjs';
import { tempDir } from './helpers.js';

const run = (over = {}) => ({ name: 'check', status: 'completed', conclusion: 'success', app: { slug: 'github-actions' }, ...over });
const workflow = (name: string) => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
/** The text of the job [name] of a workflow. */
const job = (text: string, name: string) => new RegExp(`^  ${name}:\\n(?:(?:    .*)?\\n)*`, 'm').exec(text)?.[0] ?? '';

describe('the gate of a release', () => {
  it('lets a release through once the executables are signed', () => expect(signatureOff('true')).toBeUndefined());
  it.each([[undefined, /SIGN_BINARIES is not set/], ['', /SIGN_BINARIES is not set/], ['false', /is "false", not "true"/], ['TRUE', /is "TRUE", not "true"/], ['1', /is "1"/], [' true', /is " true"/]])('refuses while SIGN_BINARIES is %j', (value, why) => expect(signatureOff(value)).toMatch(why));

  it.each(['', 'false'])('run with SIGN_BINARIES=%j, stops first, before git nor GitHub is read, and says why', (value) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/release-gate.mjs', import.meta.url))], { cwd: tempDir(), env: { ...process.env, SIGN_BINARIES: value }, encoding: 'utf8' });
    expect(stderr).toBe('');
    expect(stdout).toMatch(/^::error title=Nothing is published::the executables would not be signed: .*No release and no npm package/);
    expect(status).toBe(1);
  });
  it('run with SIGN_BINARIES=true, goes on to the commit: outside a repository, an error', () => {
    const { status, stdout } = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/release-gate.mjs', import.meta.url))], { cwd: tempDir(), env: { ...process.env, SIGN_BINARIES: 'true' }, encoding: 'utf8' });
    expect(status).not.toBe(0);
    expect(stdout).not.toContain('would not be signed');
  });

  it('lets a commit of main whose check succeeded through', () => expect(refusal('abc', true, [run()])).toBeUndefined());
  it.each([
    ['outside main', false, [run()], /not on main/], ['without a check', true, [], /no check/],
    ['its check failed', true, [run({ conclusion: 'failure' })], /failure, not success/], ['its check cancelled', true, [run({ conclusion: 'cancelled' })], /cancelled/],
    ['its check running', true, [run({ status: 'in_progress', conclusion: null })], /in_progress/], ['one check of two failed', true, [run(), run({ conclusion: 'failure' })], /failure/],
    ['a check of another app', true, [run({ app: { slug: 'other' } })], /no check/], ['another check', true, [run({ name: 'test (ubuntu-latest)' })], /no check/],
  ])('refuses a commit: %s', (_what, onMain, runs, why) => expect(refusal('abc', onMain, runs)).toMatch(why));

  it('reads the history: on main, beside it, and an error when git cannot tell', () => {
    const cwd = tempDir();
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    git('init', '-b', 'main');
    git('commit', '--allow-empty', '-m', 'one');
    const one = git('rev-parse', 'HEAD');
    git('commit', '--allow-empty', '-m', 'two');
    git('checkout', '-b', 'beside');
    git('commit', '--allow-empty', '-m', 'three');
    expect(isOn(one, 'main', cwd)).toBe(true);
    expect(isOn(git('rev-parse', 'HEAD'), 'main', cwd)).toBe(false);
    expect(() => isOn(one, 'origin/main', cwd)).toThrow(/cannot tell/);
  });

  it('comes before every job of the release, on the whole history; the CI still names its check so', () => {
    const release = workflow('release.yml');
    expect(job(release, 'gate')).toMatch(/fetch-depth: 0[\s\S]*if: startsWith\(github\.ref, 'refs\/tags\/v'\)[\s\S]*SIGN_BINARIES: \$\{\{ vars\.SIGN_BINARIES \}\}[\s\S]*node scripts\/release-gate\.mjs/);
    expect(job(release, 'build')).toMatch(/^    needs: gate$/m);
    expect(job(release, 'release')).toMatch(/^    needs: build$/m);
    expect(job(release, 'npm')).toMatch(/^    needs: release$/m);
    expect(job(workflow('ci.yml'), 'check')).not.toBe('');
    // Nothing downstream runs after a job that failed or was skipped.
    expect(release).not.toMatch(/always\(\)|!cancelled\(\)|continue-on-error/);
  });

  it('a tag always signs the macOS and Windows executables, and no text announces unsigned ones', () => {
    const build = job(workflow('release.yml'), 'build');
    expect(/if: (.*)\n(?:.*\n)*? +run: node scripts\/sign-sea\.mjs/.exec(build.slice(build.indexOf('- name: Sign')))?.[1]).toBe("startsWith(github.ref, 'refs/tags/v') && runner.os != 'Linux'");
    for (const file of ['.github/workflows/release.yml', 'README.md', 'scripts/install.sh', 'scripts/install.ps1', 'src/commands/update.ts']) {
      expect(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), file).not.toMatch(/not signed(?!\s+in\b)|unsigned/i);
    }
  });
});
