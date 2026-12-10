import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-elan-gap-run-doctor-ae40073360cafc28-proof.js';

test('GOAL-ELAN-GAP-RUN-DOCTOR-AE40073360CAFC28-PROOF: run-doctor exposes retry-other-host for infra failures and stops naming rerun-infra-other-host', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = {
    seed: 1,
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
  } as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events.map(e => e.kind)).toEqual(['e1-empty-table-repro', 'c1-u1-rerun-infra-other-host-resolved']);
});
