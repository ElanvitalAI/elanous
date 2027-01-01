// The observed growth shape, driven through the shared stage signal writer and the live patrol.
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { recordStageSignal, stageSignalsPath } from '../../../../kit/stage-slots/live.js';
import { emptySweepState, ledgerPaths, readRows, readSweepState } from '../../sweep/findings.js';
import { loadSweepPolicy } from '../../sweep/policy.js';
import { recordSweep, sweepLive } from '../../sweep/sweep.js';
import { simWorldFailure, type SimWorldScenario } from '../../../sim-world/types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SWEEP-GUARDIAN-LEDGER-BLOAT',
  title: 'Guardian stage signals remain within patrol limits',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'live');
    const path = stageSignalsPath(root);
    const policy = loadSweepPolicy();
    const start = new Date('2026-12-14T09:47:00.000Z');
    const now = new Date('2026-12-14T10:47:00.000Z');
    const historical = join(ctx.universeRoot, 'historical');
    const oldPath = stageSignalsPath(historical);
    mkdirSync(dirname(oldPath), { recursive: true });
    // source: cell ELAN-SWEEP-GUARDIAN-LEDGER-BLOAT, original 5.6 MiB and 22.9 MiB/day.
    writeFileSync(oldPath, JSON.stringify({ at: now.toISOString(), stage: 'land', payload: 'x'.repeat(Math.floor(5.6 * 1_048_576)) }) + '\n');
    const oldPrevious = { ...emptySweepState(), sizes: { [oldPath]: { bytes: statSync(oldPath).size - Math.floor(22.9 * 1_048_576 / 24), at: start.toISOString() } } };
    const oldPatrol = sweepLive(policy, { stateRoot: historical, repoRoot: historical, map: null, prev: oldPrevious, now });
    if (oldPatrol.status !== 'ok') return simWorldFailure(`historical patrol unmeasured: ${oldPatrol.why}`);
    recordSweep([oldPatrol], policy, { stateRoot: historical, map: null, now, ports: { board: null, mail: null } });
    const oldRows = readRows(ledgerPaths(historical, policy).findings).filter(r => r.key === 'GUARDIAN|ledger-bloat');
    // source: graphs/policies/elan-sim-sweep.yaml live.ledger_bloat and the cell's observed reading.
    if (oldRows.length !== 1 || oldRows[0]!.evidence !== 'guardian/stage-signals.jsonl: 5.6MB · +22.9MB/일 (상한 40MB · 5MB/일)') return simWorldFailure('historical growth shape and limits missing');
    mkdirSync(dirname(path), { recursive: true });
    // source: cell ELAN-SWEEP-GUARDIAN-LEDGER-BLOAT, 5.6 MiB after one hour at 22.9 MiB/day.
    writeFileSync(path, JSON.stringify({ at: start.toISOString(), stage: 'land', payload: 'x'.repeat(Math.floor((5.6 - 22.9 / 24) * 1_048_576)) }) + '\n');
    const previous = { ...emptySweepState(), sizes: { [path]: { bytes: statSync(path).size, at: start.toISOString() } } };
    // source: cell ELAN-SWEEP-GUARDIAN-LEDGER-BLOAT, 22.9 MiB/day over one hour.
    if (recordStageSignal({ at: now.toISOString(), stage: 'land', payload: 'x'.repeat(Math.floor(22.9 * 1_048_576 / 24)) }, { path })) return simWorldFailure('oversized signal accepted', 'oversized signal accepted');
    if (!recordStageSignal({ at: now.toISOString(), stage: 'land', waiting: 2, cap: 4, done: 0, refused: {} }, { path })) return simWorldFailure('signal write failed');
    // source: graphs/policies/stage-slots.yaml signals_max_bytes.
    if (statSync(path).size > 131072) return simWorldFailure('signal retention bound exceeded');
    const patrol = sweepLive(policy, { stateRoot: root, repoRoot: root, map: null, prev: previous, now });
    if (patrol.status !== 'ok') return simWorldFailure(`patrol unmeasured: ${patrol.why}`);
    recordSweep([patrol], policy, { stateRoot: root, map: null, now, ports: { board: null, mail: null } });
    const rows = readRows(ledgerPaths(root, policy).findings).filter(r => r.key === 'GUARDIAN|ledger-bloat');
    if (oldRows.length !== 1 || oldRows[0]!.source !== 'live' || rows.length !== 0) return simWorldFailure('live patrol did not transition from defect to clear');
    if (rows.length !== 0) return simWorldFailure(`patrol records ledger-bloat: ${JSON.stringify(rows)}`, 'patrol records ledger-bloat');
    // source: graphs/policies/elan-sim-sweep.yaml live.ledger_bloat.
    if (statSync(path).size >= 40 * 1_048_576 || (statSync(path).size - previous.sizes[path]!.bytes) * 24 >= 5 * 1_048_576) return simWorldFailure('ledger bounds exceeded');
    if (!readSweepState(ledgerPaths(root, policy).state).sizes[path]) return simWorldFailure('patrol did not record ledger size');
    return { ok: true };
  },
}];
