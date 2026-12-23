// FAIL-STRUCT-566FF15F62E7C63E0AF5-1807 — an unmeasured main gate is not a host failure.
// Three refreshes with no measured result file one unmeasured row and never «Main verification gate host unavailable».
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { refreshMain } from '../../../land-graph/train/main-refresh.js';
import { mainRatchetGate } from '../../../land-graph/train/live.js';
import type { MainVerifier } from '../../../land-graph/train/main-red-kpi.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOST = 'Main verification gate host unavailable';
const UNMEASURED = 'Main verification gate result unmeasured';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-566FF15F62E7C63E0AF5-1807-PROOF',
  title: 'An unmeasured main gate is recorded once and is not a host failure',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'main-unmeasured-'));
    try {
      const head = '47b0b250d9482b5879ee73bd2f39ff3b23b9a4b6';
      const now = new Date('2026-12-22T06:00:00.000Z');
      const gate = mainRatchetGate(root, () => head, async () => [], undefined, undefined, undefined, () => now);
      const verifier: MainVerifier = { gate, ready: () => true, clock: () => now, check: async () => undefined };
      await refreshMain(root, verifier);
      await refreshMain(root, verifier);
      await refreshMain(root, verifier);
      const rows = failures(root);
      const host = rows.filter(row => row.line === HOST);
      const unmeasured = rows.filter(row => row.line === UNMEASURED);
      ctx.recorder.event('main-gate-unmeasured', { host: host.length, unmeasured: unmeasured.length, count: unmeasured[0]?.count ?? 0 });
      if (host.length !== 0) return simWorldFailure(`host failures ${host.length}, want 0`, HOST);
      if (unmeasured.length !== 1 || unmeasured[0]?.count !== 3 || unmeasured[0]?.ref !== 'main-unmeasured:' + head) {
        return simWorldFailure(`unmeasured rows ${JSON.stringify(unmeasured.map(row => ({ ref: row.ref, count: row.count, line: row.line })))}`, 'unmeasured-row');
      }
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
