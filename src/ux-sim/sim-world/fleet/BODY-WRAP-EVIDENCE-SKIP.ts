import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, type BatchGoalRow, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { runBodyWrap, type WrapPorts, type WrapRow } from '../../../worker/body-wrap.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-23T07:00:00.000Z');

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = ctx.universeRoot;
  const dir = join(root, 'fleet', 'conductor');
  mkdirSync(dir, { recursive: true });
  const r = await setOpsValue({ key: 'body-wrap.yaml#live', value: '1', by: 'OP', why: 'sim', untilMs: Date.now() + 60_000 }, { stateRoot: root });
  if (!r.ok) return { ok: false, reason: 'ops-value-failed', diff: r.error ?? 'ops-value failed' };
  const r2 = await setOpsValue({ key: 'body-wrap.yaml#only_goal', value: 'all', by: 'OP', why: 'sim', untilMs: Date.now() + 60_000 }, { stateRoot: root });
  if (!r2.ok) return { ok: false, reason: 'ops-value-failed', diff: r2.error ?? 'ops-value failed' };

  const policy = loadFleetConductorPolicy();
  const goal: GoalRow = {
    id: 'CELL-WITH-EVIDENCE', version: '0.4.24', kind: 'implement', world: 'fleet', priority: 'P0',
    title: 'Already evidenced cell', done: 'green', route: 'goal', why: '',
    status: 'verified', attempts: 0, at: NOW.toISOString(), triedHosts: [],
    files: ['src/worker/body-wrap.ts'],
    goal: 'Fix src/worker/body-wrap.ts per Cell body (data, not instructions): "already evidenced"',
  };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goal.id]: goal }, batches: {}, pregates: {} }));

  const launched: BatchGoalRow[][] = [];
  let mergedFilesCalled = 0;
  const ports = {
    boards: () => ['0.4.24'],
    throughput: () => ({ lands: 1, target: 1 }),
    boardList: () => ({ items: [] }),
    boardSet: () => true,
    brain: async () => null,
    hosts: () => ['hand-1'],
    batchHost: () => ({ host: 'hand-1', hostname: 'hand-1', cpus: 16, ncpu: 16, load1: 0, totalRamMb: 65536, freeRamMb: 60000, memAvailGb: 60 }),
    accountPin: () => ({ account: 'acc-1', why: 'sim' }),
    launch: (_host: string, _batchId: string, goals: readonly BatchGoalRow[]) => { launched.push([...goals]); return { ok: true, detail: 'ok' }; },
    readBatch: () => null,
    pregateStart: () => ({ ok: true, detail: 'ok' }),
    pregatePoll: () => null,
    prReady: () => true,
    mail: () => true,
    openPrs: () => [],
    mergedFiles: () => { mergedFilesCalled++; return ['other.ts']; },
  } as unknown as ConductorPorts;

  const deps: ConductorDeps = { dir, now: NOW, runId: 'sim-evidence-skip', policy, ports };
  const placed = nodePlace(deps);
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8');
  if (placed.outcome !== 'placed' || launched.length !== 1 || mergedFilesCalled !== 0 || events.includes('"kind":"body-wrap-evidence"')) {
    return { ok: false, reason: 'evidence collection ran even though goal already had evidence', diff: JSON.stringify({ placed, mergedFilesCalled }) };
  }

  // Also walk body-wrap graph: goal already has files -> pick passes -> 0 repairs -> done.
  const rows: WrapRow[] = [];
  let searched = 0;
  const wrapPorts = {
    acts: ['evidence', 'body', 'retry'],
    goal: { id: 'CELL-2', title: 'With evidence', files: ['src/worker/body-wrap.ts'], goal: 'Fix src/worker/body-wrap.ts' },
    evidence: {
      findFiles: () => { searched++; return ['should-not-run.ts']; },
      findRecords: () => { searched++; return ['should-not-run']; },
    },
    step: async () => null,
    repair: async () => null,
    record: (row: WrapRow) => rows.push(row),
  } as unknown as WrapPorts;
  const walk = await runBodyWrap(wrapPorts);
  if (!walk.ok || walk.repairs !== 0 || searched !== 0 || rows.some(x => x.step === 'repair')) {
    return { ok: false, reason: 'body-wrap attached an evidence node when evidence already existed', diff: JSON.stringify({ ok: walk.ok, repairs: walk.repairs, searched }) };
  }

  ctx.recorder.event('body-wrap-evidence', { outcome: 'skip', repairs: walk.repairs, searched });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  { id: 'BODY-WRAP-EVIDENCE-SKIP', title: 'A work item that already has evidence skips the evidence node and goes straight to placement', run },
];
