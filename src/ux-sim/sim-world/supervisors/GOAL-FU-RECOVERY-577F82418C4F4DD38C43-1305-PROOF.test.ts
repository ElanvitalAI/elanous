import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-FU-RECOVERY-577F82418C4F4DD38C43-1305-PROOF.js';

test('supervisors/GOAL-FU-RECOVERY-577F82418C4F4DD38C43-1305-PROOF: a first capsule that dies before any commit is replaced — the same goal is placed again and the retry keeps its file pin through PR harvest', async () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['GOAL-FU-RECOVERY-577F82418C4F4DD38C43-1305-PROOF']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-fu-recovery-577f-1305-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = {
      world: 'supervisors',
      scenarioId: 'GOAL-FU-RECOVERY-577F82418C4F4DD38C43-1305-PROOF',
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
    expect(events.some((e) => e.kind === 'recovery-replacement-1305'), JSON.stringify(events)).toBe(true);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
