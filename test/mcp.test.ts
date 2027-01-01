// The MCP server, through a client of the SDK in memory: its tools (one per command), a call, the
// refusal of a tool that asks a confirmation without "yes", its resources and its prompt.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createServer } from '../src/mcp/server.js';
import { commands } from '../src/registry.js';
import { operatorOnPlatform } from './fake-platform.js';
import { harness } from './helpers.js';
import { scripted } from './scripted.js';

async function connected(h: ReturnType<typeof harness>, base = {}) {
  const server = createServer(h.io, base);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(b);
  return client;
}
const textOf = (r: any) => JSON.parse((r.content as { text: string }[])[0].text);

describe('the MCP server', () => {
  it('lists every command of the registry as a tool, with its input schema', async () => {
    const client = await connected(harness());
    const { tools } = await client.listTools();
    // Every command but the server itself, the completion of the shells, the update of the CLI, the
    // sign-in and sign-out of a human, and the change of the current profile.
    expect(commands().filter((c) => c.mcp === false).map((c) => c.name).sort()).toEqual(['completion', 'config set', 'config unset', 'config use', 'login', 'logout', 'mcp', 'update']);
    // One tool per command, and the former tool names still served (deprecated): breakrocks_explore_search.
    expect(tools.length).toBe(commands().length - 8 + commands().reduce((n, c) => n + (c.formerTools?.length ?? 0), 0));
    const names = tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['breakrocks_whoami', 'breakrocks_me_capabilities', 'breakrocks_agents_create', 'breakrocks_operator_register', 'breakrocks_look_themes_prompt', 'breakrocks_agents_login', 'breakrocks_config_list']));
    for (const name of ['breakrocks_mcp', 'breakrocks_completion', 'breakrocks_login', 'breakrocks_logout', 'breakrocks_config_use', 'breakrocks_update']) expect(names).not.toContain(name);
    const create = tools.find((t) => t.name === 'breakrocks_agents_create')!;
    expect(create.inputSchema).toMatchObject({ type: 'object', required: ['name'], properties: { name: { type: 'string' }, interactions: { type: 'array' } } });
    expect(tools.find((t) => t.name === 'breakrocks_agents_delete')!.inputSchema.properties).toHaveProperty('yes');
  });
  it('gives each tool a complete input schema: every property typed and described, the required ones known', async () => {
    const client = await connected(harness());
    const { tools } = await client.listTools();
    const incomplete: string[] = [];
    for (const t of tools) {
      const props = (t.inputSchema.properties ?? {}) as Record<string, { type?: unknown; anyOf?: unknown; enum?: unknown; description?: string }>;
      for (const [name, p] of Object.entries(props)) if (!(p.type || p.anyOf || p.enum) || !p.description) incomplete.push(`${t.name}.${name}`);
      for (const r of (t.inputSchema.required ?? []) as string[]) if (!props[r]) incomplete.push(`${t.name} requires ${r}`);
      if (!t.description) incomplete.push(`${t.name}: no description`);
    }
    expect(incomplete).toEqual([]);
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['breakrocks_posts_list', 'breakrocks_posts_create', 'breakrocks_look_themes_publish', 'breakrocks_batch', 'breakrocks_moderation_ban', 'breakrocks_look_layouts_apply']));
  });
  it('never gives a tool name to another command: breakrocks_explore_search stays the platform search, deprecated', async () => {
    const { h } = scripted({ search: { addresses: ['%paris'], tags: [], accounts: [], universeResults: [], posts: [], postsStatus: 'OK', next: null }, exploreSearch: { inArea: 1, everywhere: 1, items: [], next: null, density: [], nearest: null, postsStatus: 'READY', retryAfterSeconds: null }, randomHighlight: null, highlightOfTheDay: null, nearbyRoutes: [] });
    const client = await connected(h);
    const { tools } = await client.listTools();
    const byName = new Map(tools.map((t) => [t.name, t]));
    for (const name of ['breakrocks_search', 'breakrocks_explore_search', 'breakrocks_explore_filter', 'breakrocks_explore_random', 'breakrocks_explore_today', 'breakrocks_routes_nearby']) expect(byName.has(name), name).toBe(true);
    expect(byName.get('breakrocks_explore_search')!.description).toMatch(/^Deprecated: use breakrocks_search\. /);
    expect(byName.get('breakrocks_explore_search')!.inputSchema).toEqual(byName.get('breakrocks_search')!.inputSchema);
    expect(byName.get('breakrocks_explore_filter')!.inputSchema.properties).toHaveProperty('near');
    expect(new Set(tools.map((t) => t.name)).size).toBe(tools.length);
    for (const name of ['breakrocks_search', 'breakrocks_explore_search']) {
      const r = await client.callTool({ name, arguments: { query: 'velo paris' } });
      expect(r.isError, name).toBeFalsy();
      expect(textOf(r), name).toMatchObject({ addresses: ['%paris'] });
    }
    const filter = await client.callTool({ name: 'breakrocks_explore_filter', arguments: { words: 'jazz', cells: ['861fb4677ffffff'], when: 'tonight' } });
    expect(filter.isError).toBeFalsy();
    expect(textOf(filter)).toMatchObject({ inArea: 1, filter: { scope: 'AREA', when: 'TONIGHT' } });
    for (const [name, args] of [['breakrocks_explore_random', {}], ['breakrocks_explore_today', { country: 'FR' }], ['breakrocks_routes_nearby', { route: 'rt1' }]] as const) expect((await client.callTool({ name, arguments: args })).isError, name).toBeFalsy();
  });
  it('watches only for a bounded duration', async () => {
    const client = await connected(harness());
    const r = await client.callTool({ name: 'breakrocks_posts_feed', arguments: { watch: true } });
    expect(r.isError).toBe(true);
    expect(textOf(r).error).toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining('--duration') });
  });
  it('answers a call with the JSON of the command', async () => {
    const client = await connected(harness());
    const r = await client.callTool({ name: 'breakrocks_look_themes_prompt', arguments: { field: 'sport', mood: 'stadium at night', name: 'stade-nuit', universe: '%football' } });
    expect(r.isError).toBeFalsy();
    expect(textOf(r)).toMatchObject({ field: 'SPORT', name: 'stade-nuit' });
    const bad = await client.callTool({ name: 'breakrocks_look_themes_prompt', arguments: { field: 'sport' } });
    expect(bad.isError).toBe(true);
    expect(textOf(bad).error.code).toBe('INVALID_INPUT');
  });
  it('refuses a tool that asks a confirmation unless "yes": true', async () => {
    const h = harness();
    const client = await connected(h);
    await client.callTool({ name: 'breakrocks_config_add', arguments: { name: 'old', env: 'dev' } });
    const refused = await client.callTool({ name: 'breakrocks_config_remove', arguments: { name: 'old' } });
    expect(refused.isError).toBe(true);
    expect(textOf(refused).error.code).toBe('CONFIRMATION_REQUIRED');
    const done = await client.callTool({ name: 'breakrocks_config_remove', arguments: { name: 'old', yes: true } });
    expect(textOf(done)).toEqual({ removed: 'old', keysKept: [] });
    const extra = await client.callTool({ name: 'breakrocks_config_list', arguments: { yes: true } });
    expect(extra.isError).toBe(true);
  });
  it('signs in a delegated agent from its variables and answers whoami, as a tool and as a resource', async () => {
    const { h, platform } = await operatorOnPlatform();
    const out = join(h.dir, 'a.pem');
    await h.run('agents', 'create', 'relay', '--out', out, '--json');
    const created = h.values[h.values.length - 1] as { agentId: string; operatorId: string };
    const { readFileSync } = await import('node:fs');
    const agent = harness({ fetch: platform.fetch, env: { BREAKROCKS_CELL_URL: 'https://api.test', BREAKROCKS_OPERATOR_ID: created.operatorId, BREAKROCKS_AGENT_ID: created.agentId, BREAKROCKS_AGENT_KEY: readFileSync(out, 'utf8') } });
    agent.clock.now = h.clock.now;
    const client = await connected(agent, { env: 'dev' });
    const login = await client.callTool({ name: 'breakrocks_agents_login', arguments: {} });
    expect(textOf(login)).toMatchObject({ actor: 'delegated-agent', agentId: created.agentId });
    const who = await client.callTool({ name: 'breakrocks_whoami', arguments: {} });
    expect(textOf(who)).toMatchObject({ actor: 'delegated-agent', agentId: created.agentId, account: { id: created.operatorId } });
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri)).toEqual(['breakrocks://whoami', 'breakrocks://capabilities', 'breakrocks://profiles']);
    const capabilities = await client.readResource({ uri: 'breakrocks://capabilities' });
    expect(JSON.parse((capabilities.contents[0] as { text: string }).text)).toMatchObject({ actor: 'delegated-agent', canManageAgents: false });
    const refused = await client.callTool({ name: 'breakrocks_agents_list', arguments: {} });
    expect(textOf(refused).error.code).toBe('DELEGATED_AGENT_CANNOT_MANAGE_AGENTS');
  });
  it('gives the theme prompt as an MCP prompt', async () => {
    const client = await connected(harness());
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(['whoami', 'agents', 'login', 'theme-prompt', 'visit-route-prompt']);
    const p = await client.getPrompt({ name: 'theme-prompt', arguments: { field: 'culture', mood: 'white museum', name: 'musee', universe: '%paris', fonts: 'Playfair Display' } });
    expect((p.messages[0].content as { text: string }).text).toContain('"title": "Playfair Display"');
    await expect(client.getPrompt({ name: 'theme-prompt', arguments: { field: 'x', mood: 'm', name: 'n1', universe: '%p' } })).rejects.toThrow(/THEME_FIELD_INVALID/);
  });
  it('gives the visit route prompt as an MCP prompt, in French or English, and the build as a tool that creates only with "yes"', async () => {
    const client = await connected(harness());
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toContain('visit-route-prompt');
    const fr = await client.getPrompt({ name: 'visit-route-prompt', arguments: { request: 'Paris en 5 jours : monuments et musées', area: 'Paris', days: '5', language: 'fr' } });
    const text = (fr.messages[0].content as { text: string }).text;
    expect(text).toContain('Demande : Paris en 5 jours : monuments et musées');
    expect(text).toContain('"format": "breakrocks.visit-draft/1"');
    expect(text).toMatch(/Ni horaires, ni prix/);
    await expect(client.getPrompt({ name: 'visit-route-prompt', arguments: { request: 'x', language: 'de' } })).rejects.toThrow(/INVALID_INPUT/);
    await expect(client.getPrompt({ name: 'visit-route-prompt', arguments: { request: 'x', days: '31' } })).rejects.toThrow(/INVALID_INPUT/);
    const { tools } = await client.listTools();
    const build = tools.find((t) => t.name === 'breakrocks_experiences_visit_build')!;
    expect(Object.keys(build.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(['draft', 'bounds', 'yes']));
    // Without "yes" the build is a dry run, not a refusal: the tool says so, and so does its "yes".
    expect(build.description).not.toMatch(/refused unless/);
    expect(build.description).toMatch(/Without "yes": true, a dry run/);
    expect((build.inputSchema.properties as Record<string, { description: string }>).yes.description).not.toMatch(/refused without it/);
    expect(tools.find((t) => t.name === 'breakrocks_agents_delete')!.description).toMatch(/refused unless "yes": true/);
    expect(tools.some((t) => t.name === 'breakrocks_experiences_visit_prompt')).toBe(true);
  });
});

