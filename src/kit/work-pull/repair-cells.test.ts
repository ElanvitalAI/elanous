// LAND-REPAIR-HAND-POOL (0.4.19 P0 · OP 12-18 12:5x) — repair cells on the hand pool · the PR under repair is not a competing
// writer · a hand lease makes every other repair body yield. Real doors (workNext · workClaim · seatAssign · selectTargets ·
// liveRepair · the fleet conductor read and placement nodes) over the SHIPPED work-pull.yaml. No shadow mode. Expected values are literals.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { competingWriters, handLeaseWhy, isRepairTargetRef, loadPullPolicy, loadRepairYieldPolicy, openPrHolder, parseRepairYieldPolicy, repairLeaseWhy, repairTargetPr } from './index.js';
import { workNext, type BoardCell, type WorkNextDeps } from '../../steward/space/work-next.js';
import { workClaim } from '../stage-ledger/work-claim.js';
import { seatAssign, type SeatAssignDeps, type WriterRow } from '../../seat/seat-assign.js';
import type { ChecklistItem } from '../../release-loop/checklist.js';
import { cellWriterLeasePath, fileLeaseStore } from '../../nexus/cell-writer-lease.js';
import { selectTargets, loadRepairPolicy, type RepairPolicy } from '../smart-merge/repair-lane.js';
import { liveRepair } from '../../land-graph/train/live.js';
import { nodePlace, nodeRead, readLedger, type ConductorPorts, loadFleetConductorPolicy } from '../fleet-conductor/graph-nodes.js';
import { loadCellBusyPolicy } from '../cell-busy/index.js';

import { setElanousConfigDir, resetElanousConfigDir } from '../../elanous-config-dir.js';
import { addItem, listChecklist } from '../../release-loop/checklist.js';
import { liveWorkNextDeps } from '../../steward/space/work-next-cli.js';
import { liveCellLeases } from '../cell-busy/leases-live.js';
import { simCellContract } from '../../ux-sim/sim-world/fleet/cell-contract.js';
import { repairRun } from '../../land-graph/repair-run.js';

const RC = loadRepairYieldPolicy()!;
const NOW = Date.parse('2026-12-18T03:50:00.000Z');

describe('shipped policy', () => {
  test('LAND-REPAIR-* is on the hand pool · *-MAIL-* stays off · the prefix is read from work-pull.yaml', () => {
    expect(loadPullPolicy().ownership!.offPoolLanes).toEqual(['*-MAIL-*']);
    expect(RC).toEqual({ prefix: 'LAND-REPAIR-', fleetSeats: ['fleet-batch@*'] });
    expect(repairTargetPr('LAND-REPAIR-47849', RC)).toBe(47849);
    expect(repairTargetPr('land-repair-47849', RC)).toBe(47849);
    expect(repairTargetPr('LAND-REPAIR-47849-2', RC)).toBeNull();
    expect(repairTargetPr('CODE-1', RC)).toBeNull();
    expect(repairTargetPr('LAND-REPAIR-1', undefined)).toBeNull();
    expect(isRepairTargetRef('LAND-REPAIR-47849', '#47849', RC)).toBe(true);
    expect(isRepairTargetRef('LAND-REPAIR-47849', '#47566', RC)).toBe(false);
    expect(() => parseRepairYieldPolicy('land', {})).toThrow('cell.id_prefix');
    expect(() => parseRepairYieldPolicy('LAND-REPAIR-', { fleet_seats: 'x' })).toThrow('repair_cells.fleet_seats');
  });
});

describe('(a) a LAND-REPAIR cell is claimable by a hand pull', () => {
  test('the open-PR hold ignores the PR under repair · another PR naming the cell still holds it', () => {
    const p = loadPullPolicy();
    const pr = (number: number, author: string) => ({ number, title: `[${author}] LAND-REPAIR-47849 — fix`, branch: `${author.toLowerCase()}/x`, updatedAt: new Date(NOW - 60_000).toISOString(), author });
    expect(openPrHolder('LAND-REPAIR-47849', 'HAND-07', [pr(47849, 'TC')], NOW, p)).toBeUndefined();
    expect(openPrHolder('LAND-REPAIR-47849', 'HAND-07', [pr(47901, 'HAND-02')], NOW, p)).toEqual({ holder: 'HAND-02', signal: 'open-pr', ref: '#47901' });
  });
});

