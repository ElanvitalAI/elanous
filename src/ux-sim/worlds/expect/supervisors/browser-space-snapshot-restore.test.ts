// BROWSER-SPACE-SNAPSHOT-RESTORE — the gate covers this expect shard only when a changed test imports it.
import { expect, test } from 'bun:test';
import expectShard from './browser-space-snapshot-restore.json';

const IDS = [
  'BROWSER-SPACE-SNAPSHOT-RESTORE',
  'BROWSER-SPACE-SNAPSHOT-RESTORE-EMPTY',
  'BROWSER-SPACE-SNAPSHOT-RESTORE-CORRUPT',
] as const;

test('every snapshot-restore scene has a green expect row', () => {
  const entries = (expectShard as { entries: Record<string, { expect: string }> }).entries;
  for (const id of IDS) expect(entries[`supervisors/${id}`]?.expect).toBe('green');
});
