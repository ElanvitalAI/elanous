import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

/** Local only: record a successful studio activation, never its inputs or output. */
export function recordStudioStartup(root: string, studio: string, elapsedMs: number): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(studio) || !Number.isFinite(elapsedMs) || elapsedMs < 0) throw new Error('Invalid studio startup measurement');
  const dir = join(root, 'studio-measures');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  appendFileSync(join(dir, 'startup.jsonl'), JSON.stringify({ studio, at: new Date().toISOString(), elapsedMs }) + '\n', { mode: 0o600 });
}
