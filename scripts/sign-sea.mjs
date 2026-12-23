#!/usr/bin/env node
// Signs the standalone executable of a release (README § Binaries), on the system it was built for:
// - macOS: Developer ID (hardened runtime, timestamp), then the notarisation of Apple, awaited and checked;
// - Windows: Authenticode with a timestamp, then checked;
// - Linux has no signature of its own: refused here, its SHA-256 is what a release gives.
// A secret missing: it says which, writes nothing and exits 1. There is no "unsigned, but fine".
// The SHA-256 beside the executable is written again after the signature. Usage: node scripts/sign-sea.mjs <executable>
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** What each system needs, as environment variables (secrets of the repository; the certificates and the key in base64). */
export const SECRETS = {
  darwin: ['MACOS_CERTIFICATE_P12', 'MACOS_CERTIFICATE_PASSWORD', 'MACOS_SIGNING_IDENTITY', 'APPLE_NOTARY_KEY_P8', 'APPLE_NOTARY_KEY_ID', 'APPLE_NOTARY_ISSUER_ID'],
  win32: ['WINDOWS_CERTIFICATE_PFX', 'WINDOWS_CERTIFICATE_PASSWORD'],
};
/** Signed by a Developer ID of Apple, not ad hoc nor with a development certificate. */
export const DEVELOPER_ID = '=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13]';
const TIMESTAMP = 'http://timestamp.digicert.com';
// V8 compiles code at run time: the hardened runtime refuses it without these.
const ENTITLEMENTS = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>com.apple.security.cs.allow-jit</key><true/>
<key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>
</dict></plist>
`;

/** Runs a program and gives its output; a failure names the program and its first argument only (a password may follow). */
export function runProgram(program, args) {
  try {
    return execFileSync(program, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  } catch (error) {
    throw new Error(`${program} ${args[0]} failed (${error.status ?? error.code})`);
  }
}

function signMac(binary, env, run, dir) {
  const [p12, key, entitlements, zip, keychain] = ['certificate.p12', 'notary.p8', 'entitlements.plist', 'breakrocks.zip', 'signing.keychain-db'].map((f) => join(dir, f));
  writeFileSync(p12, Buffer.from(env.MACOS_CERTIFICATE_P12, 'base64'), { mode: 0o600 });
  writeFileSync(key, Buffer.from(env.APPLE_NOTARY_KEY_P8, 'base64'), { mode: 0o600 });
  writeFileSync(entitlements, ENTITLEMENTS);
  const password = randomBytes(24).toString('hex');
  const before = [...run('security', ['list-keychains', '-d', 'user']).matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  run('security', ['create-keychain', '-p', password, keychain]);
  try {
    run('security', ['set-keychain-settings', '-lut', '3600', keychain]);
    run('security', ['unlock-keychain', '-p', password, keychain]);
    run('security', ['import', p12, '-k', keychain, '-P', env.MACOS_CERTIFICATE_PASSWORD, '-T', '/usr/bin/codesign']);
    run('security', ['set-key-partition-list', '-S', 'apple-tool:,apple:', '-s', '-k', password, keychain]);
    run('security', ['list-keychains', '-d', 'user', '-s', keychain, ...before]);
    run('codesign', ['--force', '--options', 'runtime', '--timestamp', '--entitlements', entitlements, '--keychain', keychain, '--sign', env.MACOS_SIGNING_IDENTITY, binary]);
  } finally {
    run('security', ['list-keychains', '-d', 'user', '-s', ...before]);
    run('security', ['delete-keychain', keychain]);
  }
  run('codesign', ['--verify', '--strict', `-R${DEVELOPER_ID}`, binary]);
  // An executable alone takes no stapled ticket: Gatekeeper asks Apple for it.
  run('ditto', ['-c', '-k', binary, zip]);
  const answer = JSON.parse(run('xcrun', ['notarytool', 'submit', zip, '--key', key, '--key-id', env.APPLE_NOTARY_KEY_ID, '--issuer', env.APPLE_NOTARY_ISSUER_ID, '--wait', '--output-format', 'json']));
  // notarytool exits 0 when Apple refuses.
  if (answer.status !== 'Accepted') throw new Error(`Apple did not notarise it: ${answer.status} (xcrun notarytool log ${answer.id})`);
}

/** signtool of the latest Windows SDK: it is not in the PATH of the runners. */
function signtool(env) {
  const kits = join(env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Windows Kits', '10', 'bin');
  const found = (existsSync(kits) ? readdirSync(kits) : []).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .map((v) => join(kits, v, 'x64', 'signtool.exe')).find((f) => existsSync(f));
  if (!found) throw new Error(`signtool.exe not found under ${kits} (Windows SDK)`);
  return found;
}

function signWindows(binary, env, run, dir) {
  const tool = env.SIGNTOOL ?? signtool(env);
  const pfx = join(dir, 'certificate.pfx');
  writeFileSync(pfx, Buffer.from(env.WINDOWS_CERTIFICATE_PFX, 'base64'), { mode: 0o600 });
  run(tool, ['sign', '/f', pfx, '/p', env.WINDOWS_CERTIFICATE_PASSWORD, '/fd', 'SHA256', '/tr', TIMESTAMP, '/td', 'SHA256', binary]);
  run(tool, ['verify', '/pa', '/all', binary]);
}

/** Writes the SHA-256 of [binary] beside it, as the installers and `breakrocks update` read it. */
function writeDigest(binary) {
  const sha = createHash('sha256').update(readFileSync(binary)).digest('hex');
  writeFileSync(`${binary}.sha256`, `${sha}  ${basename(binary)}\n`);
  return sha;
}

/** Signs and checks [binary], then writes its SHA-256 again; throws, saying why, when it is not signed. */
export function signBinary(binary, { platform = process.platform, env = process.env, run = runProgram } = {}) {
  const secrets = SECRETS[platform];
  if (!secrets) throw new Error(`no signature exists for ${platform}: its SHA-256 only`);
  if (!existsSync(binary)) throw new Error(`${binary} does not exist (npm run build:sea)`);
  const missing = secrets.filter((name) => !env[name]);
  if (missing.length) throw new Error(`secrets missing: ${missing.join(', ')}`);
  const dir = mkdtempSync(join(tmpdir(), 'breakrocks-sign-'));
  try {
    (platform === 'darwin' ? signMac : signWindows)(binary, env, run, dir);
    run(binary, ['--version']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return writeDigest(binary);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (!process.argv[2]) throw new Error('which executable? node scripts/sign-sea.mjs <executable>');
    console.log(`SIGNED ${process.argv[2]}\nsha256 ${signBinary(process.argv[2])}`);
  } catch (error) {
    console.error(`NOT SIGNED: ${error.message}`);
    process.exitCode = 1;
  }
}
