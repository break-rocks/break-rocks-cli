// What this public repository keeps out of its files: the references to the platform's internal notes (decision and
// action ids, the planning markers), the release code names (the application is Break Rocks; its releases' code names
// stay out of the code: the API, the server, the former backend), and the paths of private
// checkouts. PATTERNS is what scripts/check-public-text.mjs refuses (npm run lint); scrub() takes the references out of
// a text copied from the specifications (scripts/update-schema.mjs: the descriptions of schema/experiences).

/** The patterns refused in the tracked files, each with what it catches. */
export const PATTERNS = [
  { name: 'decision id', re: /(?<![\w-])[DAPSG]-\d+\b/g },
  { name: 'confirmation marker', re: /TO-CONFIRM/g },
  // Spelled with a class each, so that this file does not carry them either. The gem kind of the server's contract named
  // after the mineral (all capitals, an enum value) is not the code name.
  { name: 'release code name', re: /t[a]lc|s[u]lfur|m[a]rble/gi },
  { name: 'release code name', re: /[Aa][m]ethyst/g },
  { name: 'private checkout path', re: /(?<![\w./-])(?:local\/(?:reframing|decider|notes|audits)|frontends\/(?:react|flutter)|\.\.\/server\b)/g },
  { name: 'AWS account id', re: /\barn:aws[\w-]*:[\w-]*:[\w-]*:\d{12}\b|\b\d{4}-\d{4}-\d{4}\b(?=.*\baccount)/gi },
];

const ID = String.raw`(?:the server's |server )?[DAPSG]-\d+(?: ?\((?:\d+[a-z]?|[A-Z]-?\d+|X\d+|[a-z])\)| (?:option )?[a-z](?![\w-])| lots? [A-Z]?\d+[a-z0-9]*(?:(?:,| and) [A-Z]?\d+[a-z0-9]*)*| to [DAPSG]-\d+)?`;
const LIST = String.raw`${ID}(?:(?:,| and|, and) ${ID})*`;

/** [text] without the references to the internal notes, its sentences kept. */
export function scrub(text) {
  // A sentence that started with the reference starts with its next word (a code word such as multiday/1 stays as it is).
  const upper = (rest) => (/^[a-z]+[ ,]/.test(rest) ? rest.charAt(0).toUpperCase() + rest.slice(1) : rest);
  return text
    // "(D-461)", "(since D-467)", "(D-436 (V-2))": the parentheses go with them.
    .replace(new RegExp(String.raw` ?\((?:since )?${LIST}\)`, 'g'), '')
    .replace(new RegExp(String.raw` \((?:${LIST}|[A-Z]-\d+)(?: unchanged)?\)`, 'g'), '')
    .replace(new RegExp(String.raw`(^|\. )[Ss]ince ${LIST} \(([^)]*)\): `, 'g'), (_m, before, inside) => `${before}${inside}: `)
    // "(since D-467, the multi-day challenge)", "(D-469: mapChannels ...)": the reference goes, the rest stays.
    .replace(new RegExp(String.raw`\((?:since )?${LIST}(?:[,;:] |, )`, 'g'), '(')
    // "(since v136.5.0, D-436)", "(features/x.feature, D-461)": the reference at the end of a parenthesis.
    .replace(new RegExp(String.raw`[,;] (?:since )?${LIST}(?=\))`, 'g'), '')
    // "Since D-461, x" / "; since D-461, x" at the start of a sentence.
    .replace(new RegExp(String.raw`(^|[.;:] )[Ss]ince ${LIST}[,:] (\S+[ ,]?)`, 'g'), (_m, before, c) => `${before}${before === '' || before.startsWith('.') ? upper(c) : c}`)
    .replace(new RegExp(String.raw`(^|\. )${LIST}[,:] (\S+[ ,]?)`, 'g'), (_m, before, c) => `${before}${upper(c)}`)
    // "and, since D-461, challenge/2", "since D-481, 1 to 2,880".
    .replace(new RegExp(String.raw` (and|or),? [Ss]ince ${LIST},`, 'g'), ' $1')
    .replace(new RegExp(String.raw`,? [Ss]ince ${LIST},`, 'g'), ',')
    .replace(new RegExp(String.raw`[,;] (?:since )?${LIST}(?=[,;:.])`, 'g'), '')
    .replace(new RegExp(String.raw`(the default) ${LIST} guarantees`, 'g'), '$1')
    .replace(/,,/g, ',')
    .replace(/\( /g, '(')
    .replace(/(?<=[^\s|]) {2}(?=[^\s|])/g, ' ');
}

/**
 * The text of a JSON file with every string scrubbed, its layout kept; a `"since"` member that only named an internal
 * note goes (the version of the specifications that brought the engine is not known there).
 */
export function scrubJsonText(text) {
  return text
    .replace(new RegExp(String.raw`^[ \t]*"since": "${LIST}",?\n`, 'gm'), '')
    .replace(/"((?:[^"\\]|\\.)*)"/g, (_s, inner) => `"${scrub(inner)}"`);
}
