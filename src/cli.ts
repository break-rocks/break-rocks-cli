// The command line: the global options taken out, the command found in the registry, its options
// parsed from its input schema, its answer written in text or JSON, the exit code.
import { createInterface } from 'node:readline/promises';
import { runComplete } from './commands/completion.js';
import { rememberUse } from './completion/model.js';
import { isEnvironment } from './config.js';
import { Context, NO_FLAGS, type GlobalFlags, type Io } from './context.js';
import { CliError, EXIT, asCliError, usageError } from './errors.js';
import { commandHelp, domainOf, groupHelp, isGroup, movedHelp } from './help.js';
import { unknownCommand } from './commands/core.js';
import { terminal, type Output } from './output.js';
import { MAX_WORDS, commandsUnder, deprecationNotice, execute, findCommand, withDefaultAction, type AnyCommand } from './registry.js';
import { renderText, selectFields } from './render.js';
import { parseCommandLine } from './schema.js';
import { VERSION } from './version.js';
import { visible, visibleData, visibleLine } from './visible.js';
import { applyNetwork, redactText } from './network.js';
import { colourEnabled, highlight, paintErr, setColour, truecolorEnabled } from './colour.js';

/** The global options out of [argv] (anywhere before "--"), and the tokens left in order. */
export function parseGlobals(argv: readonly string[]): { flags: GlobalFlags; tokens: string[] } {
  const flags: GlobalFlags = { ...NO_FLAGS };
  const tokens: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--') { tokens.push(...argv.slice(i)); break; }
    const [name, inline] = t.startsWith('--') && t.includes('=') ? [t.slice(0, t.indexOf('=')), t.slice(t.indexOf('=') + 1)] : [t, undefined];
    const value = () => {
      const v = inline ?? argv[++i];
      if (v === undefined) throw usageError('MISSING_VALUE', `${name} needs a value`, { option: name });
      return v;
    };
    switch (name) {
      case '--json': flags.json = true; break;
      case '--quiet': case '-q': flags.quiet = true; break;
      case '--yes': case '-y': flags.yes = true; break;
      case '--no-color': flags.noColor = true; break;
      case '--help': case '-h': flags.help = true; break;
      // --version after a command is its own option (theme publish --version), before one the version of the CLI.
      case '--version': if (tokens.some((x) => !x.startsWith('-'))) tokens.push(t); else flags.version = true; break;
      case '--fields': flags.fields = value().split(',').map((f) => f.trim()).filter(Boolean); break;
      case '--profile': flags.profile = value(); break;
      case '--proxy': flags.proxy = value(); break;
      case '--ca-file': flags.caFile = value(); break;
      case '--backend': flags.backend = value(); break; // checked by the context (src/backend.ts)
      // --agent before the command is the global one (its value is not the command); after it,
      // takeAgentFlag decides (a command may have an option "agent" of its own).
      case '--agent': if (tokens.some((x) => !x.startsWith('-'))) { tokens.push(t); if (inline === undefined && argv[i + 1] !== undefined) tokens.push(argv[++i]); } else flags.agent = value(); break;
      case '--env': {
        // "--env dev|staging|prod" is the environment; a bare --env is left to the command (wallet set --env).
        const v = inline ?? argv[i + 1];
        if (isEnvironment(v)) { flags.env = v; if (inline === undefined) i++; } else if (inline !== undefined) throw usageError('ENV_INVALID', `--env is dev, staging or prod, not "${inline}"`);
        else tokens.push(t);
        break;
      }
      default: tokens.push(t);
    }
  }
  return { flags, tokens };
}

/**
 * The global --agent <name> (a local agent) out of [rest], unless the command has an option "agent" of
 * its own (agent login, agents import, agents show…): then it stays the command's.
 */
export function takeAgentFlag(command: AnyCommand, flags: GlobalFlags, rest: string[]): string[] {
  if (command.input.properties?.agent) return rest;
  const left: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i];
    if (t === '--') { left.push(...rest.slice(i)); break; }
    if (t === '--agent' || t.startsWith('--agent=')) {
      const v = t.includes('=') ? t.slice(t.indexOf('=') + 1) : rest[++i];
      if (!v) throw usageError('MISSING_VALUE', '--agent needs the name of a local agent', { option: '--agent' });
      flags.agent = v;
    } else left.push(t);
  }
  return left;
}

/** Asks a secret in the terminal without echoing it (raw mode; Ctrl-C cancels), on stderr. */
function askSecret(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    process.stderr.write(visibleLine(question));
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');
    let value = '';
    const done = (error?: Error) => {
      input.setRawMode(false);
      input.pause();
      input.removeListener('data', onData);
      process.stderr.write('\n');
      if (error) reject(error); else resolve(value);
    };
    const onData = (chunk: string) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') return done();
        if (c === '\u0003') return done(new CliError('CANCELLED', 'Cancelled: nothing was done.', EXIT.REFUSED));
        if (c === '\u007f' || c === '\b') value = value.slice(0, -1);
        else if (c >= ' ') value += c;
      }
    };
    input.on('data', onData);
  });
}

