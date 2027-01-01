import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { budget } from '../../../kit/tick-clock/index.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { KIND_RUNNERS, elanOrganObserveWith } from '../../../loop-agent/v3/kind-runners.js';
import { runListedTick } from '../../../loop-agent/v3/listed-tick.js';
import { readCapsuleReceipts } from '../../../kit/loop-scale-out/capsule-executor.js';
import type { SimWorldScenario } from '../types.js';
import { legacyDispatchRetry } from './legacy-dispatch-retry.js';
import { world } from '../fleet/fleet-place-in-two-minutes.js';
import { nodeRead, nodeRoute, nodeWrite, nodeVerify, releaseLock } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { readFleetAnswer, readFleetLineFile, writeDspFleetLine } from '../../../kit/dispatch/fleet-line.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { ScaleOutExecutor } from '../../../kit/loop-scale-out/index.js';
import { executeLeasedCapsule } from '../../../kit/loop-scale-out/capsule-executor.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';

const scene: SimWorldScenario = {
  id: 'DISPATCH-RUNNER-CONSUMES-BRAIN-PICK',
  title: 'TC front red reaches DSP, without TC handing out capsules',
  async run(ctx) {
    const graphs = join(import.meta.dir, '../../../../graphs');
    const agent = lintAgentDir(join(graphs, 'loop-agents/tc-super-agent'), { triggersDir: join(graphs, 'triggers') }).compiled;
    if (!agent?.elan?.brain) throw new Error('Missing TC brain policy');
    const root = ctx.universeRoot, home = join(root, 'loop-agents', agent.id);
    mkdirSync(join(root, 'release'), { recursive: true });
    mkdirSync(home, { recursive: true });
    const nowMs = Date.parse('2026-12-22T07:00:00Z');
    const board = new Database(join(root, 'release', 'features.sqlite'));
    board.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, owner TEXT);
      CREATE TABLE assignments (feature_id TEXT, version TEXT, status TEXT, owner TEXT, updated_at TEXT, priority TEXT);
      CREATE TABLE release_schedules (version TEXT, cut_at TEXT);
      INSERT INTO features VALUES ('REQUESTED', 'TC');
      INSERT INTO assignments VALUES ('REQUESTED', '0.4.20', 'yellow', NULL, '2026-12-18T00:00:00.000Z', 'P1');
      INSERT INTO release_schedules VALUES ('0.4.20', '2026-12-23T00:00:00.000Z')`);
    const observe = elanOrganObserveWith({ mail: () => undefined, liveness: () => false,
      organs: () => loadOrgans(undefined, undefined, []).flatMap(row => row.spec ? [row.spec] : []) });
    const idle = async () => ({ summary: {}, text: 'Idle', acted: false });
    try {
      const tick = await runListedTick({ agentId: agent.id, compiled: agent, stateRoot: root, home, level: 'live', supervisor: 'OP',
        wall: budget('none', {}), startedMs: nowMs, nowMs, now: () => new Date(nowMs),
        runners: { ...KIND_RUNNERS, 'elan-organ.observe': observe, 'risk-report.respond': idle },
        deps: async () => ({ agentId: agent.id, existence: agent.address, build: () => null,
          contract: { write: () => {}, missing: () => {} },
          brain: () => ({ complete: async () => ({ model: agent.elan!.brain!.model, text: JSON.stringify({ picks: [{ action: 'prescribe-front-red', target: 'self', why: 'front red' }], missing: [] }) }) }),
        }),
      });
      const organPath = join(home, 'organ-observe.json');
      const organ = existsSync(organPath) ? JSON.parse(readFileSync(organPath, 'utf8')) : null;
      const receipts = readCapsuleReceipts(join(home, 'capsule-receipts.jsonl'));
      const observed = { walked: tick.walked.runs.map(r => r.node), frontRed: organ?.frontRed ?? null,
        receipts, dspLine: existsSync(join(root, 'loop-agents/dsp/fleet-line.json')),
        fleetLedger: existsSync(join(root, 'loop-agents/fleet-conductor/ledger.json')) };
      ctx.recorder.event('tc.front-red', observed);
      if (observed.walked.includes('dispatch') || receipts.some(r => !r.signed))
        return { ok: false, diff: `TC dispatched a capsule: ${JSON.stringify(observed)}` };
      if (organ?.frontRed?.unit !== 'REQUESTED@0.4.20')
        return { ok: false, diff: `TC did not find the expected front red: ${JSON.stringify(observed)}` };
      // BRD's real submission road: the fleet reads the board, routes, writes
      // and verifies the cell before DSP names it. Only external ports are faked.
      const contract: GoalContract = { contract: 'goal-contract@1', goal: 'REQUESTED',
        edges: [{ id: 'E1', case: 'The cell is held', expect: 'pinned', proof: { kind: 'sim', ref: 'supervisors/DISPATCH-RUNNER-CONSUMES-BRAIN-PICK', status: 'exists' } }],
        sim: { device: 'supervisors', status: 'exists' },
        core: [{ id: 'C1', claim: 'The cell works', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/DISPATCH-RUNNER-CONSUMES-BRAIN-PICK', status: 'exists' } }],
        universe: [{ id: 'U1', universe: 'test', event: 'The cell starts', proof: { kind: 'sim', ref: 'supervisors/DISPATCH-RUNNER-CONSUMES-BRAIN-PICK', status: 'exists' } }] };
      const fleet = world(root, '.', { goals: [], batches: [] });
      const d = { ...fleet.d('board-submit'), now: new Date(nowMs) };
      Object.assign(d.ports, { boards: () => ['0.4.20'], boardList: () => (board.query("SELECT feature_id AS id, status, priority FROM assignments WHERE version = ?").all('0.4.20') as Array<{ id: string; status: string; priority: string }>).map(item => ({ ...item, title: 'Fixture cell', doneCriterion: 'The cell works', contract })),
        boardDedup: () => ({ mainLog: '', openPrCells: new Set<string>() }), boardSet: () => true, brain: async () => 'Implement the fixture cell.' });
      const read = await nodeRead(d);
      const route = nodeRoute(d);
      const write = await nodeWrite(d);
      const verify = nodeVerify(d);
      const afterSubmit = readLedger(d).goals.REQUESTED;
      if (afterSubmit?.status !== 'verified') return { ok: false, diff: `Board submission did not verify: ${JSON.stringify({ read, route, write, verify, afterSubmit })}` };
      releaseLock(d);
      writeDspFleetLine(root, new Date(nowMs));
      const line = readFleetLineFile(join(root, 'loop-agents/dsp'));
      const placed = await fleet.refill();
      const ledger = readLedger({ dir: fleet.dir });
      const front = line?.front.find(f => f.id === 'REQUESTED');
      const answer = readFleetAnswer(fleet.dir);
      const batchId = ledger.goals.REQUESTED?.batch;
      const started = ledger.goals.REQUESTED?.status === 'placed' && !!batchId && ledger.batches[batchId]?.goals.includes('REQUESTED') && fleet.seen.launched.some(s => s.includes('REQUESTED'));
      ctx.recorder.event('dsp.line', { front, placed, started, answer });
      if (!front || !started || answer?.line_state !== 'fresh' || answer.line_at !== line?.at || !answer.placed.some(p => p.id === 'REQUESTED'))
        return { ok: false, diff: `TC pick was not placed through DSP: ${JSON.stringify({ front, placed, started, answer })}` };
      const review = lintAgentDir(join(graphs, 'loop-agents/review-loop'), { triggersDir: join(graphs, 'triggers') }).compiled;
      if (!review?.scale) throw new Error('Missing review scale policy');
      const registry = new WorkerRegistryStore(join(root, 'review-workers.sqlite'), () => new Date(nowMs));
      try {
        registry.upsertHost({ name: `review-worker-${ctx.seed}` });
        const executor = new ScaleOutExecutor({ agentId: review.id, policy: review.scale, registry, now: () => nowMs });
        executor.enqueue([{ id: 'PR#123@abcdef0', cell: 'PR#123', head: 'abcdef0', kind: 'security-review', pr: 123,
          enqueuedAtMs: nowMs, estDurationMs: 1000, estCostUsd: 0 }], nowMs);
        const lease = executor.dispatchTick({ hosts: [{ name: `review-worker-${ctx.seed}`, healthy: true, freeSlots: 1 }],
          budgetGate: { authorize: () => ({ ok: true }) }, nowMs })[0];
        if (!lease) return { ok: false, diff: 'Security review did not obtain a lease' };
        const starts: string[] = [];
        const receipt = await executeLeasedCapsule({ executor, lease, now: () => nowMs,
          runner: { run: async ({ invocation }) => { starts.push([invocation.command, ...invocation.args].join(' ')); return { ok: true, exitCode: 0, summary: 'review started' }; } },
          signSink: { signerId: 'REVIEW-LOOP', sign: () => {} } });
        ctx.recorder.event('review.started', { starts, receipt });
        if (!receipt.signed || !starts.some(s => s.includes('self review 123')))
          return { ok: false, diff: `Security review did not start: ${JSON.stringify({ starts, receipt })}` };
      } finally { registry.close(); }
      return { ok: true };
    } finally { board.close(); }
  },
};
export const simWorldScenarios = [scene, legacyDispatchRetry];
