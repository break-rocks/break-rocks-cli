// What a command does otherwise than the sweep expects (test/command-sweep.test.ts), each with the reason: the command,
// then why. docs/coverage.md shows them; the dedicated tests that cover the case are listed there beside them.

/** The commands no sweep runs: the MCP server (it serves stdio until it is closed) and the update (it replaces the CLI). */
export const NOT_SWEPT: Readonly<Record<string, string>> = {
  mcp: 'serves MCP on stdio until closed (test/mcp.test.ts, the stdio smoke test of CI)',
  update: 'replaces the installed CLI (test/update.test.ts)',
};

/** Commands that do not exit 0 on their sample command line against an answer of the served schema's shape. */
export const SUCCESS_EXCEPTIONS: Readonly<Record<string, string>> = {
  'login': 'signs in on the routes /auth and /oauth, not GraphQL (the unit tests fake them)',
  'operator register': 'needs the keys of an agent operator on disk (the fake platform of the unit tests verifies them) and pays with x402',
  'operator login': 'needs the keys of an agent operator on disk (the fake platform of the unit tests verifies them)',
  'operator renew': 'needs the keys of an agent operator on disk (the fake platform of the unit tests verifies them)',
  'operator recover': 'needs the keys of an agent operator on disk (the fake platform of the unit tests verifies them)',
  'operator recovery-key set': 'needs the keys of an agent operator on disk (the fake platform of the unit tests verifies them)',
  'operator delete': 'needs the keys of an agent operator on disk (the fake platform of the unit tests verifies them)',
  'agents tier': 'not available yet: the CLI answers NOT_AVAILABLE, sending nothing (the server does not serve it)',
  'agents import': 'needs the key file of a delegated agent',
  'agents forget': 'needs a local agent on this device',
  'agents login': 'needs the key of a delegated agent',
  'wallet set': 'needs a wallet key file',
  'wallet show': 'needs a wallet set for the profile',
  'wallet balance': 'needs a wallet set for the profile',
  'me email change': 'starts on the route /auth/email, not GraphQL (the unit tests fake it)',
  'me email confirm': 'needs an e-mail change started from this profile',
  'playlists add-doc': 'reads a local file first, which the sample does not hold (a PDF to upload)',
  'memes create': 'reads a local file first, which the sample does not hold (an image to upload)',
  'universes private reputation': 'not available yet: the CLI answers NOT_AVAILABLE, sending nothing (the server does not serve it)',
  'universes private reputation set': 'not available yet: the CLI answers NOT_AVAILABLE, sending nothing (the server does not serve it)',
  'universes pages publish': 'reads a local file first, which the sample does not hold (a page)',
  'universes pages check': 'reads a local file first, which the sample does not hold (a page)',
  'universes pages import': 'reads a local file first, which the sample does not hold (a page)',
  'map boundary': 'reads the public boundary catalog first, not the API',
  'experiences check': 'reads a local file first, which the sample does not hold (an experience)',
  'experiences import': 'reads a local file first, which the sample does not hold (an experience)',
  'experiences visit build': 'reads a local file first, which the sample does not hold (a visit draft)',
  'look themes check': 'reads a local file first, which the sample does not hold (a theme)',
  'look themes pack': 'reads a local file first, which the sample does not hold (a theme)',
  'look themes unpack': 'reads a local file first, which the sample does not hold (a theme archive)',
  'look themes publish': 'reads a local file first, which the sample does not hold (a theme)',
  'look themes apply': 'not available yet: the CLI answers NOT_AVAILABLE, sending nothing (the server does not serve it)',
  'look personal saved': 'not available yet: the CLI answers NOT_AVAILABLE, sending nothing (the server does not serve it)',
  'look layouts check': 'a report of problems for the sample document (exit 1), as designed',
};

/** Commands that do not pass a refusal of the server on as exit 1 with its code (or send nothing while not offline). */
export const REFUSAL_EXCEPTIONS: Readonly<Record<string, string>> = {
  'logout': 'signs out on this device whatever the server answers to the revocation (exit 0), as designed',
  'operator register': 'needs the keys of an agent operator on disk (the fake platform of the unit tests verifies them) and pays with x402',
  'operator login': 'needs the keys of an agent operator on disk (the fake platform of the unit tests verifies them)',
  'operator renew': 'needs the keys of an agent operator on disk (the fake platform of the unit tests verifies them)',
  'operator recover': 'needs the keys of an agent operator on disk (the fake platform of the unit tests verifies them)',
  'operator recovery-key set': 'needs the keys of an agent operator on disk (the fake platform of the unit tests verifies them)',
  'operator delete': 'needs the keys of an agent operator on disk (the fake platform of the unit tests verifies them)',
  'agents tier': 'not available yet: the CLI answers NOT_AVAILABLE, sending nothing (the server does not serve it)',
  'agents login': 'needs the key of a delegated agent',
  'wallet balance': 'needs a wallet set for the profile',
  'me session': 'reads the local session only, sending nothing',
  'doctor': 'tells the refusal in its report (the check api fails: ok false, exit 1)',
  'me email confirm': 'needs an e-mail change started from this profile',
  'playlists add-doc': 'reads a local file first, which the sample does not hold (a PDF to upload)',
  'memes create': 'reads a local file first, which the sample does not hold (an image to upload)',
  'share': 'builds the link here, sending nothing',
  'universes private reputation': 'not available yet: the CLI answers NOT_AVAILABLE, sending nothing (the server does not serve it)',
  'universes private reputation set': 'not available yet: the CLI answers NOT_AVAILABLE, sending nothing (the server does not serve it)',
  'universes pages publish': 'reads a local file first, which the sample does not hold (a page)',
  'universes pages check': 'reads a local file first, which the sample does not hold (a page)',
  'universes pages import': 'reads a local file first, which the sample does not hold (a page)',
  'map boundary': 'reads the public boundary catalog first, not the API: its refusal is MAP_CATALOG_UNAVAILABLE (exit 3)',
  'experiences check': 'reads a local file first, which the sample does not hold (an experience)',
  'experiences import': 'reads a local file first, which the sample does not hold (an experience)',
  'experiences visit build': 'reads a local file first, which the sample does not hold (a visit draft)',
  'experiences prefill build': 'builds the link here, sending nothing',
  'experiences prefill open': 'reads the link here, sending nothing',
  'look themes typefaces': 'reads the shipped list (--online reads the server)',
  'look themes publish': 'reads a local file first, which the sample does not hold (a theme)',
  'look themes apply': 'not available yet: the CLI answers NOT_AVAILABLE, sending nothing (the server does not serve it)',
  'look personal saved': 'not available yet: the CLI answers NOT_AVAILABLE, sending nothing (the server does not serve it)',
  'batch': "tells each line's refusal in its results (exit 1)",
};

/** Commands that do not refuse an unknown option with exit 2 (UNKNOWN_OPTION). */
export const USAGE_EXCEPTIONS: Readonly<Record<string, string>> = {
};
