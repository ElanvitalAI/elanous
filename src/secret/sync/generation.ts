import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// A receiver writes this requirement before committing the store. If a crash
// interrupts that commit, startup and promotion both require recovery.
export const SECRET_SYNC_GENERATION_FILE = 'secret-sync.generation';

export function readRequiredSecretGeneration(root: string): number | undefined {
  let raw: string;
  try {
    raw = readFileSync(join(root, SECRET_SYNC_GENERATION_FILE), 'utf8').trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  const generation = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(generation) || generation < 1) {
    throw new Error('Invalid recorded secret sync generation');
  }
  return generation;
}
