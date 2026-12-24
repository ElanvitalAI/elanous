import { readFileSync } from 'node:fs';

export interface LockedPackage { name: string; version: string }
export interface Hole { id: string; package: string; version: string }

/** Extract resolved registry packages, never treating unsupported sources as clean. */
export function readLockedPackages(path: string): LockedPackage[] {
  const lock = Bun.JSON5.parse(readFileSync(path, 'utf8')) as { packages?: Record<string, unknown> };
  if (!lock || !lock.packages || typeof lock.packages !== 'object' || Array.isArray(lock.packages)) throw new Error('Invalid Bun lock file');
  const packages: LockedPackage[] = [];
  for (const value of Object.values(lock.packages)) {
    if (!Array.isArray(value) || typeof value[0] !== 'string') throw new Error('Unsupported lock entry');
    const match = /^((?:@[^/]+\/)?[^@/]+)@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/.exec(value[0]);
    if (!match) throw new Error(`Unsupported lock entry: ${value[0]}`);
    packages.push({ name: match[1]!, version: match[2]! });
  }
  return packages;
}

/** Query OSV's public batch API. A malformed or unavailable answer is never a clean result. */
export async function findKnownHoles(path: string, request: (input: string, init: RequestInit) => Promise<Response> = fetch): Promise<Hole[]> {
  const packages = readLockedPackages(path);
  if (!packages.length) throw new Error('Lock file contains no resolved packages');
  const response = await request('https://api.osv.dev/v1/querybatch', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ queries: packages.map(p => ({ package: { name: p.name, ecosystem: 'npm' }, version: p.version })) }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`OSV request failed: ${response.status}`);
  const data: unknown = await response.json();
  if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).some(key => key !== 'results') || !Array.isArray((data as any).results) || (data as any).results.length !== packages.length) throw new Error('Invalid OSV response');
  const holes = new Map<string, Hole>();
  for (const [i, result] of (data as any).results.entries()) {
    if (!result || typeof result !== 'object' || Array.isArray(result) || Object.keys(result).some(key => key !== 'vulns') || (result.vulns !== undefined && !Array.isArray(result.vulns))) throw new Error('Invalid or incomplete OSV result');
    for (const vuln of result.vulns ?? []) {
      if (!vuln || typeof vuln.id !== 'string' || !vuln.id.trim()) throw new Error('Invalid OSV vulnerability');
      const pkg = packages[i]!;
      holes.set(JSON.stringify([vuln.id, pkg.name, pkg.version]), { id: vuln.id, package: pkg.name, version: pkg.version });
    }
  }
  return [...holes.values()];
}

if (import.meta.main) {
  try {
    if (process.argv.length !== 2) throw new Error('Run from a directory containing bun.lock');
    console.log(JSON.stringify(await findKnownHoles('bun.lock'), null, 2));
  } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}
