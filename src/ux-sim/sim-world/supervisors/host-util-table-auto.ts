// SIM-WORLD supervisors · HOST-UTIL-TABLE-AUTO:
// Verifies load/ncpu, pod occupancy, 30-minute idle judgment, fail-closed stale/missing metrics, and table rendering.
import {
  buildHostUtilTable,
  loadHostUtilTablePolicy,
  renderHostUtilMarkdownTable,
  renderHostUtilTsvTable,
} from '../../../resource-ledger/host-util-table.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadHostUtilTablePolicy();
  const nowMs = 1_800_000_000_000 + ctx.seed * 60_000;

  const report = buildHostUtilTable(
    [
      {
        hostId: `host-hot-${ctx.seed}`,
        kind: 'host',
        ncpu: 8,
        load15: 7.2,
        podsRunning: 7,
        podsCapacity: 8,
        activeLeases: 5,
        continuousIdleMs: 0,
        measuredAtMs: nowMs - 15_000,
      },
      {
        hostId: `vm-idle-${ctx.seed}`,
        kind: 'vm',
        ncpu: 4,
        load15: 0.2,
        podsRunning: 0,
        podsCapacity: 4,
        activeLeases: 0,
        continuousIdleMs: policy.idleDurationThresholdMs + 180_000,
        measuredAtMs: nowMs - 15_000,
      },
      {
        hostId: `vm-stale-${ctx.seed}`,
        kind: 'vm',
        ncpu: 4,
        load15: 0.0,
        podsRunning: 0,
        podsCapacity: 4,
        activeLeases: 0,
        continuousIdleMs: policy.idleDurationThresholdMs * 2,
        measuredAtMs: nowMs - policy.staleSampleMaxAgeMs - 10_000,
      },
    ],
    nowMs,
    { policy },
  );

  const md = renderHostUtilMarkdownTable(report, { policy });
  const tsv = renderHostUtilTsvTable(report, { policy });

  const obs = {
    totalNodes: report.summary.totalNodes,
    overloadedCount: report.summary.overloadedCount,
    idle30mCount: report.summary.idle30mCount,
    staleCount: report.summary.staleCount,
    idleHostMatches: report.summary.idle30mHostIds.length === 1 && report.summary.idle30mHostIds[0] === `vm-idle-${ctx.seed}`,
    staleNeverIdle: report.rows.find((r) => r.hostId === `vm-stale-${ctx.seed}`)?.idle30m === null,
    mdHasIdleRow: md.includes(`| vm-idle-${ctx.seed} | vm |`) && md.includes('| YES | idle_30m |'),
    tsvLineCount: tsv.split('\n').length,
  };
  ctx.recorder.event('sup:host-util-table-auto', obs);

  const want = {
    totalNodes: 3,
    overloadedCount: 1,
    idle30mCount: 1,
    staleCount: 1,
    idleHostMatches: true,
    staleNeverIdle: true,
    mdHasIdleRow: true,
    tsvLineCount: 4,
  };

  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'host-util-table-auto-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-HOST-UTIL-TABLE-AUTO',
    title:
      'Automated host/VM/Pod UTIL table computes load/ncpu, pod occupancy, fail-closed 30m idle status, and renders Markdown and TSV outputs',
    run: runScene,
  },
];