describe('(b) seat assign: the PR under repair is not a competing writer · another live PR on the paths refuses', () => {
  const CELL: ChecklistItem = { id: 'LAND-REPAIR-47849', title: '대상 경로: src/seat/seat-assign.ts · src/kit/work-pull/index.ts', status: 'yellow', priority: 'P0',
    doneCriterion: 'PR #47849 lands', updatedAt: '2026-12-18T03:00:00.000Z', updatedBy: 'LAND-STEWARD' };
  const w = (ref: string, branch: string): WriterRow => ({ kind: 'pr', ref, title: 'fix', updatedAt: '2026-12-18T03:40:00.000Z', branch, paths: ['src/seat/seat-assign.ts'] });
  const harness = (writers: WriterRow[], repairCells = true) => {
    const assigned: unknown[] = [];
    const deps: SeatAssignDeps = {
      now: () => new Date(NOW),
      coordinators: () => ({ hq: 'OP', spaces: ['TC', 'UX'] }),
      federationSeats: () => new Set(['OP', 'TC', 'UX', 'HAND-07', 'HAND-02']),
      findCell: (id) => id === CELL.id ? { version: '0.4.19', item: CELL } : undefined,
      writers: () => writers,
      ...(repairCells ? { repairCells: () => RC } : {}),
      assign: (version, id, seat) => { assigned.push([version, id, seat]); return { from: null, outcome: 'assigned' }; },
      post: () => ({ id: 1 }),
      wake: async () => ({ result: 'injected' }),
      pool: () => ({ hosts: [], scope: 'test', source: 'code-default' }),
    };
    return { deps, assigned };
  };
  test('only #47849 (its own PR, unattributed) writes the paths → assigned', async () => {
    const h = harness([w('#47849', 'fleet/proposal-47849-abc')]);
    const r = await seatAssign({ seat: 'HAND-07', cellId: 'LAND-REPAIR-47849', actor: 'OP' }, h.deps);
    expect(r.ok).toBe(true);
    expect(h.assigned).toEqual([['0.4.19', 'LAND-REPAIR-47849', 'HAND-07']]);
  });
  test('#47849 ⊕ another live PR #47566 → live-writer names #47566 only', async () => {
    const h = harness([w('#47849', 'x/target'), w('#47566', 'hand-02/other')]);
    const r = await seatAssign({ seat: 'HAND-07', cellId: 'LAND-REPAIR-47849', actor: 'OP' }, h.deps);
    expect(r).toMatchObject({ ok: false, code: 'live-writer', reason: "seat assign: another live writer holds LAND-REPAIR-47849's paths — HAND-02 #47566 (hand-02/other)" });
    expect(h.assigned).toEqual([]);
  });
  test('no repair policy = the pre-policy rule (its own PR still refuses)', async () => {
    const r = await seatAssign({ seat: 'HAND-07', cellId: 'LAND-REPAIR-47849', actor: 'OP' }, harness([w('#47849', 'x/target')], false).deps);
    expect(r).toMatchObject({ ok: false, code: 'live-writer' });
  });
  test('competingWriters is the one rule', () => {
    const rows = [{ live: true, ref: '#47849' }, { live: true, ref: '#47566' }, { live: false, ref: '#1' }, { live: true, ref: '#2', seat: 'HAND-07' }];
    expect(competingWriters(rows, 'HAND-07', 'LAND-REPAIR-47849', RC).map((x) => x.ref)).toEqual(['#47566']);
    expect(competingWriters(rows, 'HAND-07', 'CODE-1', RC).map((x) => x.ref)).toEqual(['#47849', '#47566']);
  });
});

