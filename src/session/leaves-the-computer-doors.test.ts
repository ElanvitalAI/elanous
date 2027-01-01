import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

// Each outbound boundary must use the shared projection, directly or as a transcript.
const doors = [
  ['src/nexus/api/sessions-store.ts', 'handleSessionsStoreList', 'deviceText'],
  ['src/nexus/api/sessions-store.ts', 'handleSessionsStoreGet', 'transcriptForAnotherDevice'],
  ['src/nexus/api/sessions-store.ts', 'handleSessionsStoreFork', 'deviceText'],
  ['src/nexus/api/sessions-store.ts', 'handleSessionsStoreContinuity', 'deviceText'],
  ['src/session/locked-copy-switch.ts', 'wordsThatMayLeave', 'transcriptForAnotherDevice'],
] as const;
for (const [path, name, guard] of doors) test(`${path}: ${name} uses ${guard}`, () => {
  const source = readFileSync(path, 'utf8');
  const start = source.indexOf(`function ${name}(`);
  expect(start).toBeGreaterThanOrEqual(0);
  const end = source.indexOf('\nexport ', start + 1);
  expect(source.slice(start, end < 0 ? undefined : end)).toContain(guard);
});
