import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-FU-MAIN-CB5EB782D39A5AEC246F-PROOF.js';

const root = join(import.meta.dir, '../../../..');

test('the recovery scene runs the named test and rejects the obsolete recipient', async () => {
  const id = 'GOAL-FU-MAIN-CB5EB782D39A5AEC246F-PROOF';
  const pack = readFileSync(join(root, `src/ux-sim/worlds/packs/supervisors/${id}.yaml`), 'utf8');
  const row = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/supervisors/${id}.json`), 'utf8'));
  expect(pack).toContain(`id: ${id}`);
  expect(row.entries[`supervisors/${id}`].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'fu-cb5-proof-'));
  try {
    const events: unknown[] = [];
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (_kind: string, data: unknown) => events.push(data) } } as never);
    expect(outcome).toEqual({ ok: true });
    expect(events).toEqual([{ test: 'seed 1126: every edge case matches · no invariant violation', actual: 'ladder branch-seat,TC,RUN-DOCTOR · after 0 · state escalated', staleRejected: true }]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
