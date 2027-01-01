// breakrocks mcp: the MCP server on stdio, until the client closes it.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from '../mcp/server.js';
import { setColour } from '../colour.js';
import { stderrOnly } from '../output.js';
import type { Command } from '../registry.js';
import type { Context } from '../context.js';
import type { ServerFlags } from '../mcp/server.js';
import { object, str } from '../schema.js';
import { MCP_WORK_DIR_VARIABLE, mcpWorkDirOf } from '../local-files.js';

/** What every tool of the server runs with: the profile, the environment, the local agent and the backend given to `breakrocks mcp`. */
export const serverFlagsOf = (ctx: Context): ServerFlags => ({ profile: ctx.flags.profile, env: ctx.flags.env, agent: ctx.agentName, backend: ctx.flags.backend });

export const mcpCommand: Command<{ workDir?: string }, undefined> = {
  name: 'mcp', summary: 'Start the MCP server on stdio: every command as a tool, for Claude Code, Codex, an agent',
  description: 'Tools breakrocks_<group>_<action> (the input schemas of `breakrocks schema all`), resources breakrocks://whoami, breakrocks://capabilities and breakrocks://profiles, the prompts theme-prompt, visit-route-prompt, whoami, agents and login. Uses the current profile, or --profile and --env given here; --proxy and --ca-file given here (or the profile, or the environment) apply to every tool; --agent <name> (or BREAKROCKS_AGENT) acts as that local agent, signed in and renewed on its own. A tool that asks a confirmation needs "yes": true. The tools run no local program (no --exec) and read or write local files ("@path", --file, --out, images, keys) only inside the work folder given with --work-dir (or ' + MCP_WORK_DIR_VARIABLE + '), never in the configuration folder of the CLI; without a work folder, no local file. Through a tool, wallet set only lowers the cap of the wallet. README § MCP: how to plug it in.',
  examples: ['breakrocks mcp', 'breakrocks mcp --agent herald', 'breakrocks mcp --work-dir ~/agent-files', 'breakrocks --profile herald mcp', 'claude mcp add breakrocks -- npx -y breakrocks mcp'],
  input: object({ workDir: str(`The work folder of the tools: the only local files they read and write (else ${MCP_WORK_DIR_VARIABLE}; none: no local file)`) }), output: { type: 'null', description: 'Nothing: the server speaks MCP on stdio until it is closed' }, offline: true, mcp: false,
  run: async (ctx, { workDir }) => {
    const work = mcpWorkDirOf(ctx, workDir);
    // The commands it serves call the network (README § Proxy): its settings apply to the whole server.
    await ctx.io.configureNetwork?.(ctx.network());
    // Never a colour in what the tools answer (stdout is the protocol).
    setColour({ out: false, err: false });
    if (work) ctx.io.out.error(`MCP tools: local files only in ${work}`);
    const server = createServer({ ...ctx.io, out: stderrOnly, interactive: false, mcp: { ...(work ? { workDir: work } : {}) } }, serverFlagsOf(ctx));
    // Until the client closes the connection, or stdin ends (the client went away).
    const closed = new Promise<void>((resolve) => {
      server.onclose = () => resolve();
      process.stdin.once('end', () => resolve());
      process.stdin.once('close', () => resolve());
    });
    await server.connect(new StdioServerTransport());
    await closed;
    await server.close().catch((e: unknown) => ctx.io.out.error(`The MCP server did not close cleanly: ${(e as Error).message}`));
    return undefined;
  },
};