/** The default input and output of the CLI: the terminal, the environment, fetch, the clock. */
export function defaultIo(out: Output = terminal): Io {
  return {
    out, env: process.env, fetch: globalThis.fetch.bind(globalThis), cwd: process.cwd(),
    interactive: !!process.stdin.isTTY && !!process.stderr.isTTY,
    ask: async (question) => {
      const rl = createInterface({ input: process.stdin, output: process.stderr });
      try { return await rl.question(visibleLine(question)); } finally { rl.close(); }
    },
    secret: askSecret,
    now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    readStdin: async () => { const chunks: Buffer[] = []; for await (const c of process.stdin) chunks.push(c as Buffer); return Buffer.concat(chunks).toString('utf8'); },
    configureNetwork: applyNetwork,
    tty: { out: !!process.stdout.isTTY, err: !!process.stderr.isTTY },
  };
}

/** Writes the answer of [command] as the global options ask, and answers its exit code. */
export function writeAnswer(ctx: Context, command: AnyCommand, result: unknown, input: Record<string, unknown> = {}): number {
  const { out } = ctx.io;
  const { flags } = ctx;
  if (result === undefined) return command.exitCode?.(result) ?? EXIT.OK;
  if (flags.quiet) {
    const id = command.quiet?.(result);
    if (id !== undefined && !flags.json) out.line(id);
    else if (flags.json) out.json(id === undefined ? selectFields(result, flags.fields) : { id });
  } else if (flags.json) out.json(selectFields(result, flags.fields));
  // The help is the text of the CLI itself, already in its colours; every other answer holds texts of strangers.
  else out.line(highlight(flags.fields ? renderText(selectFields(result, flags.fields)) : command.text ? command.text(command.name === 'help' ? result : visibleData(result), input) : renderText(result)));
  return command.exitCode?.(result) ?? EXIT.OK;
}

/** Writes a refusal: JSON on stdout with --json (scripts read one stream), else a line on stderr. */
export function writeError(out: Output, json: boolean, error: CliError): number {
  // A proxy URL, its credentials, never written (README § Proxy).
  const message = redactText(error.message);
  const shown = visible(message);
  if (json) out.json({ error: { ...error.toJSON().error, message } });
  else out.error(`${paintErr.error('Error')} ${paintErr.code(visible(error.code))}${paintErr.error(':')} ${shown}`);
  return error.exit;
}

/** Runs the CLI with [argv] (without node and the script) and answers its exit code. */
export async function run(argv: readonly string[], io: Io): Promise<number> {
  if (argv[0] === '__complete') return runComplete(argv.slice(1), io);
  let json = argv.includes('--json');
  // The colours of this run, before anything is written (a refusal of the command line too).
  const options = argv.slice(0, argv.includes('--') ? argv.indexOf('--') : undefined);
  const colour = (tty: boolean | undefined) => colourEnabled({ env: io.env, tty: !!tty, json: options.includes('--json'), noColor: options.includes('--no-color') });
  setColour({ out: colour(io.tty?.out), err: colour(io.tty?.err), truecolor: truecolorEnabled(io.env) });
  try {
    const { flags, tokens: typed } = parseGlobals(argv);
    const tokens = withDefaultAction(typed);
    json = flags.json;
    const words: string[] = [];
    for (const t of tokens) { if (t.startsWith('-') || words.length === MAX_WORDS) break; words.push(t); }
    const found = findCommand(words);
    if (!found) {
      const ctx = new Context(io, flags);
      const helpCommand = findCommand(['help'])!.command;
      if (flags.version && !words.length) return writeAnswer(ctx, findCommand(['version'])!.command, { version: VERSION });
      if (!words.length) return writeAnswer(ctx, helpCommand, await execute(ctx, helpCommand, {}));
      // A group or a subgroup alone: its help ("breakrocks universes private").
      const path = words.join(' ');
      if (isGroup(path)) return writeAnswer(ctx, helpCommand, { text: groupHelp(path), commands: commandsUnder(path).map(({ name, summary }) => ({ name, summary })) });
      // A domain alone, in any case ("breakrocks talk", "breakrocks Account"): its help; a command or a group of the same name wins above.
      if (words.length === 1 && domainOf(path)) return writeAnswer(ctx, helpCommand, await execute(ctx, helpCommand, { command: [path] }));
      const moved = movedHelp(path);
      if (moved) return writeAnswer(ctx, helpCommand, { text: moved, commands: [] });
      throw unknownCommand(words);
    }
    const { command, alias } = found;
    if (alias) io.out.error(deprecationNotice(alias, command));
    const rest = takeAgentFlag(command, flags, tokens.slice((alias ?? command.name).split(' ').length));
    const ctx = new Context(io, flags);
    const effective = command;
    if (flags.help) return writeAnswer(ctx, findCommand(['help'])!.command, { text: commandHelp(effective), commands: [{ name: effective.name, summary: effective.summary }] });
    const input = parseCommandLine(effective.input, effective.args ?? {}, rest);
    if (!effective.offline) await io.configureNetwork?.(ctx.network());
    const result = await execute(ctx, effective, input);
    const exit = writeAnswer(ctx, effective, result, input);
    if (exit === EXIT.OK) rememberUse(ctx, effective, input, result);
    return exit;
  } catch (error) {
    return writeError(io.out, json, asCliError(error));
  }
}
