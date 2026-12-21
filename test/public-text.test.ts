// The references kept out of this public repository (scripts/public-text.mjs): what the guard of npm run lint refuses,
// and the scrub of the texts copied from the specifications (scripts/update-schema.mjs).
import { describe, expect, it } from 'vitest';
// @ts-expect-error the script has no types
import { PATTERNS, scrub, scrubJsonText } from '../scripts/public-text.mjs';

const refused = (text: string) => (PATTERNS as { name: string; re: RegExp }[]).filter(({ re }) => new RegExp(re.source, re.flags).test(text)).map(({ name }) => name);

describe('the guard of the public text', () => {
  it('refuses the ids of internal notes, the code names and the private paths', () => {
    expect(refused('as decided (D-921)')).toEqual(['decision id']);
    expect(refused('A-135: done')).toEqual(['decision id']);
    expect(refused('TO-CONFIRM(x)')).toEqual(['confirmation marker']);
    // The code names are put together here, so that this file does not carry them either.
    for (const name of [['T', 'alc'], ['native-s', 'ulfur'], ['A', 'methyst'], ['M', 'arble'], ['e2e:m', 'arble']]) expect(refused(`the ${name.join('')} schema`)).toEqual(['release code name']);
    expect(refused(`the gem kinds QUARTZ, ${['A', 'METHYST'].join('')}`)).toEqual([]);
    expect(refused('see local/reframing/x.md')).toEqual(['private checkout path']);
    expect(refused('arn:aws:iam::123456789012:role/x')).toEqual(['AWS account id']);
  });
  it('lets the ordinary words through', () => {
    expect(refused('a P-256 key? no: ML-DSA-65, the post p-1, UTF-8, ISO-8601, x-2')).toEqual(['decision id']);
    expect(refused('ML-DSA-65, the post p-1, UTF-8, the server, the API, the former API, Break Rocks')).toEqual([]);
  });
});

describe('the scrub of a copied text', () => {
  it('takes the references out and keeps the sentence', () => {
    expect(scrub('meetup/1 (since D-461): the attendance meetup.')).toBe('meetup/1: the attendance meetup.');
    expect(scrub('The engine multiday/1 (since D-467, the multi-day challenge): a count.')).toBe('The engine multiday/1 (the multi-day challenge): a count.');
    expect(scrub('Since D-481: the key of a match.')).toBe('The key of a match.');
    expect(scrub('challenge/1 and, since D-461, challenge/2 only')).toBe('challenge/1 and challenge/2 only');
    expect(scrub('A visit stage (D-436 (V-2)): a point.')).toBe('A visit stage: a point.');
    expect(scrub('(features/x.feature, D-481, D-488, D-489): 2 to 64')).toBe('(features/x.feature): 2 to 64');
  });
  it('drops a "since" that only named an internal note', () => {
    expect(scrubJsonText('{\n  "since": "D-461",\n  "what": "x (D-461)"\n}\n')).toBe('{\n  "what": "x"\n}\n');
    expect(scrubJsonText('{\n  "since": "v136.5.0"\n}\n')).toBe('{\n  "since": "v136.5.0"\n}\n');
  });
});
