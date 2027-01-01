import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';
import { adoptionCellGate, latestAdoption, liveRuns, loadGraphAdoptionPolicy, type AdoptionObserved } from '../../../kit/ops-work/adoption.js';
import { openTriggerRegistry } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { verifyAdoptionPathMatching } from './fu-edge-graph-adoption-caller-metric-e1.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-ADOPTION-CALLER-METRIC',
  title: 'The conversion door requires measured counts and ledger runs',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'ops-graphs'); mkdirSync(dir, { recursive: true });
    const path = join(dir, 'adoption.jsonl');
    const policy = loadGraphAdoptionPolicy();
    const cell = { id: 'DIRECT-LAND', title: 'adoption: direct land', evidence: 'effect-after: calls 1', contract: { adoption: {
      graph: 'graphs/ops/direct-land.yaml', sim: { ref: 'supervisors/REPLAY', replay: 'ledger', diff_zero: true },
      callers: [{ id: 'train', cell: 'TRAIN', file: 'train.ts' }], live: { window_h: 24, min_rows: 1, legacy_calls: 0, effect: { metric: 'calls', before: 0 } }, rollback: 'policy' } } };
    const graphId = 'direct-land';
    const row = { at: '2026-12-11T00:00:00Z', graphId, file: 'graphs/ops/direct-land.yaml', owner: 'TRAIN-MANAGER', windowH: 24, runs: 1, okRuns: 1, ledgerRuns: 1, ledgerRows: 1, legacyCalls: 0, legacySources: [], registered: false, lastRunAt: '2026-12-11T00:00:00Z' };
    const verdict = (change: object) => { writeFileSync(path, JSON.stringify({ ...row, ...change }) + '\n'); return adoptionCellGate(cell, id => latestAdoption(path, id), policy, new Date('2026-12-11T01:00:00Z')).need; };
    if (verdict({}) !== 'met') return simWorldFailure('measured zero and a ledger run must pass');
    if (verdict({ legacyCalls: 1 }) !== 'missing') return simWorldFailure('legacy calls must prevent closure');
    if (verdict({ legacyCalls: null }) !== 'missing') return simWorldFailure('unknown legacy count must prevent closure');
    if (verdict({ ledgerRuns: 0 }) !== 'missing') return simWorldFailure('missing ledger runs must prevent closure');
    const graphLedger = join(dir, `${graphId}.jsonl`);
    writeFileSync(graphLedger, '{"at":"2026-12-11T00:00:00Z","runId":"a","outcome":"ok"}\n{"at":"2026-12-11T00:01:00Z","runId":"a","outcome":"ok"}\n');
    if (liveRuns(ctx.universeRoot, graphId, new Date('2026-12-10T00:00:00Z')).ledgerRows !== 2) return simWorldFailure('live ledger rows must be counted, not runs');
    writeFileSync(graphLedger, '{broken\n');
    if (liveRuns(ctx.universeRoot, graphId, new Date('2026-12-10T00:00:00Z')).ledgerRows !== null) return simWorldFailure('broken ledger must be unknown');
    const pathErr = verifyAdoptionPathMatching(ctx.universeRoot, 'gacm');
    if (pathErr) return simWorldFailure(pathErr);
    ctx.recorder.event('adoption.door', { checked: 8 });

    if (verdict({ ledgerRuns: 1, ledgerRows: 0 }) !== 'missing') return simWorldFailure('zero live ledger rows must prevent closure');

    const simRoot = join(ctx.universeRoot, 'shipped-entry');
    const home = join(simRoot, 'home');
    const stateRoot = join(simRoot, 'state');
    const seatState = join(home, 'seat-state');
    const binDir = join(simRoot, 'bin');
    let db: ReturnType<typeof openTriggerRegistry> | undefined;
    try {
      mkdirSync(join(stateRoot, 'ops-graphs'), { recursive: true });
      mkdirSync(join(seatState, 'OP', 'tools'), { recursive: true });
      mkdirSync(binDir, { recursive: true });
      db = openTriggerRegistry(stateRoot);
      db.close();
      db = undefined;

      const nowIso = new Date().toISOString();
      writeFileSync(
        join(stateRoot, 'ops-graphs', `${graphId}.jsonl`),
        JSON.stringify({ at: nowIso, runId: 'r1', outcome: 'ok' }) + '\n' +
        JSON.stringify({ at: nowIso, runId: 'r1', outcome: 'ok' }) + '\n',
      );
      const liveSeatState = '/home/sim-operator/seat-state';
      const cronBin = join(binDir, 'crontab');
      writeFileSync(
        cronBin,
        `#!/bin/sh\necho '0 * * * * ${liveSeatState}/OP/tools/op-direct-land-v2.sh'\necho '0 * * * * /home/sim-operator/fixtures/seat-state/OP/tools/op-direct-land-v2.sh'\n`,
      );
      chmodSync(cronBin, 0o755);
      const psBin = join(binDir, 'ps');
      writeFileSync(psBin, '#!/bin/sh\necho COMMAND\n');
      chmodSync(psBin, 0o755);

      const entryPath = join(import.meta.dir, '../../../kit/ops-work/adoption.ts');
      const env = {
        ...process.env,
        HOME: home,
        ELANOUS_STATE_DIR: stateRoot,
        ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(stateRoot),
        ELANOUS_SEAT_STATE: liveSeatState,
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
      };
      const dryRun = spawnSync('bun', [entryPath, '--dry'], { env, encoding: 'utf8', timeout: 30_000 });
      if (dryRun.status !== 0) return simWorldFailure(`shipped entry --dry failed (${dryRun.status}): ${dryRun.stderr}`);
      const dryOut = JSON.parse(dryRun.stdout.trim()) as { outcome?: string; dry?: boolean; findings?: string[] };
      if (dryOut.outcome !== 'ok' || !dryOut.dry || !dryOut.findings?.includes('graph-adoption:legacy-live:direct-land → TRAIN-MANAGER')) {
        return simWorldFailure(`owner-assigned legacy-live finding missing in --dry: ${dryRun.stdout}`);
      }

      const tickRun = spawnSync('bun', [entryPath, '--tick'], { env, encoding: 'utf8', timeout: 30_000 });
      if (tickRun.status !== 0) return simWorldFailure(`shipped entry --tick failed (${tickRun.status}): ${tickRun.stderr}`);
      const tickOut = JSON.parse(tickRun.stdout.trim()) as { outcome?: string; skipped?: boolean; rows?: number; raised?: { key: string; outcome: string }[] };
      if (tickOut.outcome !== 'ok' || tickOut.skipped || !tickOut.rows || !tickOut.raised?.some(r => r.key === 'graph-adoption:legacy-live:direct-land')) {
        return simWorldFailure(`shipped entry --tick did not raise owner-assigned finding: ${tickRun.stdout}`);
      }

      const tickLedgerPath = join(stateRoot, 'ops-graphs', 'adoption.jsonl');
      const observedRows = readFileSync(tickLedgerPath, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as AdoptionObserved);
      if (
        observedRows.length === 0 ||
        observedRows.some(r => typeof r.legacyCalls !== 'number' || !Number.isSafeInteger(r.legacyCalls) || r.legacyCalls < 0 || typeof r.ledgerRows !== 'number' || !Number.isSafeInteger(r.ledgerRows) || r.ledgerRows < 0)
      ) {
        return simWorldFailure(`per-target legacyCalls and ledgerRows must be measured for all targets: ${JSON.stringify(observedRows.slice(0, 3))}`);
      }

      const dl = latestAdoption(tickLedgerPath, graphId);
      if (!dl || dl.owner !== 'TRAIN-MANAGER' || dl.ledgerRuns !== 1 || dl.ledgerRows !== 2 || dl.legacyCalls !== 1) {
        return simWorldFailure(`direct-land replay observation mismatch (expected owner=TRAIN-MANAGER, ledgerRuns=1, ledgerRows=2, legacyCalls=1): ${JSON.stringify(dl)}`);
      }
      if (adoptionCellGate(cell, id => latestAdoption(tickLedgerPath, id), policy, new Date()).need !== 'missing') {
        return simWorldFailure('direct-land conversion cell must remain blocked after legacy script replay');
      }
      ctx.recorder.event('adoption.shipped-entry', { rows: observedRows.length, directLandLegacyCalls: dl.legacyCalls, directLandLedgerRows: dl.ledgerRows, owner: dl.owner });

      // Remove the external legacy caller, then measure again through the same production tick.
      // A positive gate here must use the new live observation, not a hand-written adoption row.
      writeFileSync(cronBin, '#!/bin/sh\n');
      const cleanRoot = join(simRoot, 'clean-state');
      mkdirSync(join(cleanRoot, 'ops-graphs'), { recursive: true });
      writeFileSync(join(cleanRoot, 'ops-graphs', `${graphId}.jsonl`),
        JSON.stringify({ at: nowIso, runId: 'r2', outcome: 'ok' }) + '\n');
      const cleanDb = openTriggerRegistry(cleanRoot);
      cleanDb.close();
      const cleanEnv = { ...env, ELANOUS_STATE_DIR: cleanRoot, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(cleanRoot) };
      const cleanTick = spawnSync('bun', [entryPath, '--tick'], { env: cleanEnv, encoding: 'utf8', timeout: 30_000 });
      if (cleanTick.status !== 0) return simWorldFailure(`clean shipped tick expected exit 0; observed ${cleanTick.status}: ${cleanTick.stderr}`);
      const cleanPath = join(cleanRoot, 'ops-graphs', 'adoption.jsonl');
      const clean = latestAdoption(cleanPath, graphId);
      if (!clean || clean.legacyCalls !== 0 || clean.ledgerRows !== 1 || clean.owner !== 'TRAIN-MANAGER') {
        return simWorldFailure(`clean observation expected owner=TRAIN-MANAGER legacyCalls=0 ledgerRows=1; observed ${JSON.stringify(clean)}`);
      }
      const cleanGate = adoptionCellGate(cell, id => latestAdoption(cleanPath, id), policy, new Date());
      if (cleanGate.need !== 'met') return simWorldFailure(`clean conversion gate expected met; observed ${JSON.stringify(cleanGate)}`);
      ctx.recorder.event('adoption.clean-shipped-entry', { legacyCalls: clean.legacyCalls, ledgerRows: clean.ledgerRows, gate: cleanGate.need });
    } finally {
      try { db?.close(); } catch { /* ignore */ }
      rmSync(simRoot, { recursive: true, force: true });
    }
    return { ok: true };
  },
}];
