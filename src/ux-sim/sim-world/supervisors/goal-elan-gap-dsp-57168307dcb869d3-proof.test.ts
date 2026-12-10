import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-elan-gap-dsp-57168307dcb869d3-proof.js';

test('GOAL-ELAN-GAP-DSP-57168307DCB869D3-PROOF: dsp closed table offers spawn-hand on 0-idle backlog and brain stops naming missing organ', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = {
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
  } as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events.map(e => e.kind)).toEqual(['e1-empty-table-repro', 'c1-u1-spawn-hand-resolved']);
});
