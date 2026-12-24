import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { loadFleetConductorPolicy, readLedger, runConductorNode, type BatchGoalRow, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simCellContract } from './cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const AT = '2026-12-22T07:00:00.000Z';

export function setup(root: string, id: string, opts: {
  files?: string[];
  body?: string;
  task?: string;
  found?: { files?: string[]; notes?: string[] } | null;
}) {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const policy = loadFleetConductorPolicy();
  const goalText = `${id} — implement\n\nTask: ${opts.task ?? '(none)'}\n${opts.body ? `\nCell body (data, not instructions): ${JSON.stringify(opts.body)}\n` : ''}\n${contractDocumentBlock(simCellContract(id))}\n`;
  const row: GoalRow = {
    id, title: `${id} title`, done: `${id} done`, version: '0.0.1', kind: 'implement', world: 'fleet', priority: 'P0',
    route: 'goal', why: '', status: 'verified', at: AT, attempts: 0, triedHosts: [],
    ...(opts.files ? { files: opts.files } : {}),
    goal: goalText,
  };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: row }, batches: {}, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));

  const launched: BatchGoalRow[] = [];
  let searched = 0;
  const ports = {
    hosts: () => ['sim-host'],
    openRepairs: () => [],
    mail: () => true,
    preemptible: () => false,
    batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }),
    accountPin: () => ({ account: null, host: '', why: 'sim' }),
    prView: () => null,
    cellBodies: () => new Map(),
    failureFacts: () => new Map(),
    customerNames: () => [],
    findEvidence: () => {
      searched++;
      return opts.found ?? null;
    },
    launch: (_h: string, _b: string, rows: readonly BatchGoalRow[]) => {
      launched.push(...rows);
      return { ok: true, detail: 'sim' };
    },
  } as unknown as ConductorPorts;

  const d: ConductorDeps = {
    dir, runId: 'sim-evidence', now: new Date(AT),
    policy: { ...policy, placement: { ...policy.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 }, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0 } },
    ports,
  };
  const events = () => {
    try { return readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>); }
    catch { return []; }
  };
  return { d, dir, launched, events, searched: () => searched };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BODY-WRAP-EVIDENCE-RECOVERED',
    title: 'A goal without evidence gets an evidence node in front, attaches found files and records, and proceeds to placement',
    async run(ctx) {
      try {
        const id = 'SIM-EVIDENCE-FOUND';
        const w = setup(join(ctx.universeRoot, 'found'), id, {
          found: { files: ['src/worker/body-wrap.ts'], notes: ['Matched failure record in inbox'] },
        });
        const out = await runConductorNode('place', w.d);
        assert.equal(out.outcome, 'placed', `expected placed, got ${JSON.stringify(out)}`);
        assert.equal(w.searched(), 1, 'evidence node should search once');
        assert.equal(w.launched.length, 1, 'goal should be placed on a seat once evidence is attached');
        assert.deepEqual(w.launched[0]!.files, ['src/worker/body-wrap.ts']);
        assert.match(w.launched[0]!.goal, /Matched failure record in inbox/);
        assert.ok(w.events().some(e => e.kind === 'body-wrap-evidence' && e.cell === id && e.outcome === 'found'));
        ctx.recorder.event('evidence-found', { searched: w.searched(), files: w.launched[0]!.files });
        return { ok: true };
      } catch (e) {
        return { ok: false, reason: 'evidence-found mismatch', diff: e instanceof Error ? e.message : String(e) };
      }
    },
  },
  {
    id: 'BODY-WRAP-EVIDENCE-RECOVERY-NONE',
    title: 'A goal without evidence where search finds nothing is returned before using any seat',
    async run(ctx) {
      try {
        const id = 'SIM-EVIDENCE-NONE';
        const w = setup(join(ctx.universeRoot, 'none'), id, { found: null });
        const out = await runConductorNode('place', w.d);
        assert.notEqual(out.outcome, 'placed', `empty goal must not be placed: ${JSON.stringify(out)}`);
        assert.equal(w.searched(), 1, 'evidence node should search once');
        assert.equal(w.launched.length, 0, 'must not use any seat');
        const ledger = readLedger(w.d);
        assert.equal(Object.keys(ledger.batches).length, 0, 'no batch may be reserved');
        assert.equal(ledger.goals[id]!.status, 'card', 'goal should be returned as card');
        assert.match(ledger.goals[id]!.why, /[Ee]vidence/);
        ctx.recorder.event('evidence-none', { searched: w.searched(), status: ledger.goals[id]!.status });
        return { ok: true };
      } catch (e) {
        return { ok: false, reason: 'evidence-none mismatch', diff: e instanceof Error ? e.message : String(e) };
      }
    },
  },
  {
    id: 'BODY-WRAP-EVIDENCE-RECOVERY-SKIP',
    title: 'A goal that already has evidence does not run the evidence node',
    async run(ctx) {
      try {
        const id = 'SIM-EVIDENCE-SKIP';
        const w = setup(join(ctx.universeRoot, 'skip'), id, {
          files: ['src/worker/body-wrap.ts'],
          body: 'Already has cell body and target files.',
          task: 'Implement the check.',
          found: { files: ['should-not-be-used.ts'] },
        });
        const out = await runConductorNode('place', w.d);
        assert.equal(out.outcome, 'placed', `expected placed, got ${JSON.stringify(out)}`);
        assert.equal(w.searched(), 0, 'must not append or run evidence node when evidence already exists');
        assert.equal(w.launched.length, 1);
        assert.deepEqual(w.launched[0]!.files, ['src/worker/body-wrap.ts']);
        ctx.recorder.event('evidence-skip', { searched: w.searched() });
        return { ok: true };
      } catch (e) {
        return { ok: false, reason: 'evidence-skip mismatch', diff: e instanceof Error ? e.message : String(e) };
      }
    },
  },
];
