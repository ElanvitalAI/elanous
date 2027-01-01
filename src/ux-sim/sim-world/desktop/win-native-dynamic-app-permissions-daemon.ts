import { mock } from 'bun:test';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { codeRevision } from '../../../version/code-revision.js';

const sourceRevision = codeRevision();
if (!sourceRevision) throw new Error('native daemon scene requires a source revision');
Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });

const profileSecret = createHash('sha256').update(process.argv[2]!).digest();
const transform = (bytes: Uint8Array) => Uint8Array.from(bytes, (value, index) => value ^ profileSecret[index % profileSecret.length]!);
const currentUserDpapi = {
  available: () => true,
  // This is the child-process model of one CurrentUser DPAPI profile: its
  // opaque envelope is portable across daemon restarts, but not to another
  // fixture root. No plaintext or profile secret is written to disk.
  protect(bytes: Uint8Array) { return transform(bytes); },
  unprotect(bytes: Uint8Array) { return transform(bytes); },
};
const dpapiPath = fileURLToPath(new URL('../../../platform/dpapi.js', import.meta.url));
mock.module(dpapiPath, () => ({ createDpapi: () => currentUserDpapi, available: currentUserDpapi.available,
  protect: currentUserDpapi.protect, unprotect: currentUserDpapi.unprotect }));

const fixtureRoot = process.argv[2]!;
const nexusRoot = join(fixtureRoot, 'nexus');
mkdirSync(nexusRoot, { recursive: true });
const canonicalNexusRoot = (await import('node:fs')).realpathSync(nexusRoot);
const { loadAppBuildRunAuthorityKey } = await import('../../../nexus/apps/app-build-run-authority.js');
const authorityPath = join(canonicalNexusRoot, 'app-build-authority.key');
const first = loadAppBuildRunAuthorityKey(authorityPath, { root: canonicalNexusRoot, platform: 'win32', dpapi: currentUserDpapi });
if (!first) throw new Error(`native daemon could not load its CurrentUser authority key: ${authorityPath}`);
process.stdout.write(JSON.stringify({ ready: true }) + '\n');
await new Promise<void>(resolve => process.stdin.once('data', () => resolve()));
const restarted = loadAppBuildRunAuthorityKey(authorityPath, { root: canonicalNexusRoot, platform: 'win32', dpapi: currentUserDpapi });
if (restarted !== first) throw new Error('native daemon restart did not reload its CurrentUser authority key');
const foreignProfile = { ...currentUserDpapi, unprotect: (bytes: Uint8Array) => Uint8Array.from(bytes, value => value ^ 0xff) };
if (loadAppBuildRunAuthorityKey(authorityPath, { root: canonicalNexusRoot, platform: 'win32', dpapi: foreignProfile })) throw new Error('foreign CurrentUser profile unexpectedly loaded authority');
