// Child process: exercise the production default logger, with only the OS profile simulated off Windows.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadAppBuildRunAuthorityKey } from '../../../nexus/apps/app-build-run-authority.js';
import { createDpapi, type Dpapi } from '../../../platform/dpapi.js';

const base = process.argv[2];
const root = join(base, 'output-issuer');
const outside = join(base, 'output-outside');
mkdirSync(root);
mkdirSync(outside);
const path = join(root, 'app-build-authority.key');
const key = randomBytes(32);
const handles = new Map<string, Uint8Array>();
const simulated: Dpapi = {
  available: () => true,
  protect(bytes) { const handle = randomBytes(32); handles.set(handle.toString('hex'), bytes.slice()); return handle; },
  unprotect(bytes) { const value = handles.get(Buffer.from(bytes).toString('hex')); if (!value) throw new Error('foreign profile'); return value; },
};
const user = process.platform === 'win32' ? createDpapi() : simulated;
const foreign: Dpapi = { available: () => true, protect: () => { throw new Error('foreign profile'); }, unprotect: () => { throw new Error('foreign profile'); } };
const boot = (file = path, directory = root, dpapi = user) =>
  loadAppBuildRunAuthorityKey(file, { root: directory, platform: 'win32', dpapi });
writeFileSync(path, key);
writeFileSync(join(base, 'output-key'), key);
if (boot() !== key.toString('hex')) throw new Error('expected migrated key; observed migration failure');
writeFileSync(join(base, 'output-envelope'), readFileSync(path));
if (boot(path, root, foreign) !== undefined) throw new Error('expected foreign profile refused; observed key');
if (boot(join(outside, 'app-build-authority.key')) !== undefined) throw new Error('expected outside path refused; observed key');
const alias = join(root, 'alias');
symlinkSync(outside, alias, 'junction');
if (boot(join(alias, 'app-build-authority.key'), alias) !== undefined) throw new Error('expected junction refused; observed key');
