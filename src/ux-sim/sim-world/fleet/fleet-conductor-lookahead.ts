// Done-when: The conductor reads the release line (working board ⊕ the next boards), not a fixed list — an empty working board still places goals from the next boards, P0 across every board before any P1, and each goal keeps the board it came from.
// Done-when: The default goal is «implement the cell to its done-when with a sim scene as evidence»; sim-scene stays one kind among others.
// Done-when: A cell held by a fresh hand claim, owned by a hand or a Claude-OP-dedicated seat, of a non-code dispatch kind or blocked is never a goal — read from the cell's own fields.
// Done-when: Goals per tick follow the target: under the hourly land target the deficit is written (up to free hosts × batch size) and placed as several batches; at target one batch still goes out.
//
// 12-04 17:45 대표 «알아서 미래 판들을 보고 땡겨오는 로직으로는 왜 안 되나요» (FLEET-LOOKAHEAD-BOARDS · P0). The scene drives the REAL node
// bodies (src/kit/fleet-conductor/graph-nodes.ts) and the shipped policy with fake ports (release line · boards · throughput ·
// hosts · launch). Every expectation is a literal.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, nodeRead, nodeRoute, nodeVerify, nodeWrite, readLedger, type BatchGoalRow, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { goalsWanted, ineligibleWhy, type BoardItem } from '../../../kit/fleet-conductor/index.js';
import type { SimWorldScenario } from '../types.js';
import { simCellContract } from './cell-contract.js';

const NOW = new Date('2026-12-04T09:00:00.000Z');
const ago = (min: number): string => new Date(NOW.getTime() - min * 60_000).toISOString();
const cell = (id: string, priority: string, extra: Partial<BoardItem> = {}): BoardItem => ({ id, title: `${id} title`, status: 'yellow', priority, doneCriterion: `${id} works`, owner: 'TC', dispatchKind: 'code', contract: simCellContract(id), ...extra });

function ports(boards: Record<string, BoardItem[]>, hosts: string[], tp: { lands: number | null; target: number | null }, launches: Array<{ host: string; ids: string[] }>): ConductorPorts {
  return {
    boards: () => Object.keys(boards), throughput: () => tp, boardList: (v) => (boards[v] ?? []).map(x => ({ ...x })), boardSet: () => true,
    brain: async () => null, hosts: (purpose) => (purpose === 'ta-launch' ? hosts : []), accountPin: () => ({ account: null, why: 'sim' }),
    launch: (host: string, _b: string, goals: readonly BatchGoalRow[]) => { launches.push({ host, ids: goals.map(g => g.id) }); return { ok: true, detail: 'launched' }; },
    readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false,
  };
}

async function tick(d: ConductorDeps): Promise<string> {
  const r = await nodeRead(d); nodeRoute(d); await nodeWrite(d); nodeVerify(d); nodePlace(d);
  return r.outcome;
}

export interface LookaheadSceneResult {
  readonly lookahead: { outcome: string; placed: Array<[string, string]>; goalHead: string };
  readonly eligible: Record<string, string | null>;
  readonly under: { batches: number[]; hosts: string[] };
  readonly atTarget: { batches: number[] };
  readonly wanted: Array<{ want: number; room: number; deficit: number | null }>;
}

