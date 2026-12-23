// The texts of strangers in a terminal: a post, a display name, the title of a link or the message of a refusal may
// hold terminal sequences (erase the lines above, imitate an answer of the CLI, replace the clipboard) or characters
// that reverse the direction of what follows. They are printed in a visible form (`\u001b`), never sent to the terminal.

// The control characters (C0 without tab and line feed, a carriage return alone, DEL, C1), the line and paragraph
// separators, the embeddings, overrides and isolates of direction. The direction marks (U+200E, U+200F, U+061C) reverse
// nothing and belong to plain Arabic or Hebrew texts: left as they are.
const UNSEEN = /\r(?!\n)|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
// The sequences this CLI writes itself (src/colour.ts): its palette and its swatches, nothing else.
const OWN = /(\x1b\[(?:1|2|22|3[1-6]|39|1;31|22;39|39;49|48;2;\d{1,3};\d{1,3};\d{1,3};(?:30|97))m)/;

/** [text] with every character a terminal would obey written as `\u001b`. */
export const visible = (text: string): string => text.replace(UNSEEN, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** What the CLI is about to write: its own colours kept, everything else visible (the last guard, src/output.ts). */
export const visibleLine = (text: string): string => text.split(OWN).map((part, i) => (i % 2 ? part : visible(part))).join('');

/** A JSON text, still the same value once read: what JSON leaves as is (DEL, C1, the direction characters) escaped too. */
export const visibleJson = (json: string | undefined): string => visible(json ?? 'null');

/** An answer of the platform with every text and every key in it visible; the same object when nothing changes. */
export function visibleData<T>(value: T): T {
  if (typeof value === 'string') return visible(value) as T;
  if (Array.isArray(value)) {
    const items = value.map((v) => visibleData(v as unknown));
    return items.some((v, i) => v !== value[i]) ? (items as T) : value;
  }
  if (typeof value !== 'object' || value === null || ![Object.prototype, null].includes(Object.getPrototypeOf(value) as object | null)) return value;
  const before = Object.entries(value);
  const after = before.map(([k, v]) => [visible(k), visibleData(v as unknown)] as const);
  return after.some(([k, v], i) => k !== before[i][0] || v !== before[i][1]) ? (Object.fromEntries(after) as T) : value;
}
