import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { refusedAtHandOver } from '../../../kit/fleet-conductor/graph-nodes.js';
import { snapshotFs } from '../../../worker/capsule-snapshot-posix.js';
import { runRefusedRepair, runShippedRepair } from './SHIPPED-REPAIR-KEEPS-MAIN.js';

for (const takes of [true, false]) test(`a repair of a merged pull request ${takes ? 'that took in a newer main' : 'that left main alone'} hands over its own file`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'shipped-repair-'));
  try { expect(await runShippedRepair(root, 7, takes)).toEqual([]); } finally { snapshotFs.remove(root); }
}, 60000);

test('a repair that the push check refuses is kept, and the next body goes on from it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'refused-repair-'));
  try { expect(await runRefusedRepair(root, 7)).toEqual([]); } finally { snapshotFs.remove(root); }
}, 60000);

test('only a refusal of the push check counts as one', () => {
  const said = (kind: string, why: string) => `incomplete blocked · ${kind} — push refused.\n${why}\nRepair budget spent. Hand off the diagnostics. · turns 5 · session x · last reply: done`;
  expect(refusedAtHandOver(said('repair-diff-refused', 'Repair diff refused: files 9/60, outside target 6/3: a.ts'))).toBe('Repair diff refused: files 9/60, outside target 6/3: a.ts');
  expect(refusedAtHandOver(said('repair-test-lost', 'The repair took a test'))).toBe('The repair took a test');
  expect(refusedAtHandOver(said('private-identifier', 'a name'))).toBeNull();
  expect(refusedAtHandOver('incomplete blocked · nothing to ship · turns 5')).toBeNull();
});
