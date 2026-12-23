import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, readLedger, type BatchGoalRow, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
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
    id: 'EMPTY-CELL-NO-EVIDENCE', version: '0.4.24', kind: 'implement', world: 'fleet', priority: 'P0',
    title: 'Empty work item', done: '', route: 'goal', why: '',
    status: 'verified', attempts: 0, at: NOW.toISOString(), triedHosts: [], goal: '',
  };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goal.id]: goal }, batches: {}, pregates: {} }));

  const launched: BatchGoalRow[][] = [];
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
  } as unknown as ConductorPorts;

  const deps: ConductorDeps = { dir, now: NOW, runId: 'sim-evidence-none', policy, ports };
  const placed = nodePlace(deps);
  const ledger = readLedger(deps);
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8');
  if (placed.outcome !== 'none' || launched.length !== 0 || Object.keys(ledger.batches).length !== 0) {
    return { ok: false, reason: 'empty goal used a seat when no evidence was found', diff: JSON.stringify({ placed, launchedCount: launched.length, batches: Object.keys(ledger.batches).length }) };
  }
  if (!events.includes('"kind":"body-wrap-evidence"') || !events.includes('"outcome":"none"')) {
    return { ok: false, reason: 'expected body-wrap-evidence none event', diff: events.slice(0, 400) };
  }

  // Also walk body-wrap graph: pick refuses -> 1 evidence node -> pick still refuses -> up, never reaching place.
  const rows: WrapRow[] = [];
  let placeCalled = false;
  const wrapPorts = {
    acts: ['evidence', 'body', 'retry'],
    goal: { id: 'EMPTY-1', title: 'Empty', goal: '' },
    evidence: {
      findFiles: () => [],
      findRecords: () => [],
    },
    step: async (name: string) => { if (name === 'place') placeCalled = true; return null; },
    repair: async () => null,
    record: (row: WrapRow) => rows.push(row),
  } as unknown as WrapPorts;
  const walk = await runBodyWrap(wrapPorts);
  if (walk.ok || placeCalled || walk.repairs !== 1 || walk.run.path.at(-1) !== 'up') {
    return { ok: false, reason: 'body-wrap should return to up after 1 evidence try without calling place', diff: JSON.stringify({ ok: walk.ok, placeCalled, repairs: walk.repairs, terminal: walk.run.path.at(-1), why: walk.why }) };
  }

  ctx.recorder.event('body-wrap-evidence', { outcome: 'none', launched: launched.length, placeCalled, repairs: walk.repairs });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  { id: 'BODY-WRAP-EVIDENCE-NONE', title: 'When evidence search finds nothing, the goal returns without using a seat', run },
];
