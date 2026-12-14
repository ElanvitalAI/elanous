import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { casePath } from '../../../kit/case-ledger/index.js';
import { appendRow, cosTick, liveActive, readRows, verdictPath, type CosTickDeps } from '../../../kit/op-phase/live.js';
import type { DesiredRow } from '../../../kit/op-phase/index.js';
import type { SimWorldScenario } from '../types.js';

function writeReceipt(path: string, row: object): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(row) + '\n');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-45621-PROOF',
  title: 'COS checks pre-adoption evidence in the KPI lookback',
  async run({ universeRoot, recorder }) {
    const adoptedAt = new Date('2026-12-02T06:20:00.000Z');
    const deps: CosTickDeps = { spawnJob: () => {}, mail: () => null, escalate: () => 'synthetic receipt' };

    for (const scene of [
      { id: 'contaminated', incidentAt: '2026-12-02T06:19:00.000Z', expected: 'deferred' },
      { id: 'clean', incidentAt: '2026-12-02T05:34:59.999Z', expected: 'reverted' },
    ]) {
      const root = join(universeRoot, scene.id);
      const { active, policy } = liveActive(root, adoptedAt.getTime(), { write: false });
      const verifyAt = '2026-12-02T06:50:00.000Z';
      const adoption: DesiredRow = {
        v: 1, id: 'synthetic-adoption', type: 'desired', at: adoptedAt.toISOString(),
        by: policy.calibrator, why: 'synthetic delegated adoption', decision: 'approved', delegated: true,
        phase: active.phase, targets: active.targets, budgets: active.budgets, until: null, expiresAt: null,
        of: 'synthetic-calibration',
        predict: { baseline: { lands: 10, greens: 6 }, floor: { lands: 9, greens: 5 }, verifyAt, bestLands: 10, bestGreens: 6 },
      };
      appendRow(root, adoption);
      writeReceipt(casePath(root, 'incident'), {
        at: scene.incidentAt, domain: 'incident', id: 'synthetic-outage',
      });
      writeReceipt(verdictPath(root), {
        at: '2026-12-02T06:35:00.000Z', verdict: 'land-slots', lands: 5, greens: 2,
      });
      cosTick(root, new Date(verifyAt), deps);
      const rows = readRows(root);
      const verify = rows.find(row => row.type === 'verify' && row.of === adoption.id);
      const reverted = rows.some(row => row.type === 'desired' && row.revertOf === adoption.id);
      recorder.event('op-phase.rollback-lookback', { scene: scene.id, verdict: verify?.type === 'verify' ? verify.verdict : null, reverted });
      if (verify?.type !== 'verify' || verify.verdict !== scene.expected || reverted !== (scene.expected === 'reverted')) {
        return { ok: false, diff: `${scene.id}: expected ${scene.expected}, observed ${verify?.type === 'verify' ? verify.verdict : 'missing'} (rollback=${reverted})` };
      }
    }
    return { ok: true };
  },
}];
