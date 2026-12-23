import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FU-RECOVERY-E88BB9B37048626021D8-875-PROOF.js';

test('supervisors/GOAL-FU-RECOVERY-E88BB9B37048626021D8-875-PROOF: a lost body capsule routes to RUN-DOCTOR, opens no repair cell, and stays closed after re-observation', async () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-FU-RECOVERY-E88BB9B37048626021D8-875-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-fu-recovery-e88b-875-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = {
      world: 'supervisors',
      scenarioId: 'GOAL-FU-RECOVERY-E88BB9B37048626021D8-875-PROOF',
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
    expect(events.some((e) => e.kind === 'body-capsule-lost-routed'), JSON.stringify(events)).toBe(true);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
