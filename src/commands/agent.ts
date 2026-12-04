// agent attest (D-870 lot 3): a delegated agent (signed in with agents login: src/sulfur/commands.ts) or an agent
// operator asks native-sulfur for an agent attestation (requestAgentAttestation).
import { domainToASCII, domainToUnicode } from 'node:url';
import { isIP } from 'node:net';
import { usageError } from '../errors.js';
import { uuidv7 } from '../ids.js';
import { api } from '../session.js';
import type { Command } from '../registry.js';
import { object, openObject, str } from '../schema.js';


/**
 * The domain of an external service as the platform defines it: exact, with at least one
 * dot, regardless of case and of a final dot, an international domain and its ASCII form the same;
 * IP addresses, "localhost", ports, schemes and paths refused (DOMAIN_INVALID).
 */
export function serviceDomain(input: string): { domain: string; ascii: string } {
  const value = input.trim();
  const refuse = () => usageError('DOMAIN_INVALID', `"${input}" is not the domain of an external service`, { domain: input });
  if (!value || /[/:@?#\s]/.test(value) || isIP(value) || isIP(value.replace(/^\[|\]$/g, ''))) throw refuse();
  const name = value.replace(/\.$/, '');
  const ascii = domainToASCII(name);
  if (!ascii || !ascii.includes('.') || ascii === 'localhost' || ascii.endsWith('.localhost') || ascii.split('.').some((l) => !l || l.length > 63) || /^[\d.]+$/.test(ascii)) throw refuse();
  return { domain: domainToUnicode(ascii), ascii };
}

type Attestation = { domain: string; ascii: string; token: string; jti: string; expiresAt: string };

export const agentAttest: Command<{ domain: string; requestId?: string }, Attestation> = {
  name: 'agent attest', summary: 'Obtain an agent attestation for an external service (a JWT for 10 minutes)',
  description: 'requestAgentAttestation (contracts/agent-attestations.md, D-870 lot 3): a delegated agent for its operator (its operator gave it the attestation permission, for this service or for every one), or an agent operator for itself; a human obtains none for themselves (ATTESTATION_AGENTS_ONLY). The domain is checked first as the platform defines it (DOMAIN_INVALID). The token is a JWT signed ES256 for 10 minutes, naming the service (aud): the service checks it with the platform\'s JWKS (https://<cell>.api.<site>/.well-known/jwks.json) and asks whether it is still valid (GET /v1/agent-attestations/<jti>?service=<domain>). --quiet prints the token alone.',
  examples: ['breakrocks agents attest tools.example.com', 'breakrocks agents attest tools.example.com --quiet', 'breakrocks agents attest bücher.example --json'],
  input: object({ domain: str('The exact domain of the external service (tools.example.com)'), requestId: str('A UUIDv7: a replay answers the same attestation (one is made when absent)') }, ['domain']),
  output: openObject({ domain: str('The domain'), ascii: str('Its ASCII form, the attestation\'s aud'), token: str('The agent attestation: a compact JWT (ES256)'), jti: str('Its identifier, asked about by the validity check'), expiresAt: str('Its end (10 minutes)') }), args: { positionals: ['domain'] },
  run: async (ctx, { domain, requestId }) => {
    const named = serviceDomain(domain);
    const data = await api<{ requestAgentAttestation: { token: string; jti: string; service: string; expiresAt: string } }>(ctx, 'mutation($s: String!, $r: ID!) { requestAgentAttestation(service: $s, requestId: $r) { token jti service expiresAt } }', { s: named.ascii, r: requestId ?? uuidv7(ctx.now()) });
    const a = data.requestAgentAttestation;
    return { domain: domainToUnicode(a.service), ascii: a.service, token: a.token, jti: a.jti, expiresAt: a.expiresAt };
  },
  text: (r) => [`Agent attestation for ${r.domain}${r.domain !== r.ascii ? ` (${r.ascii})` : ''}, valid until ${r.expiresAt}`, `  jti ${r.jti}`, r.token].join('\n'),
  quiet: (r) => r.token,
};
