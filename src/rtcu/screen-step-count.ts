import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ScreenLayer } from '../graph-runner/capability-providers/computer-use-recipe';

const countPath = (dir: string, key: string) =>
  join(dir, `${createHash('sha256').update(key).digest('hex')}.screen-count.json`);
const validCount = (count: unknown): count is number =>
  typeof count === 'number' && Number.isSafeInteger(count) && count >= 0;

export function screenStepsOf(decisions: readonly { layer: ScreenLayer }[]): number {
  return decisions.filter(({ layer }) => layer === 'ax' || layer === 'pixel').length;
}

export function compareScreenSteps(last: number | null, now: number): { more: number; line: string | null } {
  const more = last === null ? 0 : Math.max(0, now - last);
  return { more, line: more > 0 ? `This run used the screen ${now} times, ${more} more than last time` : null };
}

export function readLastCount(dir: string, key: string): number | null {
  try {
    const value: unknown = JSON.parse(readFileSync(countPath(dir, key), 'utf8'));
    return validCount(value) ? value : null;
  } catch {
    return null;
  }
}

// Call only after a finished run. A rename prevents readers seeing a partial count.
export function keepCount(dir: string, key: string, count: number): void {
  if (!validCount(count)) throw new RangeError('Invalid screen step count');
  mkdirSync(dir, { recursive: true });
  const path = countPath(dir, key);
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(count), { flag: 'wx' });
    renameSync(temp, path);
  } finally {
    try { unlinkSync(temp); } catch { /* renamed or never created */ }
  }
}
