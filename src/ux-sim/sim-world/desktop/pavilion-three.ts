// The sandbox cannot reach npm. Prepare this pinned build dependency before entering it.
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const VERSION = '0.170.0';
const INTEGRITY = 'sha512-FQK+LEpYc0fBD+J8g6oSEyyNzjp+Q7Ks1C568WWaoMRLW+TkNNWmenWeGgJjV105Gd+p/2ql1ZcjYvNiPZBhuQ==';
const desktop = join(import.meta.dir, '../../../../apps/desktop');

export async function preparePavilionThree(parent: string): Promise<{ path: string; cleanup: () => Promise<void> }> {
  if (process.env.PAVILION_PREPARED_THREE) return { path: process.env.PAVILION_PREPARED_THREE, cleanup: async () => {} };
  const requireDesktop = createRequire(join(desktop, 'package.json'));
  let installed: string | undefined;
  try { installed = dirname(dirname(requireDesktop.resolve('three'))); } catch { /* dependency not installed */ }
  if (installed) {
    const pkg = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));
    if (pkg.version === VERSION) return { path: installed, cleanup: async () => {} };
  }
  return downloadPavilionThree(parent);
}

export type PavilionFetch = (input: string, init?: RequestInit) => Promise<Response>;

export async function downloadPavilionThree(parent: string, fetchPackage: PavilionFetch = fetch): Promise<{ path: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(parent, 'pavilion-three-'));
  try {
    const url = `https://registry.npmjs.org/three/-/three-${VERSION}.tgz`;
    const response = await fetchPackage(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
    const archive = Buffer.from(await response.arrayBuffer());
    if (`sha512-${createHash('sha512').update(archive).digest('base64')}` !== INTEGRITY) throw new Error('SHA-512 checksum mismatch');
    await new Bun.Archive(archive).extract(dir);
    const path = join(dir, 'package');
    const pkg = JSON.parse(await readFile(join(path, 'package.json'), 'utf8'));
    if (pkg.name !== 'three' || pkg.version !== VERSION) throw new Error('package name or version mismatch');
    return { path, cleanup: () => rm(dir, { recursive: true, force: true }) };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw new Error(`Could not prepare Three.js ${VERSION}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