describe('(c) a hand lease on LAND-REPAIR-<N> makes the repair lane · train smart-merge · fleet proposal skip #N', () => {
  test('labels: hand-lease for a hand · fleet-claimed for the fleet batch', () => {
    expect(repairLeaseWhy('HAND-07', RC)).toBe('hand-lease HAND-07');
    expect(repairLeaseWhy('fleet-batch@msb1#123', RC)).toBe('fleet-claimed FLEET-BATCH@MSB1#123');
    expect(repairLeaseWhy('HAND-07', undefined)).toBe('fleet-claimed HAND-07');
    expect(handLeaseWhy('LAND-REPAIR-1', { seat: 'hand-07' }, RC)).toBe('hand-lease HAND-07');
    expect(handLeaseWhy('LAND-REPAIR-1', { seat: 'FLEET-BATCH@msb1#9' }, RC)).toBeNull();
    expect(handLeaseWhy('CODE-1', { seat: 'HAND-07' }, RC)).toBeNull();
  });

  const id = 'LAND-REPAIR-47849';
  const seat = 'HAND-07';
  const version = '9.9.9';
  function claimDeps(): WorkNextDeps {
    const { swap, setWriter, noteLease, reserveRepair } = liveWorkNextDeps(seat, { version });
    return {
      version, now: Date.now, cells: () => listChecklist(version).items as BoardCell[],
      scopeOf: () => 'TC', lastActiveMs: () => undefined, isCoordinator: s => ['OP', 'TC'].includes(s),
      policy: () => loadPullPolicy(), swap, setWriter, noteLease, reserveRepair,
    };
  }
  async function isolated(run: (root: string, claim: () => number) => Promise<void>, owner?: string) {
    const root = mkdtempSync(join(tmpdir(), 'lrhp-'));
    setElanousConfigDir(root);
    try {
      addItem(version, { id, title: 'repair #47849', priority: 'P0', doneCriterion: 'lands', owner });
      await run(root, () => workClaim(seat, id, claimDeps()).code);
    } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
  }

  test('work next still excludes mail from the hand pool', () => isolated(async () => {
    addItem(version, { id: 'TC-MAIL-1', owner: 'TC', title: 'mail', priority: 'P0', doneCriterion: 'sent' });
    const deps = claimDeps();
    expect(workNext(seat, { ...deps, cells: () => deps.cells().filter(c => c.id === 'TC-MAIL-1') }, { handPull: true }).code).toBe(3);
  }));

  for (const owner of [undefined, 'OP']) test('work next writes the checklist and lease, owner=' + owner, () => isolated(async root => {
    expect(workNext(seat, claimDeps(), { handPull: true })).toMatchObject({ code: 0, cell: { id } });
    const item = listChecklist(version).items.find(x => x.id === id)!;
    expect(item.owner).toBe(owner ?? seat);
    if (owner) expect(item.writer?.seat).toBe(seat);
    expect(fileLeaseStore(cellWriterLeasePath(root)).read()).toMatchObject([{ cell: id, version, seat, endedAt: null }]);
  }, owner));

  function conductor(root: string, onLaunch: () => void) {
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const policy = loadFleetConductorPolicy();
    const now = new Date();
    const item = { id, title: 'repair #47849', priority: 'P0', status: 'yellow', doneCriterion: 'lands', contract: simCellContract(id) };
    const no = (): never => { throw new Error('unexpected port'); };
    const launches: (number | null)[] = [];
    const ports: ConductorPorts = {
      boards: () => ['9.9.10'], boardList: () => [item], throughput: () => ({ lands: 0, target: 30 }),
      boardSet: no, brain: no, readBatch: no, pregateStart: no, pregatePoll: no, prReady: no, mail: no,
      cellLeases: () => liveCellLeases(root), hosts: () => ['fixture'], preemptible: () => false,
      accountPin: () => ({ account: null, why: 'sim' }), missionAvailable: () => ({ door: 'native', why: 'sim' }),
      prView: () => ({ state: 'OPEN', isDraft: false, head: 'a'.repeat(40), branch: 'owner/topic', title: item.title, labels: [] }),
      launch: () => { launches.push(null); return { ok: false, detail: 'unexpected capsule' }; },
      launchMission: (_h, _b, _text, _l, _pr, guard) => { launches.push(guard?.pr ?? null); onLaunch(); return { ok: true, id: 'sim' }; },
    };
    const d = { dir, policy, now, ports, runId: 'sim', cellBusy: loadCellBusyPolicy() };
    const verify = (goalVersion = '9.9.10') => {
      const goal = { ...item, version: goalVersion, kind: 'land-repair', world: 'land', route: 'goal', done: 'lands', why: '',
        status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [], goal: policy.templates['land-repair']!.replaceAll('{{id}}', id) };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {} }));
      writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: d.runId, paths: { local: { 'land-repair': 'mission' }, spot: {} }, limited: {} }));
    };
    return { d, launches, verify };
  }

  test('real claim → nexus → lane, train and both conductor nodes on another board', () => isolated(async (root, claim) => {
    expect(claim()).toBe(0);
    expect(fileLeaseStore(cellWriterLeasePath(root)).read()).toMatchObject([{ cell: id, version, seat, endedAt: null }]);
    const NOW = Date.now();
    const P: RepairPolicy = { refusalsMin: 1, refusalsMinByClass: {}, windowH: 2, staleBehind: 300, perTickMax: 3, maxFailures: 3, takeMain: [], mainDeletionWins: [], mainWinsKeys: {}, generators: [], fix: [], reworkOwnerFallback: 'DSP', parallel: 2, focusedRoute: 'test-run', landWaitAlarmPerCap: 3 };
    const refused = (pr: number) => ({ at: new Date(NOW - 5 * 60_000).toISOString(), pr, head: `h${pr}`, event: 'refused', cls: 'merge-conflict' });
    const r = selectTargets({ prs: [47849, 47850].map((n) => ({ number: n, head: `h${n}`, branch: `b${n}` })), policy: P, nowMs: NOW,
      landRows: [refused(47849), refused(47850)], triage: [], repairRows: [], behind: () => 0, stateRoot: root, leaseSilenceMin: 60 });
    expect(r.targets.map((t) => t.pr)).toEqual([47850]);
    expect(r.fleetClaimed).toEqual([{ pr: 47849, head: 'h47849', seat: 'HAND-07', why: 'hand-lease HAND-07' }]);
    const spawned: number[] = [];
    const repair = liveRepair(1_000, { stateRoot: root, leaseSilenceMin: 60, nowMs: () => NOW, spawnRepair: async (pr) => { spawned.push(pr); return { rc: 0, out: '{}' }; } });
    expect(await repair({ pr: 47849, head: 'h47849' })).toEqual({ outcome: 'skipped', detail: 'hand-lease HAND-07' });
    expect(spawned).toEqual([]);
    const { d, launches, verify } = conductor(root, () => {});
    expect((await nodeRead(d)).outcome).toBe('none');
    expect(JSON.parse(readFileSync(join(d.dir, 'candidates.json'), 'utf8')).candidates).toEqual([]);
    verify();
    nodePlace(d);
    expect(readLedger(d).goals[id]).toBeUndefined();
    expect(launches).toEqual([]);
  }));

  test('read drops a previously verified repair even when its original board is outside the walk', () => isolated(async (root, claim) => {
    const { d, launches, verify } = conductor(root, () => {});
    verify('9.9.8');
    expect(claim()).toBe(0);
    await nodeRead(d);
    expect(readLedger(d).goals[id]).toBeUndefined();
    expect(launches).toEqual([]);
  }));

  test('claim during PR inspection invalidates the earlier placement snapshot', () => isolated(async (root, claim) => {
    const { d, launches, verify } = conductor(root, () => {});
    verify();
    const view = d.ports.prView;
    const codes: number[] = [];
    nodePlace({ ...d, ports: { ...d.ports, prView: (...args) => { codes.push(claim()); return view(...args); } } });
    expect(codes).toEqual([0]);
    expect(launches).toEqual([]);
    expect(readLedger(d).goals[id]).toBeUndefined();
  }));

  for (const first of ['hand', 'capsule', 'refusal', 'timeout']) test('capsule placement · ' + first, () => isolated(async (root, claim) => {
    const { d, verify } = conductor(root, () => {});
    verify();
    const ledger = join(d.dir, 'ledger.json');
    const codes: number[] = [];
    let atDispatch: string | undefined;
    nodePlace({ ...d, ports: { ...d.ports, launchMission: undefined, prView: (...args) => {
      if (first === 'hand') codes.push(claim());
      return { ...d.ports.prView(...args)!, branch: 'fleet/repair' };
    }, launch: () => {
      atDispatch = readFileSync(ledger, 'utf8');
      codes.push(claim());
      if (first === 'timeout') throw new Error('dispatch reply timed out');
      return first === 'refusal' ? { ok: false, detail: 'spawn failed', notStarted: true } : { ok: true, detail: 'started' };
    } } });
    if (first === 'hand') {
      expect(codes).toEqual([0]);
      expect(atDispatch).toBeUndefined();
      return;
    }
    expect(codes).toEqual([3]);
    if (first === 'refusal') {
      expect(Object.values(readLedger(d).batches).map(b => b.state)).toEqual(['refused']);
      expect(claim()).toBe(0);
      return;
    }
    // Replay only the bytes durable at dispatch, after SQLite has released the process lock.
    if (first === 'capsule') writeFileSync(ledger, atDispatch!);
    expect(claim()).toBe(3);
    expect(Object.values(readLedger(d).batches)).toMatchObject([{ executionPath: 'capsule', state: 'placed', goals: [id] }]);
  }));

  test('proposal wins before claim and stays reserved after dispatch', () => isolated(async (root, claim) => {
    const codes: number[] = [];
    const { d, launches, verify } = conductor(root, () => codes.push(claim()));
    expect((await nodeRead(d)).candidates).toEqual([id + '@9.9.10']);
    verify();
    let reads = 0;
    nodePlace({ ...d, ports: { ...d.ports, cellLeases: () => {
      if (++reads === 2) codes.push(claim()); // inside the lock, before the placed row
      return liveCellLeases(root);
    } } });
    expect(launches).toEqual([47849]);
    expect(codes).toEqual([3, 3]);
    expect(claim()).toBe(3);
    expect(listChecklist(version).items[0]?.owner).toBeFalsy();
  }));

  test('a failed proposal leaves a refused batch and releases the PR', () => isolated(async (root, claim) => {
    const { d, verify } = conductor(root, () => {});
    verify();
    nodePlace({ ...d, ports: { ...d.ports, launchMission: () => ({ ok: false, detail: 'spawn failed', notStarted: true }) } });
    expect(Object.values(readLedger(d).batches).map(b => b.state)).toEqual(['refused']);
    expect(claim()).toBe(0);
  }));

  test('train holds the reservation until the child settles', () => isolated(async (root, claim) => {
    const codes: number[] = [];
    const repair = liveRepair(1000, { stateRoot: root, spawnRepair: async () => {
      codes.push(claim()); return { rc: 0, out: '{}' };
    } });
    await repair({ pr: 47849, head: 'h' });
    expect(codes).toEqual([3]);
    expect(claim()).toBe(0);
  }));

  for (const first of ['hand', 'lane']) test(first + ' wins after selection', () => isolated(async (root, claim) => {
    const calls: number[] = [];
    const codes: number[] = [];
    const policy = loadRepairPolicy()!;
    const result = await repairRun({ stateRoot: root, now: new Date(), incident: null, policy, post: () => {},
      prs: [{ number: 47849, head: 'h', base: 'main', headRef: 'owner/topic', draft: false, state: 'OPEN', title: id, author: 'owner', files: [] }],
      behind: () => { if (first === 'hand') codes.push(claim()); return policy.staleBehind; },
      repair: t => { calls.push(t.pr); codes.push(claim()); return { ...t, result: 'up-to-date', why: 'sim' }; },
    });
    expect(result.targets.map(t => t.pr)).toEqual([47849]);
    expect(calls).toEqual(first === 'hand' ? [] : [47849]);
    expect(codes).toEqual(first === 'hand' ? [0] : [3]);
  }));
});
