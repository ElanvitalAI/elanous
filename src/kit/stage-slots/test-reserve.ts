import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { clampOpsNumber, withOpsValues } from '../ops-values/reader.js';

/** One policy for desk room and hand admission. Missing/invalid policy fails closed. */
export function testReserveShare(): number {
  const doc = withOpsValues('stage-slots.yaml', parse(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/stage-slots.yaml'), 'utf8'))) as { test_run: { reserved_share: number } };
  const value = doc.test_run.reserved_share;
  if (!Number.isFinite(value)) throw new Error('Invalid test_run.reserved_share');
  return clampOpsNumber('stage-slots.yaml#test_run.reserved_share', value);
}
export const handPurpose = (purpose: string): boolean => purpose === 'hand-placement' || purpose === 'ta-launch';
export function reservedTestSlots(roles: readonly string[], capacity: number, share: number): number {
  return roles.includes('test') ? Math.min(capacity, Math.ceil(capacity * share)) : 0;
}
