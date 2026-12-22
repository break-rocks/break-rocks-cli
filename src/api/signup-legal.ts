// The date of birth and the country of a sign-up (specs v214.0.0, 18 years to register in every country; contracts
// auth.md § POST /auth/complete, accounts.md § Minimum age). The server checks them on its UTC day and refuses a
// registration without them (LEGAL_BIRTH_DATE_REQUIRED) or under the minimum age (MINIMUM_AGE_NOT_MET, errorInfo.minimumAge).
// The CLI checks the same on the UTC day of this computer only to fail fast, before an e-mail is sent; the server's answer
// decides. The date is held in memory for the run and sent once with the completion of a sign-up: never written to a file,
// a log or an output, never sent on a sign-in.
import type { Context } from '../context.js';
import { CliError, EXIT, platformRefusal, usageError } from '../errors.js';
import { authRefusal, type ApiAnswer } from './http.js';

export type SignupLegal = { birthDate: string; country: string };

/** The minimum age of specs v214.0.0, the same in every country (the server's errorInfo.minimumAge tells it on a refusal). */
export const MINIMUM_AGE = 18;
const OLDEST = 130;

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** [text] as a calendar day YYYY-MM-DD that exists (2001-02-29 does not), or undefined. */
function calendarDay(text: string): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return undefined;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(d.getTime()) || dayOf(d.getTime()) !== text ? undefined : text;
}

/** The age in whole years on [today] of a person born on [birth] (both YYYY-MM-DD); born on 29 February, a year older on 1 March. */
export function ageOn(birth: string, today: string): number {
  const years = Number(today.slice(0, 4)) - Number(birth.slice(0, 4));
  return today.slice(5) < birth.slice(5) ? years - 1 : years;
}

/**
 * [birthDate] and [country] checked on the UTC day of [now]: BIRTH_DATE_INVALID (not a past day YYYY-MM-DD of at most 130
 * years), COUNTRY_INVALID (not two letters, ISO 3166-1 alpha-2), MINIMUM_AGE_NOT_MET (under 18 that day). The date is never
 * repeated in a message.
 */
export function checkSignupLegal(birthDate: string, country: string, now: number): SignupLegal {
  const today = dayOf(now);
  const birth = calendarDay(birthDate.trim());
  if (!birth || birth > today || ageOn(birth, today) > OLDEST) throw usageError('BIRTH_DATE_INVALID', 'The date of birth is a past day written YYYY-MM-DD (for example 1990-04-27)');
  const code = country.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) throw usageError('COUNTRY_INVALID', 'The country is a two-letter ISO 3166-1 code (for example FR or US)');
  if (ageOn(birth, today) < MINIMUM_AGE) throw minimumAgeNotMet(MINIMUM_AGE, 'cli');
  return { birthDate: birth, country: code };
}

const minimumAgeNotMet = (minimumAge: number, source: 'cli' | 'platform') =>
  new CliError('MINIMUM_AGE_NOT_MET', `You must be at least ${minimumAge} years old to create an account: nothing was created`, EXIT.REFUSED, { minimumAge }, source);

const legalRequired = () => usageError('LEGAL_BIRTH_DATE_REQUIRED', 'A sign-up needs your date of birth and your country: add --birth-date YYYY-MM-DD and --country <ISO code> (asked in a terminal)');

/**
 * The date of birth and the country of a sign-up: from [given] (--birth-date, --country), what is missing asked in a
 * terminal, else LEGAL_BIRTH_DATE_REQUIRED; checked as above.
 */
export async function signupLegal(ctx: Context, given: { birthDate?: string; country?: string }): Promise<SignupLegal> {
  let { birthDate, country } = given;
  if ((birthDate === undefined || country === undefined) && !ctx.io.interactive) throw legalRequired();
  if (birthDate === undefined) birthDate = (await ctx.io.ask('Your date of birth (YYYY-MM-DD; checked by the server, never kept by the CLI): ')).trim();
  if (country === undefined) country = (await ctx.io.ask('Your country (two letters, ISO 3166-1, e.g. FR or US): ')).trim();
  if (!birthDate || !country) throw legalRequired();
  return checkSignupLegal(birthDate, country, ctx.now());
}

/**
 * The server's refusals of the legal check at `/auth/complete`, told clearly (the proof ticket is not used by them); undefined
 * for another answer.
 */
export function legalRefusal(answer: ApiAnswer): CliError | undefined {
  const j = answer.json as { errorInfo?: { minimumAge?: unknown }; errors?: { extensions?: { errorInfo?: { minimumAge?: unknown } } }[] };
  switch (authRefusal(answer, 'The sign-up').code) {
    case 'MINIMUM_AGE_NOT_MET': {
      const age = Number((j.errorInfo ?? j.errors?.[0]?.extensions?.errorInfo)?.minimumAge);
      return minimumAgeNotMet(Number.isInteger(age) && age > 0 ? age : MINIMUM_AGE, 'platform');
    }
    case 'LEGAL_BIRTH_DATE_REQUIRED':
      return platformRefusal('LEGAL_BIRTH_DATE_REQUIRED', 'The server needs your date of birth and your country to create the account: run login --email again with --sign-up, --birth-date YYYY-MM-DD and --country <ISO code>; nothing was created', { status: answer.status });
    case 'BIRTH_DATE_INVALID':
      return platformRefusal('BIRTH_DATE_INVALID', 'The server refused the date of birth: a past day written YYYY-MM-DD; nothing was created', { status: answer.status });
    case 'COUNTRY_INVALID':
      return platformRefusal('COUNTRY_INVALID', 'The server refused the country: a two-letter ISO 3166-1 code (for example FR or US); nothing was created', { status: answer.status });
    default:
      return undefined;
  }
}
