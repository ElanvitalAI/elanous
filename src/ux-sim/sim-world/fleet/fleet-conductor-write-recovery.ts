// Done-when: A stalled authoring turn falls back to the goal template, the deferred goal is written on
// the next tick, and both ticks publish fresh last.json receipts through the existing DSP graph.
// Incident: 11 consecutive write timeouts starting Dec 5, 2026 at 21:04 UTC. The write node
// processed 71 brain turns in series and hit the 600 s recipe limit before its only ledger save.
// Source: landed repair #42954 (FLEET-WRITE-PER-TICK). All observations below are synthetic.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ledgerPath, loadFleetConductorPolicy, readLedger, walkConductorGraph,
  type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';
import { simCellContract } from './cell-contract.js';

interface TickReceipt {
  run: string;
  ts: string;
  goals: Record<string, number>;
}

const VERSION = '0.4.7';
const ID = 'FLEET-CONDUCTOR-WRITE-RECOVERY';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'Fleet conductor publishes a fresh receipt after an authoring timeout',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const last = join(dir, 'last.json');
    writeFileSync(last, JSON.stringify({ run: 'before-failure', ts: '2026-12-06T03:50:00.000Z', goals: {} }));
    const goal = (id: string, priority: string): GoalRow => ({
      id, priority, version: VERSION, world: 'fleet', kind: 'implement', title: 'Repair a synthetic board cell',
      done: 'The graph publishes a receipt.', route: 'goal', why: 'Synthetic routed backlog',
      at: '2026-12-06T03:55:00.000Z', status: 'routed', attempts: 0, triedHosts: [], contract: simCellContract(id),
    });
    const ledger: Ledger = { goals: { FIRST: goal('FIRST', 'P0'), DEFERRED: goal('DEFERRED', 'P1') }, batches: {}, pregates: {} };
    writeFileSync(ledgerPath({ dir }), JSON.stringify(ledger));

    let authoringCalls = 0;
    const ports: ConductorPorts = {
      boards: () => [VERSION], boardList: () => [], boardSet: () => false,
      throughput: () => ({ lands: null, target: null }),
      brain: (prompt) => {
        authoringCalls += 1;
        if (authoringCalls === 1) {
          ctx.recorder.event('authoring.timeout-injected', { synthetic: true, prompt });
          return new Promise<string>(() => undefined);
        }
        return Promise.resolve('Publish a receipt after the verified goal is saved.');
      },
      hosts: () => [], accountPin: () => ({ account: null, why: 'No simulated placement hosts' }),
      launch: () => { throw new Error('No placement expected in this scenario'); },
      readBatch: () => null, pregateStart: () => ({ ok: false, detail: 'No pregates queued' }),
      pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false,
    };
    const shipped = loadFleetConductorPolicy();
    // Compress the timeout and slot count to exercise the occupied-slot edge with two goals.
    const policy = { ...shipped, write: { ...shipped.write, perTick: 2, concurrency: 1, brainTimeoutSec: 0.02 } };
    const tick = async (runId: string, ts: string) => {
      ctx.recorder.step(runId);
      const deps: ConductorDeps = { dir, runId, now: new Date(ts), policy, ports };
      const graph = await walkConductorGraph(deps);
      const receipt = JSON.parse(readFileSync(last, 'utf8')) as TickReceipt;
      const goals = readLedger(deps).goals;
      const lockReleased = !existsSync(join(dir, 'conductor.lock'));
      const result = { graph, receipt, goals, lockReleased, authoringCalls };
      ctx.recorder.event('conductor.tick', {
        synthetic: true, graph, receipt, lockReleased, authoringCalls,
        goals: Object.fromEntries(Object.entries(goals).map(([id, row]) => [id, { status: row.status, brain: row.brain }])),
      });
      return result;
    };

    const afterTimeout = await tick('timeout-tick', '2026-12-06T04:00:00.000Z');
    const afterRecovery = await tick('recovery-tick', '2026-12-06T04:10:00.000Z');
    const reported = (graph: typeof afterTimeout.graph) =>
      graph.terminal === 'done' && graph.path.at(-1) === 'report' && graph.outcomes.at(-1) === 'ok'
      && graph.outcomes[graph.path.indexOf('write')] === 'ok';

    // Judge from the persisted receipts and graph path, independently of the authoring port.
    const checks = {
      timeoutFallback: afterTimeout.authoringCalls === 1
        && afterTimeout.goals.FIRST?.brain === 'template' && afterTimeout.goals.FIRST.status === 'verified'
        && afterTimeout.goals.DEFERRED?.status === 'routed',
      timeoutReceipt: reported(afterTimeout.graph) && afterTimeout.lockReleased
        && afterTimeout.receipt.run === 'timeout-tick' && afterTimeout.receipt.ts === '2026-12-06T04:00:00.000Z'
        && afterTimeout.receipt.goals.verified === 1 && afterTimeout.receipt.goals.routed === 1,
      recoveryReceipt: reported(afterRecovery.graph) && afterRecovery.lockReleased && afterRecovery.authoringCalls === 2
        && afterRecovery.goals.DEFERRED?.brain === 'llm' && afterRecovery.goals.DEFERRED.status === 'verified'
        && afterRecovery.receipt.run === 'recovery-tick' && afterRecovery.receipt.ts === '2026-12-06T04:10:00.000Z'
        && afterRecovery.receipt.goals.verified === 2,
    };
    ctx.recorder.event('conductor.judgment', { synthetic: true, checks });
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    return failed.length ? { ok: false, diff: `Write recovery checks failed: ${failed.join(', ')}` } : { ok: true };
  },
}];
