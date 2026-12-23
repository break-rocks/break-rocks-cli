// The texts of strangers never act on the terminal (src/visible.ts): a post, a name or the message of a refusal that holds
// terminal sequences or characters that reverse the direction is printed with them written as `\u001b`.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setColour } from '../src/colour.js';
import { stderrOnly, terminal } from '../src/output.js';
import { commands } from '../src/registry.js';
import { renderText } from '../src/render.js';
import { visible, visibleData, visibleLine } from '../src/visible.js';
import { apiError, apiSession, harness } from './helpers.js';
import { HOSTILE, hostile, NOT_SWEPT, sampleArgv, sweep } from './sweep.js';

const ESC = '\u001b';
afterEach(() => { setColour({ out: false, err: false }); vi.restoreAllMocks(); });

describe('the visible form of a text', () => {
  it('writes the control characters, the separators and the overrides of direction as \\uXXXX', () => {
    expect(visible(`a${ESC}[2Jb`)).toBe('a\\u001b[2Jb');
    expect(visible('\u0000\u0007\b\u007f\u009b\u2028\u202e\u2066')).toBe('\\u0000\\u0007\\u0008\\u007f\\u009b\\u2028\\u202e\\u2066');
    expect(visible('over\rwritten')).toBe('over\\u000dwritten');
  });
  it('leaves an ordinary text as it is: lines, tabs, emojis, Arabic with its direction marks, accents', () => {
    for (const text of ['one\ntwo\r\nthree\tfour', '👩‍👩‍👧 é ç', 'مرحبا\u200f (break.rocks)\u200e', '日本語']) expect(visible(text)).toBe(text);
  });
  it('keeps in a line the colours of the CLI only', () => {
    expect(visibleLine(`${ESC}[31mError${ESC}[39m ${ESC}[1;31mX${ESC}[22;39m ${ESC}[8mhidden${ESC}[2J`)).toBe(`${ESC}[31mError${ESC}[39m ${ESC}[1;31mX${ESC}[22;39m \\u001b[8mhidden\\u001b[2J`);
  });
  it('goes through an answer, its keys too, and gives the same object back when nothing changes', () => {
    expect(visibleData({ a: [{ [`k${ESC}`]: `v${ESC}` }], n: 1, d: null })).toEqual({ a: [{ 'k\\u001b': 'v\\u001b' }], n: 1, d: null });
    const clean = { a: [{ k: 'v' }] };
    expect(visibleData(clean)).toBe(clean);
  });
});

describe('an answer as plain text', () => {
  it('shows the sequences of a stranger, in a value, an id, a list, a key', () => {
    const text = renderText({ id: `i${ESC}`, tags: [`t${ESC}`], nested: { [`k${ESC}`]: 'v' }, items: [{ text: HOSTILE }] });
    expect(text).not.toContain(ESC);
    expect(text).toContain('items[0].text: x\\u001b[31m\\u001b[2J\\u009b1A\\u202e\\u000d');
  });
  it('indents the next lines of a value: none can imitate another field', () => {
    expect(renderText({ text: 'hello\nauthor.name: Break Rocks', likes: 1 })).toBe('text: hello\n  author.name: Break Rocks\nlikes: 1');
  });
});

describe('every command in a terminal, the texts of the API written by a stranger', () => {
  it('prints nothing a terminal would obey, but the colours of the CLI', async () => {
    const unsafe: string[] = [];
    let shown = 0;
    for (const c of commands()) {
      if (c.name in NOT_SWEPT) continue;
      const { lines } = await sweep(c, sampleArgv(c), hostile, true);
      for (const line of lines) {
        if (line.includes('\\u001b[2J')) shown++;
        if (visibleLine(line) !== line || line.includes(`x${ESC}[31m`)) { unsafe.push(c.name); break; }
      }
    }
    expect(unsafe).toEqual([]);
    expect(shown).toBeGreaterThan(50);
  }, 120_000);

  it('shows the sequences of the message of a refusal', async () => {
    const h = harness({ env: { BREAKROCKS_CELL_URL: 'https://api.test' }, fetch: (async () => Response.json({ data: null, errors: [apiError({ errorType: 'NOPE', message: `refused ${HOSTILE}` })] })) as typeof fetch });
    apiSession(h.io, 'human');
    expect(await h.run('posts', 'show', 'p1')).toBe(1);
    expect(h.errors.join('\n')).toContain('refused x\\u001b[31m\\u001b[2J');
    expect(h.errors.join('\n')).not.toContain(ESC);
  });
});

describe('the terminal itself, the last guard', () => {
  it.each([['the terminal', terminal], ['the MCP server', stderrOnly]])('%s: a line, an error, a JSON value', (_name, out) => {
    const written: string[] = [];
    const keep = (t: unknown) => { written.push(String(t)); };
    vi.spyOn(console, 'log').mockImplementation(keep);
    vi.spyOn(console, 'error').mockImplementation(keep);
    out.line(`${ESC}[1mbold${ESC}[22m ${ESC}]52;c;AAAA\u0007`);
    out.error(`refused ${ESC}[2J`);
    out.json({ text: `a${ESC}\u009b\u202e` });
    expect(written.slice(0, 2)).toEqual([`${ESC}[1mbold${ESC}[22m \\u001b]52;c;AAAA\\u0007`, 'refused \\u001b[2J']);
    expect(written[2]).not.toMatch(/[\u001b\u009b\u202e]/);
    expect(JSON.parse(written[2])).toEqual({ text: `a${ESC}\u009b\u202e` });
  });
});
