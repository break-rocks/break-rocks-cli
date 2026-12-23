// What a command runs with: the terminal (or the MCP server), the environment, the network, the
// configuration of the user and the global options. Tests give fakes for each.
import { ConfigStore, DEFAULT_PROFILE, configDir, migrateConfig, type Environment, type Profile } from './config.js';
import type { Keychain } from './keychain.js';
import { profileOfAgent, requireLocalAgent, sessionNameOf } from './local-agents.js';
import { CliError, EXIT, usageError } from './errors.js';
import type { Output } from './output.js';
import type { Payer } from './payment-types.js';
import { networkSettings, profileProxy, type NetworkSettings } from './network.js';
import { checkBackend } from './backend.js';

export type Io = {
  out: Output;
  env: NodeJS.ProcessEnv;
  fetch: typeof fetch;
  cwd: string;
  /** Whether a person can answer a question (stdin and stderr are terminals); never in the MCP server. */
  interactive: boolean;
  ask: (question: string) => Promise<string>;
  /** Asks a secret (a password) without echoing it; absent where nobody can answer. */
  secret?: (question: string) => Promise<string>;
  /** Opens a web address in the browser of the person (login --browser); false when it could not. */
  openUrl?: (url: string) => Promise<boolean>;
  /** The executable that runs (update: tests give a file; by default the single executable, or the npm package). */
  executable?: { path: string; kind: 'binary' | 'npm' | 'source' };
  /** The version an executable answers (update: tests give a fake; by default it is run). */
  versionOf?: (path: string) => Promise<string>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** The text piped on stdin ("-" as a text or a file); absent in the MCP server, whose stdin is the protocol. */
  readStdin?: () => Promise<string>;
  /** The WebSocket of the real-time updates (tests give a fake; by default the WebSocket of Node). */
  WebSocket?: typeof globalThis.WebSocket;
  /** --watch gives back the new items in its answer instead of writing them (the MCP server). */
  collectWatch?: boolean;
  /**
   * Set in the MCP server (an agent calls the tools): no --exec, the local files only inside [workDir] (src/local-files.ts),
   * none without it; the cap of the wallet only lowered.
   */
  mcp?: { workDir?: string };
  /** The x402 payer (tests give a fake; by default the wallet of the profile signs with @x402/evm). */
  payer?: Payer;
  /** The system keychain (tests give a fake; by default the one of the system). */
  keychain?: Keychain;
  /** Makes the network settings those of the requests of the process (by default the global dispatcher of undici; tests leave it out). */
  configureNetwork?: (settings: NetworkSettings) => Promise<void>;
  /** Whether stdout and stderr are terminals (the colours, README § Colour); absent: neither (tests, the MCP server). */
  tty?: { out: boolean; err: boolean };
};

export type GlobalFlags = {
  json: boolean; quiet: boolean; fields?: string[]; profile?: string; env?: Environment; yes: boolean; help: boolean; version: boolean;
  /** A local agent to act as (--agent; else BREAKROCKS_AGENT). */
  agent?: string;
  /** The proxy of every request (--proxy), before the one of the profile and of the environment. */
  proxy?: string;
  /** A CA bundle added to the authorities (--ca-file), before the one of the profile. */
  caFile?: string;
  /** No colour (--no-color). */
  noColor?: boolean;
  /** --backend api, as given (deprecated: the only backend, checked by the context, src/backend.ts). */
  backend?: string;
};
export const NO_FLAGS: GlobalFlags = { json: false, quiet: false, yes: false, help: false, version: false };

export class Context {
  readonly io: Io;
  readonly flags: GlobalFlags;
  readonly store: ConfigStore;
  readonly profileName: string;
  /** The local agent the commands act as (--agent, else BREAKROCKS_AGENT unless --profile is given). */
  readonly agentName?: string;
  constructor(io: Io, flags: GlobalFlags) {
    this.io = io;
    this.flags = flags;
    // --backend api and BREAKROCKS_BACKEND=api are still taken (deprecated); legacy is refused (src/backend.ts).
    if (flags.backend !== undefined) checkBackend(this, flags.backend, '--backend');
    if (io.env.BREAKROCKS_BACKEND?.trim()) checkBackend(this, io.env.BREAKROCKS_BACKEND, 'BREAKROCKS_BACKEND');
    const dir = configDir(io.env);
    migrateConfig(io.env, dir, process.platform, (why) => this.notice(why));
    this.store = new ConfigStore(dir);
    this.agentName = flags.agent ?? (flags.profile ? undefined : io.env.BREAKROCKS_AGENT?.trim() || undefined);
    this.profileName = this.agentName ? sessionNameOf(this.agentName) : flags.profile ?? io.env.BREAKROCKS_PROFILE ?? this.store.read().current ?? DEFAULT_PROFILE;
  }
  get env() { return this.io.env; }
  get out() { return this.io.out; }
  now() { return this.io.now(); }

  /** The profile in use: the one saved, else a new one in production (or the environment of --env). */
  profile(): Profile {
    if (this.agentName) {
      const agent = profileOfAgent(requireLocalAgent(this.store, this.agentName));
      if (this.flags.env && this.flags.env !== agent.env) throw usageError('ENV_MISMATCH', `The local agent "${this.agentName}" is of ${agent.env}, not ${this.flags.env}`, { agent: this.agentName, env: agent.env });
      return agent;
    }
    const saved = this.store.profile(this.profileName);
    const wanted = this.flags.env;
    if (!saved) return { env: wanted ?? 'prod' };
    if (wanted && wanted !== saved.env) {
      if (saved.kind) {
        throw usageError('ENV_MISMATCH', `The profile "${this.profileName}" holds an account of ${saved.env}: use another profile for ${wanted} (breakrocks config add <name> --env ${wanted})`, { profile: this.profileName, env: saved.env });
      }
      return { ...saved, env: wanted };
    }
    return saved;
  }
  /** The network settings of this run: --proxy and --ca-file, else the profile, else the environment (README § Proxy). */
  network(): NetworkSettings {
    const saved = this.agentName ? undefined : this.store.profile(this.profileName);
    return networkSettings(this.flags, { ...saved, proxy: profileProxy(this.store, this.profileName, saved) }, this.io.env, this.io.cwd);
  }

  /** Saves the profile (a local agent is kept in its agent.json, not as a profile). */
  saveProfile(profile: Profile): void { if (!this.agentName) this.store.saveProfile(this.profileName, profile); }

  /** Writes a notice to stderr that a script should see too (with --json; never with --quiet). */
  notice(text: string): void { if (!this.flags.quiet) this.io.out.error(text); }

  /** Writes a line of progress to stderr (never with --quiet or --json, never on stdout). */
  progress(text: string): void { if (!this.flags.quiet && !this.flags.json) this.io.out.error(text); }

  /**
   * Asks a person to confirm [question] (an irreversible action, a payment): done with --yes (or
   * "yes": true from an MCP client), asked when a person can answer, else refused with
   * CONFIRMATION_REQUIRED (exit 2): a script or an agent passes --yes.
   */
  async confirm(question: string, details: Record<string, unknown> = {}): Promise<void> {
    if (this.flags.yes) return;
    if (!this.io.interactive) throw usageError('CONFIRMATION_REQUIRED', `${question} Pass --yes to confirm.`, { question, ...details });
    const answer = (await this.io.ask(`${question} [y/N] `)).trim();
    if (!/^(y|yes|o|oui)$/i.test(answer)) throw new CliError('CANCELLED', 'Cancelled: nothing was done.', EXIT.REFUSED);
  }
}
