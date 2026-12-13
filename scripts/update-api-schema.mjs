#!/usr/bin/env node
// Copies the schema the server serves (its API_SDL, src/api/sdl.ts of a checkout of the server) into
// schema/api/server.graphql without its descriptions (they cite the server's internal notes; the CLI reads the types,
// the fields and the arguments only), with the server's commit in schema/api/VERSION, then regenerates
// src/api/schema.generated.ts. Usage: npm run update:api-schema [-- <server checkout>] (default: a sibling checkout)
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutDescriptions } from './gen-schema-lib.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const server = resolve(process.argv[2] ?? join(root, '..', 'server'));
const program = `import { API_SDL } from ${JSON.stringify(join(server, 'src/api/sdl.ts'))};
import { buildSchema, printSchema } from ${JSON.stringify(join(server, 'node_modules/graphql/index.js'))};
process.stdout.write(printSchema(buildSchema(API_SDL)));`;
const sdl = execFileSync(join(server, 'node_modules', '.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx'), ['--eval', program], { cwd: server, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const commit = execFileSync('git', ['-C', server, 'rev-parse', '--short=8', 'HEAD'], { encoding: 'utf8' }).trim();
mkdirSync(join(root, 'schema', 'api'), { recursive: true });
writeFileSync(join(root, 'schema', 'api', 'server.graphql'), withoutDescriptions(sdl));
writeFileSync(join(root, 'schema', 'api', 'VERSION'), `${commit}\n`);
execFileSync(process.execPath, [join(root, 'scripts', 'gen-api-schema.mjs')], { stdio: 'inherit' });
