import { visibleJson, visibleLine } from './visible.js';

/**
 * Everything the CLI writes to the terminal goes through here: plain text by default, JSON with
 * --json. Colours only in a terminal, never in JSON, a pipe or an AI agent (src/colour.ts), and
 * never an animation: the text reads the same everywhere. Progress and questions go to stderr, so that stdout carries the answer only.
 * Nothing a terminal would obey leaves here but the colours of the CLI (src/visible.ts).
 */
export type Output = { line: (text: string) => void; error: (text: string) => void; json: (value: unknown) => void };

export const terminal: Output = {
  line: (text) => console.log(visibleLine(text)),
  error: (text) => console.error(visibleLine(text)),
  json: (value) => console.log(visibleJson(JSON.stringify(value, null, 2))),
};

/** An output that writes nothing to stdout (the MCP server: stdout is its protocol); errors still go to stderr. */
export const stderrOnly: Output = {
  line: (text) => console.error(visibleLine(text)),
  error: (text) => console.error(visibleLine(text)),
  json: (value) => console.error(visibleJson(JSON.stringify(value))),
};
