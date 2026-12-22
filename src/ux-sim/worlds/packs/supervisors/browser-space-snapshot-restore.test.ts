// BROWSER-SPACE-SNAPSHOT-RESTORE — the gate covers this pack only when a changed test imports it.
import { expect, test } from 'bun:test';
import pack from './browser-space-snapshot-restore.yaml';

const IDS = [
  'BROWSER-SPACE-SNAPSHOT-RESTORE',
  'BROWSER-SPACE-SNAPSHOT-RESTORE-EMPTY',
  'BROWSER-SPACE-SNAPSHOT-RESTORE-CORRUPT',
] as const;

test('the snapshot-restore pack registers the happy path and both edges', () => {
  const doc = pack as { world?: string; scenarios?: Array<{ id?: string }> };
  expect(doc.world).toBe('supervisors');
  expect(doc.scenarios?.map((scene) => scene.id)).toEqual([...IDS]);
});
