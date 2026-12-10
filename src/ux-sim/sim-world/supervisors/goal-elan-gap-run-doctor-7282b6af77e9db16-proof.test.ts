import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-elan-gap-run-doctor-7282b6af77e9db16-proof.js';

test('GOAL-ELAN-GAP-RUN-DOCTOR-7282B6AF77E9DB16-PROOF: run-doctor offers card-loop-owner for SLA-exceeded loop cases and stops naming missing organ', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = {
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
  } as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events.map(e => e.kind)).toEqual(['e1-empty-table-repro', 'c1-u1-card-loop-owner-resolved']);
});
