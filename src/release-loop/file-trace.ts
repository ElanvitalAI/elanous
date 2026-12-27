import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export interface FileTrace {
  sourceCommit: string;
  server: string;
  checks: { checksums: 'passed'; e2e: unknown };
  files: Array<{ name: string; sha256: string }>;
}

export function fileDigest(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/** Search published records only. Unreadable or malformed records are errors, not absence. */
export function lookupFileTrace(root: string, file: string): FileTrace[] {
  const digest = fileDigest(file);
  const dir = join(root, 'release');
  let versions: string[];
  try { versions = readdirSync(dir); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
  const found: FileTrace[] = [];
  for (const version of versions) {
    let text: string;
    try { text = readFileSync(join(dir, version, 'release.json'), 'utf8'); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT' || (e as NodeJS.ErrnoException).code === 'ENOTDIR') continue; throw e; }
    const record = JSON.parse(text) as { fileTrace?: FileTrace };
    if (!record.fileTrace) continue;
    const trace = record.fileTrace;
    if (!Array.isArray(trace.files) || typeof trace.sourceCommit !== 'string' || typeof trace.server !== 'string' || !trace.checks) throw new Error(`Invalid file trace in ${version}`);
    if (trace.files.some(entry => entry.sha256 === digest)) found.push(trace);
  }
  return found;
}
