// REVIEW-INTER-ROUND-TRIAGE — the judge binds this file's PR to the cell.
// The scene is the landed proof: 18 round-cap PRs, the real reader and triage,
// one prescription row and card when the cap fires, split and brain-swap edges.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './review-inter-round-triage.js';

describe('REVIEW-INTER-ROUND-TRIAGE', () => {
  test('GOAL-REVIEW-INTER-ROUND-TRIAGE-PROOF is green', async () => {
    const scene = simWorldScenarios.find(s => s.id === 'GOAL-REVIEW-INTER-ROUND-TRIAGE-PROOF');
    expect(scene?.id).toBe('GOAL-REVIEW-INTER-ROUND-TRIAGE-PROOF');
    const universeRoot = mkdtempSync(join(tmpdir(), 'review-inter-round-triage-'));
    try {
      const run = { world: 'supervisors', engine: 'graph', seed: 1 } as const;
      const recorder = createSimWorldRecorder({ ...run, dir: universeRoot, scenario: scene!.id });
      expect(await scene!.run({
        ...run, scenarioId: scene!.id, universeRoot, recorder,
        random: () => 0.5,
        device(id) { throw new Error(`Unexpected device: ${id}`); },
        readProduct: () => { throw new Error('Unexpected product read'); },
      })).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  });
});
