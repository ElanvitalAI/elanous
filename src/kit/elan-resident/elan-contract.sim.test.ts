// ELAN-INTELLIGENCE-CONTRACT sims through the kernel (seeds 1-3 · both engines) — the scene list is literal (rule 11).
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';
import { elanContractScenarios } from '../../ux-sim/sim-world/supervisors/elan-contract.js';

const SCENES = ['EIC-GUARDIAN-REVIEW-SLOTS', 'EIC-SAME-PICK-NO-EFFECT', 'EIC-BRAIN-MISSING-ORGAN', 'EIC-PERIODIC-JUDGMENT', 'EIC-GUARDIAN-BLIND-KPIS', 'EIC-STALE-RECEIPTS',
  'EIC-REMOTE-APPROVAL-UNSEEN', 'EIC-STALE-SHA-REPAIR', 'EIC-DSP-DEMAND-KPI', 'EIC-DSP-LEASE-HOLDER', 'GOAL-ELAN-GAP-DSP-3824CD2B53862FFD-PROOF', 'EIC-JEV-TIMEOUT-FALLBACK', 'EIC-TRAIN-SAME-CELL', 'EIC-AUTOPILOT-AUTH-LOOP', 'EIC-GUARDIAN-CREDENTIAL-RENEW', 'EIC-DESTRUCTIVE-NEVER-AUTO'];

test('the scene list is literal', () => {
  expect(elanContractScenarios.map(s => s.id)).toEqual(SCENES);
});

for (const scene of SCENES) {
  test(`${scene === 'EIC-GUARDIAN-CREDENTIAL-RENEW' ? 'GOAL-ELAN-GAP-GUARDIAN-959CE6CD01EEE5C5-PROOF' : scene} passes for seeds 1-3 on both engines through the kernel`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'sim-world-eic-'));
    const phase = process.env.ELANOUS_PHASE_OFF; process.env.ELANOUS_PHASE_OFF = '1';
    try {
      for (const seed of [1, 2, 3]) {
        const result = await runSimWorlds({ worldId: 'supervisors', seed, engine: 'both', only: scene, stateRoot: root, runId: `eic-${scene}-${seed}`, expectBaseFile: null, isolate: 'inline' });
        expect(result.scenarios.map(row => `${row.scenario}@${row.engine}:${row.verdict}${row.verdict === 'pass' ? '' : ` ${JSON.stringify(row)}`}`).sort()).toEqual([`${scene}@graph:pass`, `${scene}@legacy:pass`]);
        expect(result.ok).toBe(true);
      }
    } finally {
      if (phase === undefined) delete process.env.ELANOUS_PHASE_OFF; else process.env.ELANOUS_PHASE_OFF = phase;
      rmSync(root, { recursive: true, force: true });
    }
  }, 180_000);
}
