// docs/coverage.md is the coverage map as the registry, the tests and the journeys make it now (test/coverage-map.ts):
// a command added without its row, a test or a journey changed without the map, fails here (npm run gen:coverage).
// The dev journey keeps the base journeys of a person.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { commands } from '../src/registry.js';
import { coverageMarkdown, journeysByCommand, commandsRunBy } from './coverage-map.js';

describe('the coverage map', () => {
  it('is up to date (npm run gen:coverage writes it)', () => {
    const file = readFileSync(join(import.meta.dirname, '..', 'docs', 'coverage.md'), 'utf8').replace(/\r\n/g, '\n');
    expect(file).toBe(coverageMarkdown());
  });
  it('has one row per command', () => {
    const map = coverageMarkdown();
    for (const c of commands()) expect(map.split('\n').filter((l) => l.startsWith(`| \`${c.name}\` |`))).toHaveLength(1);
  });
  it('finds the commands a test or a journey runs', () => {
    expect([...commandsRunBy("await h.run('--env', 'dev', 'posts', 'create', 'hi', '--json')")]).toEqual(['posts create']);
    expect([...commandsRunBy("cli({ input: code(a, b) }, 'login', '--email', address)")]).toEqual(['login']);
    expect([...commandsRunBy("expect(await h.run('feed')).toBe(0)")]).toEqual(['posts feed']);
    expect([...commandsRunBy("commands().find((c) => c.name === 'whoami')")]).toEqual(['whoami']);
    expect([...commandsRunBy("node test/smoke/mcp-stdio.mjs breakrocks_posts_list")]).toEqual(['posts list']);
    expect([...commandsRunBy("h.run(...argv)")]).toEqual([]);
  });
});

describe('the dev journey (scripts/e2e-api-dev.mjs, run after each deployment of the server to dev)', () => {
  it('runs the base journeys of a person', () => {
    const journey = [...journeysByCommand()].filter(([, scripts]) => scripts.includes('e2e-api-dev')).map(([name]) => name);
    const base = ['login', 'whoami', 'posts feed', 'posts create', 'posts reply', 'universes join', 'universes leave', 'connections request', 'connections accept', 'messages direct send', 'messages direct read', 'messages inbox', 'accounts block', 'accounts unblock', 'accounts is-following', 'logout'];
    expect(base.filter((name) => !journey.includes(name))).toEqual([]);
  });
});