export async function runLookaheadScene(root: string): Promise<LookaheadSceneResult> {
  const policy = loadFleetConductorPolicy();
  // ① working board has nothing to take · the next boards do (P0 on the farther board before the P1 on the nearer one)
  const launches1: Array<{ host: string; ids: string[] }> = [];
  const d1: ConductorDeps = { now: NOW, dir: join(root, 'lookahead'), runId: 'r1', policy, ports: ports({
    '0.4.5': [{ id: 'DONE-ONE', status: 'green', priority: 'P0' }, cell('HELD-ONE', 'P0', { writer: { seat: 'HAND-33', at: ago(20) } })],
    '0.4.6': [cell('NEXT-P1', 'P1'), cell('NEXT-P0', 'P0')],
    '0.4.7': [cell('LATER-P0', 'P0')],
  }, ['hand-a'], { lands: null, target: null }, launches1) };
  mkdirSync(d1.dir, { recursive: true });
  const o1 = await tick(d1);
  const l1 = readLedger(d1);
  const lookahead = { outcome: o1, placed: (launches1[0]?.ids ?? []).map(id => [id, l1.goals[id]?.version ?? ''] as [string, string]),
    goalHead: (l1.goals['NEXT-P0']?.goal ?? '').split('\n')[0] ?? '' };

  // ② eligibility from the cell's own fields
  const e = (x: BoardItem): string | null => ineligibleWhy(x, policy, NOW.getTime());
  const eligible = {
    freshClaim: e(cell('A', 'P0', { writer: { seat: 'HAND-33', at: ago(20) } })),
    staleClaim: e(cell('B', 'P0', { writer: { seat: 'HAND-33', at: ago(600) } })),
    handOwner: e(cell('C', 'P0', { owner: 'HAND-AGY-4' })),
    claudeOp: e(cell('D', 'P0', { owner: 'OP/claude' })),
    decision: e(cell('E', 'P0', { dispatchKind: 'decision' })),
    unsetKind: e(cell('F', 'P0', { dispatchKind: null })),
    blocked: e(cell('G', 'P0', { disposition: 'block' })),
    coordinator: e(cell('H', 'P0', { owner: 'OP' })),
  };

  // ③ under target (5 of 20 an hour) on three free hosts → the deficit (15) is written and placed as 6 · 6 · 3
  const many = Array.from({ length: 20 }, (_, i) => cell(`CELL-${String(i).padStart(2, '0')}`, 'P0'));
  const launches3: Array<{ host: string; ids: string[] }> = [];
  const d3: ConductorDeps = { now: NOW, dir: join(root, 'under'), runId: 'r3', policy, ports: ports({ '0.4.5': many }, ['hand-a', 'hand-b', 'hand-c'], { lands: 5, target: 20 }, launches3) };
  mkdirSync(d3.dir, { recursive: true });
  await tick(d3);
  const under = { batches: launches3.map(x => x.ids.length), hosts: launches3.map(x => x.host) };

  // ④ over target (25 of 20) → the free room is still filled (the target is a floor, it never slows the fleet)
  const launches4: Array<{ host: string; ids: string[] }> = [];
  const d4: ConductorDeps = { now: NOW, dir: join(root, 'at'), runId: 'r4', policy, ports: ports({ '0.4.5': many }, ['hand-a', 'hand-b', 'hand-c'], { lands: 25, target: 20 }, launches4) };
  mkdirSync(d4.dir, { recursive: true });
  await tick(d4);

  const wanted = [
    goalsWanted({ hostSlots: [6, 6, 6], queued: 0, landsLastHour: 5, landTarget: 20 }, policy),
    goalsWanted({ hostSlots: [6, 6, 6], queued: 0, landsLastHour: 25, landTarget: 20 }, policy),
    goalsWanted({ hostSlots: [6, 6, 6], queued: 4, landsLastHour: null, landTarget: 20 }, policy),
    goalsWanted({ hostSlots: [], queued: 0, landsLastHour: 0, landTarget: 20 }, policy),
  ];
  return { lookahead, eligible, under, atTarget: { batches: launches4.map(x => x.ids.length) }, wanted };
}

const eq = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-LOOKAHEAD-BOARDS',
  title: 'The fleet conductor pulls implement goals from the release line (working ⊕ next boards), by cell fields, sized to the land target',
  async run(ctx) {
    ctx.recorder.step('lookahead');
    const r = await runLookaheadScene(ctx.universeRoot);
    const checks = [
      { ok: r.lookahead.outcome === 'candidates' && eq(r.lookahead.placed, [['NEXT-P0', '0.4.6'], ['LATER-P0', '0.4.7'], ['NEXT-P1', '0.4.6']]), reason: 'an empty working board did not pull P0-first goals from the next boards with their board recorded' },
      { ok: r.lookahead.goalHead === 'NEXT-P0 — implement board cell NEXT-P0 (0.4.6 · P0) to its done-when, with a SimKit sim scene as the evidence.', reason: 'the default goal is not «implement to done-when»' },
      { ok: eq(r.eligible, { freshClaim: 'claimed by HAND-33', staleClaim: null, handOwner: 'owner HAND-AGY-4', claudeOp: 'owner OP/claude', decision: 'dispatch kind decision', unsetKind: null, blocked: 'disposition block', coordinator: null }), reason: 'eligibility did not follow the cell fields' },
      { ok: eq(r.under, { batches: [6, 6, 6], hosts: ['hand-a', 'hand-b', 'hand-c'] }), reason: 'under target the room was not filled across the free hosts' },
      { ok: eq(r.atTarget.batches, [6, 6, 6]), reason: 'over target the conductor left free slots empty' },
      { ok: eq(r.wanted, [{ want: 18, room: 18, deficit: 15 }, { want: 18, room: 18, deficit: 0 }, { want: 14, room: 14, deficit: null }, { want: 0, room: 0, deficit: 20 }]), reason: 'goals per tick did not follow the room' },
    ];
    for (const check of checks) ctx.recorder.event('conductor.check', check);
    const failed = checks.find(c => !c.ok);
    return failed ? { ok: false, diff: `${failed.reason} — ${JSON.stringify(r).slice(0, 900)}`, reason: failed.reason } : { ok: true };
  },
}];
