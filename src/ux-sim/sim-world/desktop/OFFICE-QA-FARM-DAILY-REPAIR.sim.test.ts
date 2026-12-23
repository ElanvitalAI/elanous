import { test } from 'bun:test';
import { proveOrdinaryRuns, provePortFailure } from './OFFICE-QA-FARM-DAILY-REPAIR.js';

for (const event of [
  { kind: 'daily', day: '2026-12-22' } as const,
  { kind: 'landed', pr: 1, head: 'a'.repeat(40), paths: ['apps/desktop/src/main.ts'] } as const,
]) {
  for (const failure of ['build', 'clones'] as const) {
    test(`${event.kind}: ${failure} rejection commits sanitized failure`, () => provePortFailure(failure, event));
  }
}
test('ordinary farm and one boot loss still work', proveOrdinaryRuns);