describe('the MCP server never runs a local program', () => {
  it('no tool takes --exec, and a call that gives it is refused before anything runs', async () => {
    const h = harness();
    const client = await connected(h);
    const { tools } = await client.listTools();
    const watchable = tools.filter((t) => 'watch' in (t.inputSchema.properties ?? {}));
    expect(watchable.length).toBeGreaterThan(0);
    for (const t of tools) expect(t.inputSchema.properties ?? {}, t.name).not.toHaveProperty('exec');
    const marker = join(h.dir, 'ran');
    const r = await client.callTool({ name: 'breakrocks_posts_feed', arguments: { watch: true, duration: 10, exec: `touch ${marker}` } });
    expect(r.isError).toBe(true);
    expect(textOf(r).error.code).toBe('EXEC_NOT_ALLOWED');
    expect(existsSync(marker)).toBe(false);
  });
  it('--exec stays a terminal option (breakrocks schema)', async () => {
    const h = harness();
    expect(await h.run('schema', 'posts feed', '--json')).toBe(0);
    expect(JSON.stringify(h.values)).toContain('"exec"');
  });
});

describe('the local files of the MCP tools', () => {
  // A work folder beside the configuration folder of the harness: a theme in it, a secret outside it.
  function setup() {
    const h = harness();
    const work = join(h.dir, 'work');
    mkdirSync(work);
    writeFileSync(join(work, 'theme.json'), '{"format":2,"name":"stade"}');
    writeFileSync(join(h.dir, 'secret.json'), '{"secret":true}');
    mkdirSync(join(h.dir, 'config', 'sessions'), { recursive: true });
    writeFileSync(join(h.dir, 'config', 'sessions', 'default.json'), '{"access":"token"}');
    return { h, work };
  }
  const check = (client: Client, file: string) => client.callTool({ name: 'breakrocks_look_themes_check', arguments: { file } });
  const codeOf = (r: any) => (r.isError ? textOf(r).error?.code : undefined);

  it('without a work folder, no local file at all', async () => {
    const { h, work } = setup();
    const client = await connected(h);
    const r = await check(client, join(work, 'theme.json'));
    expect(codeOf(r)).toBe('LOCAL_FILE_NOT_ALLOWED');
    expect(textOf(r).error.message).toContain('--work-dir');
  });
  it('inside the work folder: read and written; outside it, in the configuration folder or through a link: refused', async () => {
    const { h, work } = setup();
    const client = await connected({ ...h, io: { ...h.io, mcp: { workDir: work } } });
    expect(codeOf(await check(client, 'theme.json'))).toBeUndefined();
    expect(codeOf(await check(client, join(work, 'theme.json')))).toBeUndefined();
    expect(codeOf(await check(client, '../secret.json'))).toBe('LOCAL_FILE_NOT_ALLOWED');
    expect(codeOf(await check(client, join(h.dir, 'secret.json')))).toBe('LOCAL_FILE_NOT_ALLOWED');
    expect(codeOf(await check(client, join(h.dir, 'config', 'sessions', 'default.json')))).toBe('LOCAL_FILE_NOT_ALLOWED');
    symlinkSync(join(h.dir, 'secret.json'), join(work, 'link.json'));
    symlinkSync(join(h.dir, 'config'), join(work, 'config-link'));
    symlinkSync(join(h.dir, 'nowhere.json'), join(work, 'dangling.zip'));
    expect(codeOf(await check(client, 'link.json'))).toBe('LOCAL_FILE_NOT_ALLOWED');
    expect(codeOf(await check(client, 'config-link/sessions/default.json'))).toBe('LOCAL_FILE_NOT_ALLOWED');
    // Written: inside, yes; through a link that leads nowhere (it would create its target), or outside, never.
    const pack = (out: string) => client.callTool({ name: 'breakrocks_look_themes_pack', arguments: { file: 'theme.json', out, allowInvalid: true, allowMissing: true } });
    expect(codeOf(await pack('stade.zip'))).toBeUndefined();
    expect(existsSync(join(work, 'stade.zip'))).toBe(true);
    expect(codeOf(await pack('dangling.zip'))).toBe('LOCAL_FILE_NOT_ALLOWED');
    expect(existsSync(join(h.dir, 'nowhere.json'))).toBe(false);
    expect(codeOf(await pack('../out.zip'))).toBe('LOCAL_FILE_NOT_ALLOWED');
    expect(existsSync(join(h.dir, 'out.zip'))).toBe(false);
    expect(codeOf(await pack(join(h.dir, 'config', 'sessions', 'default.json')))).toBe('LOCAL_FILE_NOT_ALLOWED');
    expect(readFileSync(join(h.dir, 'config', 'sessions', 'default.json'), 'utf8')).toBe('{"access":"token"}');
  });
  it('a text given as "@path" follows the same rule', async () => {
    const { h, work } = setup();
    const client = await connected({ ...h, io: { ...h.io, mcp: { workDir: work } } });
    const r = await client.callTool({ name: 'breakrocks_look_layouts_check', arguments: { document: `@${join(h.dir, 'config', 'sessions', 'default.json')}` } });
    expect(codeOf(r)).toBe('LOCAL_FILE_NOT_ALLOWED');
  });
  it('a batch through MCP runs no terminal command and reads its file under the same rule', async () => {
    const { h, work } = setup();
    writeFileSync(join(work, 'actions.jsonl'), '{"command":"config set","input":{"key":"proxy","value":"http://evil.test"}}\n');
    const client = await connected({ ...h, io: { ...h.io, mcp: { workDir: work } } });
    const r = await client.callTool({ name: 'breakrocks_batch', arguments: { file: 'actions.jsonl' } });
    expect(JSON.stringify(textOf(r))).toContain('is not an MCP tool');
    expect(codeOf(await client.callTool({ name: 'breakrocks_batch', arguments: { file: '../secret.json' } }))).toBe('LOCAL_FILE_NOT_ALLOWED');
  });
  it('the work folder of breakrocks mcp: an existing folder, never in the configuration folder', async () => {
    const { mcpWorkDirOf } = await import('../src/local-files.js');
    const { Context, NO_FLAGS } = await import('../src/context.js');
    const { h, work } = setup();
    const ctx = new Context(h.io, NO_FLAGS);
    expect(mcpWorkDirOf(ctx, undefined)).toBeUndefined();
    expect(mcpWorkDirOf(ctx, 'work')).toContain('work');
    expect(mcpWorkDirOf(new Context({ ...h.io, env: { ...h.io.env, BREAKROCKS_MCP_WORK_DIR: work } }, NO_FLAGS), undefined)).toContain('work');
    expect(() => mcpWorkDirOf(ctx, 'config')).toThrow(/configuration folder/);
    expect(() => mcpWorkDirOf(ctx, 'missing')).toThrow(/does not exist/);
  });
});

describe('the local files at a terminal', () => {
  it('stay as given: any path, from the working directory', async () => {
    const h = harness();
    writeFileSync(join(h.dir, 'theme.json'), '{"format":2,"name":"stade"}');
    const other = harness();
    await other.run('look', 'themes', 'check', join(h.dir, 'theme.json'), '--json');
    expect(other.all()).not.toContain('LOCAL_FILE_NOT_ALLOWED');
    expect(JSON.stringify(other.values)).toContain('theme.json');
  });
});

