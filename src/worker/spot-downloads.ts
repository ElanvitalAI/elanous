import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';

/** Git performs the same root-relative match in the capsule and the retirement guest. Throws when the list is missing: the caller decides what that means. */
export function downloadPaths(dir = policiesDir()): string[] {
  const patterns: unknown = parse(readFileSync(join(dir, 'guardian-spot-workers.yaml'), 'utf8'))?.retire_check?.downloads;
  if (!Array.isArray(patterns) || !patterns.length || !patterns.every(p => typeof p === 'string' && /^\.[\w.*\/-]+$/.test(p)))
    throw new Error('Invalid retire_check.downloads');
  return patterns.map(p => ':(top,glob)' + p);
}
