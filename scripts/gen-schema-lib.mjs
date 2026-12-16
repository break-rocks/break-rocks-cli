// The served schema in its compact form (scripts/gen-api-schema.mjs; test/api.test.ts): the SDL files
// read in the order of their names, parsed by graphql-js (descriptions and comments dropped), the AppSync
// scalars declared (the contract does not declare them).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSchema, isEnumType, isInputObjectType, isInterfaceType, isObjectType, isScalarType, isUnionType, parse as parseSdl, print, visit } from 'graphql';

/**
 * The SDL without its descriptions and comments: what the copies in schema/ keep (the CLI reads the types, the fields
 * and the arguments only; the descriptions of the server cite its internal notes, which stay out of this repository).
 */
export function withoutDescriptions(sdl) {
  // A deprecation keeps its mark without its reason (a reason cites the server's internal notes as a description does).
  const doc = visit(parseSdl(sdl, { noLocation: true }), {
    enter: (node) => ('description' in node && node.description ? { ...node, description: undefined } : undefined),
    Directive: (node) => (node.name.value === 'deprecated' && node.arguments?.length ? { ...node, arguments: [] } : undefined),
  });
  return `${print(doc)}\n`;
}

/** The scalars of AppSync, declared for graphql-js when the SDL uses them. */
export const AWS_SCALARS = ['AWSDateTime', 'AWSDate', 'AWSTime', 'AWSTimestamp', 'AWSURL', 'AWSJSON', 'AWSEmail', 'AWSPhone', 'AWSIPAddress'];

/** The SDL of a folder of the contract: its .graphql files in the order of their names. */
export function readContract(dir) {
  return readdirSync(dir).filter((f) => f.endsWith('.graphql')).sort().map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
}

/** The SDL with the AppSync scalars it uses declared. */
export function withScalars(sdl) {
  const declared = new Set([...sdl.matchAll(/^scalar\s+(\w+)/gm)].map((m) => m[1]));
  const scalars = AWS_SCALARS.filter((s) => !declared.has(s) && new RegExp(`\\b${s}\\b`).test(sdl)).map((s) => `scalar ${s}`);
  return `${scalars.join('\n')}\n${sdl}`;
}

/** The SDL in its compact form: { types: { Name: { k: 'o'|'i'|'e'|'u'|'s', f?: { field: [type, args?] }, v?: [values] } }, query, mutation, deprecated: ['Type.field'] }. */
export function parse(sdl) {
  const schema = buildSchema(withScalars(sdl));
  const fieldsOf = (type) => Object.fromEntries(Object.values(type.getFields()).map((f) => {
    const args = Object.fromEntries((f.args ?? []).map((a) => [a.name, String(a.type)]));
    return [f.name, Object.keys(args).length ? [String(f.type), args] : [String(f.type)]];
  }));
  // Type.field of the fields (and "Query.x", "Mutation.y" of the operations) marked @deprecated in the contract.
  const deprecated = [];
  const noteDeprecated = (typeName, type) => { for (const f of Object.values(type.getFields())) if (f.deprecationReason !== undefined && f.deprecationReason !== null) deprecated.push(`${typeName}.${f.name}`); };
  const builtIn = new Set(['String', 'Int', 'Float', 'Boolean', 'ID']);
  const types = {};
  for (const type of Object.values(schema.getTypeMap()).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (type.name.startsWith('__') || builtIn.has(type.name) || type === schema.getQueryType() || type === schema.getMutationType()) continue;
    if (isEnumType(type)) types[type.name] = { k: 'e', v: type.getValues().map((v) => v.name) };
    else if (isUnionType(type)) types[type.name] = { k: 'u', v: type.getTypes().map((t) => t.name) };
    else if (isScalarType(type)) types[type.name] = { k: 's' };
    else if (isInputObjectType(type)) types[type.name] = { k: 'i', f: fieldsOf(type) };
    else if (isObjectType(type) || isInterfaceType(type)) { types[type.name] = { k: 'o', f: fieldsOf(type) }; noteDeprecated(type.name, type); }
  }
  noteDeprecated(schema.getQueryType().name, schema.getQueryType());
  noteDeprecated(schema.getMutationType().name, schema.getMutationType());
  return { types, query: fieldsOf(schema.getQueryType()), mutation: fieldsOf(schema.getMutationType()), deprecated: deprecated.sort() };
}
