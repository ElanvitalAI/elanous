import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './review-cap-claim-rollback.js';

test('REVIEW-CAP-CLAIM-ROLLBACK · seeds 1..5 green · claim rollback and retry · E1 baseline', async () => {
  const root = mkdtempSync(`${tmpdir()}/sim-rcap-rollback-`);
  try {
    const events: Array<{ kind: string; data: unknown }> = [];
    const ctx = {
      world: 'supervisors',
      scenarioId: 'REVIEW-CAP-CLAIM-ROLLBACK',
      seed: 1,
      engine: 'both',
      universeRoot: root,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['REVIEW-CAP-CLAIM-ROLLBACK']);
    const out = await simWorldScenarios[0]!.run(ctx);
    expect(out).toEqual({ ok: true });
    const rows = (events.find((e) => e.kind === 'review-cap-claim-rollback')?.data as {
      rows: Array<{ seed: number; rolledBack: boolean; retryReviewed: boolean; consumedEvents: number; e1WaiverRefusal: string; e1DupRefusal: string }>;
    }).rows;
    expect(rows.map((r) => [r.seed, r.rolledBack, r.retryReviewed, r.consumedEvents, r.e1WaiverRefusal, r.e1DupRefusal])).toEqual([
      [1, true, true, 2, 'waiver-needed', 'cap-refused'],
      [2, true, true, 2, 'waiver-needed', 'cap-refused'],
      [3, true, true, 2, 'waiver-needed', 'cap-refused'],
      [4, true, true, 2, 'waiver-needed', 'cap-refused'],
      [5, true, true, 2, 'waiver-needed', 'cap-refused'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
