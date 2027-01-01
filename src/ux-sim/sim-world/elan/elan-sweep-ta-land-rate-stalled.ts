import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptySweepState, ledgerPaths, readRows } from '../../elan-sim/sweep/findings.js';
import { loadSweepPolicy } from '../../elan-sim/sweep/policy.js';
import { recordSweep, sweepLive } from '../../elan-sim/sweep/sweep.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { graphBodyTick, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { createTaLandBody, liveTaLandDeps } from '../../../loop-agent/v3/ta-land-kind.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SWEEP-TA-LAND-RATE-STALLED',
  title: 'TA land rate patrol does not add stalled rows',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'state');
    for (const id of ['ta-land-rate', 'other-agent']) {
      const home = join(stateRoot, 'loop-agents', id);
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'cases.jsonl'), JSON.stringify({ at: '2026-12-08T22:48:00Z', kind: 'tick', subject: id, why: 'historical tick', decidedBy: `loop:${id}`, supervisedBy: 'loop:run-doctor' }) + '\n');
    }
    const now = new Date('2027-01-01T04:00:00Z');
    const policy = loadSweepPolicy();
    const before = sweepLive(policy, { stateRoot, repoRoot: process.cwd(), map: null, prev: emptySweepState(), now });
    if (before.status !== 'ok' || !before.findings.some(f => f.elan === 'TA-LAND-RATE' && f.shape === 'stalled' && f.evidence.includes('23.2일 ≥ 3일'))) {
      return simWorldFailure('the historical stalled shape was not reproduced', 'historical stall');
    }
    const db = openTriggerRegistry(stateRoot);
    try {
      registerTrigger(db, readTriggerDecl('graphs/triggers/ta-land-rate.yaml', process.cwd()), { now });
      const bodyConfig = readGraphBody('ta-land-rate');
      const env = { stateRoot, card: bodyConfig.card };
      const body = createTaLandBody(env, {
        ...liveTaLandDeps(env),
        finish: () => ({ launched: 1, landed: 1, landingRate: 1 }),
        deaths: () => [],
      });
      const ports = { memory: fileAgentMemory(stateRoot, bodyConfig.card.id, bodyConfig.card.supervisor), post: () => 1, beat: () => {} };
      await tickTriggers(db, {
        now: () => now,
        vars: { seatState: stateRoot, stateRoot },
        postCard: async () => 'card', scheduleAction: async () => {},
        runGraph: async (graph, input, runId) => {
          const state = await runGraph(join(process.cwd(), graph.file), { input, runId, quiet: true, deps: {
            root: stateRoot,
            runBash: async (command) => {
              if (!command.includes('loop body ta-land-rate tick')) return { stdout: '', stderr: `unexpected command: ${command}`, exitCode: 1 };
              const { report } = await graphBodyTick('ta-land-rate', { stateRoot, now, body, ports });
              return { stdout: JSON.stringify({ outcome: report.error ? 'fail' : 'ok' }) + '\n', stderr: report.error ?? '', exitCode: report.error ? 1 : 0 };
            },
          } });
          return { status: state.status, runId: state.runId, ...(state.reason ? { error: state.reason } : {}) };
        },
      });
    } finally { db.close(); }
    for (const _ of [1, 2]) {
      const live = sweepLive(policy, { stateRoot, repoRoot: process.cwd(), map: null, prev: emptySweepState(), now });
      if (live.status !== 'ok') return simWorldFailure(`live patrol ${live.status}: ${live.why}`, 'patrol readable');
      recordSweep([live], policy, { stateRoot, map: null, now, ports: { board: null, mail: null } });
    }
    const rows = readRows(ledgerPaths(stateRoot, policy).findings);
    const peer = rows.filter(row => row.key === 'OTHER-AGENT|stalled');
    const stalled = rows.filter(row => row.key === 'TA-LAND-RATE|stalled');
    ctx.recorder.event('elan:ta-land-rate-patrol', { stalled, peer });
    if (peer.length !== 2) return simWorldFailure(`expected 2 active peer stalled rows, got ${peer.length}`, 'active peer');
    if (stalled.length !== 0) return simWorldFailure(`expected 0 TA-LAND-RATE|stalled rows, got ${stalled.length}`, 'TA land rate stalled patrol');
    return { ok: true };
  },
}];
