import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './antibody-recurrence-cell.js';

for (const seed of [1, 2]) {
  test(`ANTIBODY-RECURRENCE-CELL seed ${seed}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'antibody-recurrence-'));
    const events: Array<{ name: string; data: Record<string, unknown> }> = [];
    try {
      const outcome = await simWorldScenarios[0]!.run({
        universeRoot,
        seed,
        scenarioId: 'ANTIBODY-RECURRENCE-CELL',
        recorder: {
          event(name: string, data: Record<string, unknown>) {
            events.push({ name, data });
          },
        },
      } as unknown as SimWorldScenarioContext);
      expect(outcome).toEqual({ ok: true });
      expect(events).toHaveLength(1);
      expect(events[0]?.data).toMatchObject({
        detectionCount: 3,
        memoryHits: 3,
        llmCalls: 0,
        treatmentAction: 'requeue',
        mttrMs: 500,
        repairCells: 1,
        liaisonMapOrgan: 'GUARDIAN',
        ownerUnset: true,
        tregStops: 1,
        escalatedTo: 'OP',
        demotedGrade: 'signal-only',
      });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  });
}
