// WORKER-UNIFY-ONE-DOOR sim — 20 idle mixed workers · 30 ready cells (3 umbrella) through the ONE assignment door: distinct
// cells, no lost claims, brain order respected, hand pull · DSP wake · fleet spawn · mission all through one door ⊕ one ledger.
// Expected values are literals (never computed from the door's own tables).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CellWriterLease, LeaseStore } from '../nexus/cell-writer-lease.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { addItem, listChecklist, swapOwnerIf } from '../release-loop/checklist.js';
import { workNext, type BoardCell, type WorkNextDeps } from '../steward/space/work-next.js';
import {
  assignWork, assignmentsNow, claimCell, fleetDoor, loadAssignPolicy, missionDoor, offerable, orderWorkers, planAssignments,
  releaseStale, staleLeases, type AssignPolicy, type CensusView, type OfferCell,
} from './assign.js';
import { assignableOrder, parseCensusPolicy } from './census.js';
import type { WorkerProfile } from './profile.js';
import { createWorkerFleet, type FleetDriver } from './fleet.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { pullBeforeReadingMail } from '../ux-sim/sim-world/dsp/dsp-push-assign-vs-work-pull.js';

const NOW = Date.parse('2026-12-03T13:30:00.000Z');
const SILENCE = 45;
const V = '0.4.9';

function memStore(rows: CellWriterLease[] = []): LeaseStore & { rows: CellWriterLease[] } {
  return { rows, read: () => rows, append: (r) => { rows.push(r); } };
}

function policy(): AssignPolicy {
  const p = loadAssignPolicy();
  if (!p) throw new Error('graphs/policies/worker-fleet.yaml assign block unreadable');
  return p;
}

const BRAINS = {
  codex: { model: 'gpt-6.1-terra', family: 'codex', billing: 'subscription', pacedBy: 'active-pool' },
  claude: { model: 'claude:claude-sonnet-5-5', family: 'acp:claude', billing: 'subscription', pacedBy: 'own-window' },
  agy: { model: 'agy:gemini-4-hydrogen-high', family: 'acp:agy', billing: 'subscription', pacedBy: 'own-window' },
  grok: { model: 'grok-4.3', family: 'grok', billing: 'subscription', pacedBy: 'active-pool' },
  glm: { model: 'z-ai/glm-5.3', family: 'glm', billing: 'flat', pacedBy: 'active-pool' },
  gemini: { model: 'gemini-3.5-flash', family: 'gemini', billing: 'metered', pacedBy: 'active-pool' },
} as const;

function worker(id: string, brain: keyof typeof BRAINS, over: Partial<WorkerProfile> = {}): WorkerProfile {
  return { id, body: 'hand', seat: id, brain: BRAINS[brain], host: 'mbp', area: 'OP', state: 'idle', cell: null, heartbeatAt: NOW - 60_000, stalled: false, parent: null, ...over };
}

// 20 idle workers, listed deliberately out of brain order (the census order = idle longest first).
const MIXED: readonly WorkerProfile[] = [
  worker('HAND-G1', 'gemini'), worker('HAND-K1', 'grok'), worker('HAND-L1', 'glm'), worker('HAND-A1', 'agy'), worker('HAND-C1', 'claude'),
  worker('HAND-X1', 'codex'), worker('HAND-K2', 'grok'), worker('HAND-A2', 'agy'), worker('HAND-C2', 'claude'), worker('HAND-X2', 'codex'),
  worker('HAND-L2', 'glm'), worker('HAND-K3', 'grok'), worker('HAND-A3', 'agy'), worker('HAND-C3', 'claude'), worker('HAND-X3', 'codex'),
  worker('HAND-A4', 'agy'), worker('HAND-C4', 'claude'), worker('HAND-X4', 'codex'), worker('HAND-C5', 'claude'), worker('HAND-X5', 'codex'),
];

// 30 ready cells: 3 umbrella cells among them.
const CELLS: readonly OfferCell[] = Array.from({ length: 30 }, (_, i) => {
  const id = `SIM-CELL-${String(i + 1).padStart(2, '0')}`;
  return [2, 11, 20].includes(i) ? { id, version: V, dispatchKind: 'umbrella' } : { id, version: V };
});

test('subagent capacity is shared across a plan and existing lease', async () => {
  const sub1 = worker('SUB-1', 'codex', { body: 'subagent' });
  const sub2 = worker('SUB-2', 'codex', { body: 'subagent' });
  const mission = worker('JOB', 'codex', { body: 'mission' });
  const store = memStore();
  const census = () => ({ profiles: [sub1, sub2, mission], assignable: [sub1, sub2, mission], sourceErrors: [] });
  const plan = planAssignments({ workers: census().assignable, cells: CELLS.slice(0, 2), rows: [], nowMs: NOW, silenceMin: SILENCE, policy: policy() });
  expect(plan.pairs.map(p => p.worker.id)).toEqual(['SUB-1', 'JOB']);
  const deps = { policy: policy(), leases: store, silenceMin: SILENCE, now: () => NOW, census,
    backends: { wake: (w: WorkerProfile) => ({ ok: true as const, worker: w.id }) } };
  await assignWork({ target: { cell: CELLS[0]! }, door: 'door', via: 'wake', owner: 'DSP' }, deps);
  await assignWork({ target: { cell: CELLS[1]! }, door: 'door', via: 'wake', owner: 'DSP' }, deps);
  expect(assignmentsNow(store.read(), NOW, SILENCE).map(r => r.assignment?.worker)).toEqual(['SUB-1', 'JOB']);
});

describe('policy — the door reads worker-fleet.yaml', () => {
  test('family order is codex → claude → agy → grok · umbrella and decision are never offered · spawn brains per family', () => {
    const p = policy();
    expect(p.assignOrder).toEqual(['subscription', 'flat', 'metered']);
    expect(p.familyOrder).toEqual(['codex', 'acp:claude', 'acp:agy', 'grok']);
    expect(p.neverOffer).toEqual(['umbrella', 'decision']);
    expect(p.holderIdleMin).toBe(30);
    expect(p.goneGraceMin).toBe(5);
    expect(p.spawnBrains.map((b) => `${b.family}=${b.model}/${b.missionBackend}`)).toEqual([
      'codex=gpt-6.1-terra/codex', 'acp:claude=claude:claude-sonnet-5/claude', 'acp:agy=agy:gemini-3.1-pro-preview/agy', 'grok=grok-4.20/grok',
    ]);
  });
});

describe('sim — 20 idle mixed workers × 30 ready cells (3 umbrella)', () => {
  test('one plan: 20 distinct cells, umbrella never, brain order codex → claude → agy → grok → flat → metered', () => {
    const { pairs, refused } = planAssignments({ workers: MIXED, cells: CELLS, rows: [], nowMs: NOW, silenceMin: SILENCE, policy: policy() });
    expect(pairs.length).toBe(20);
    expect(new Set(pairs.map((p) => p.cell.id)).size).toBe(20);
    expect(pairs.some((p) => ['SIM-CELL-03', 'SIM-CELL-12', 'SIM-CELL-21'].includes(p.cell.id))).toBe(false);
    expect(refused.map((r) => `${r.cell}:${r.why}`)).toEqual(['SIM-CELL-03:never-offer', 'SIM-CELL-12:never-offer', 'SIM-CELL-21:never-offer']);
    expect(pairs.map((p) => p.worker.id)).toEqual([
      'HAND-X1', 'HAND-X2', 'HAND-X3', 'HAND-X4', 'HAND-X5',
      'HAND-C1', 'HAND-C2', 'HAND-C3', 'HAND-C4', 'HAND-C5',
      'HAND-A1', 'HAND-A2', 'HAND-A3', 'HAND-A4',
      'HAND-K1', 'HAND-K2', 'HAND-K3',
      'HAND-L1', 'HAND-L2',
      'HAND-G1',
    ]);
    // the first-ranked cell goes to the first codex worker, the 20th offerable to the metered one
    expect(pairs[0]!.cell.id).toBe('SIM-CELL-01');
    expect(pairs[19]!.cell.id).toBe('SIM-CELL-23');
  });

  test('the census order is the door order (one selection — census.assignableOrder delegates to orderWorkers)', () => {
    const cp = parseCensusPolicy('profile: { assign_order: [subscription, flat, metered] }\nassign: { family_order: [codex, "acp:claude", "acp:agy", grok] }\n').policy;
    const since = new Map<string, number>([['HAND-C2', 1], ['HAND-C1', 2], ['HAND-X2', 3], ['HAND-X1', 4]]);
    const order = assignableOrder([worker('HAND-C1', 'claude'), worker('HAND-C2', 'claude'), worker('HAND-X1', 'codex'), worker('HAND-X2', 'codex')], since, cp);
    expect(order.map((w) => w.id)).toEqual(['HAND-X2', 'HAND-X1', 'HAND-C2', 'HAND-C1']);
    expect(orderWorkers(order, { assignOrder: ['subscription'], familyOrder: [] }).map((w) => w.id)).toEqual(['HAND-X2', 'HAND-X1', 'HAND-C2', 'HAND-C1']);
  });

  test('all 20 through assignWork (DSP wake door): distinct cells, every row names worker · brain · host · door, no lost claim', async () => {
    const store = memStore();
    const woken: string[] = [];
    let idle = [...MIXED];
    const census = (): CensusView => ({ profiles: MIXED, assignable: idle, sourceErrors: [] });
    const results = [];
    for (const cell of CELLS) {
      const r = await assignWork({ target: { cell }, door: 'dsp-hand-turn', via: 'wake', owner: 'DSP' }, {
        policy: policy(), leases: store, silenceMin: SILENCE, now: () => NOW, census,
        backends: { wake: (w, t) => { woken.push(`${w.id}>${'cell' in t ? t.cell.id : ''}`); idle = idle.filter((x) => x.id !== w.id); return { ok: true, worker: w.id }; } },
      });
      results.push(r);
    }
    const ok = results.filter((r) => r.ok);
    expect(ok.length).toBe(20);
    expect(new Set(ok.map((r) => r.ok && r.cell)).size).toBe(20);
    expect(results.filter((r) => !r.ok && r.why === 'never-offer').length).toBe(3);
    expect(results.filter((r) => !r.ok && r.why === 'no-worker').length).toBe(7);
    expect(results.filter((r) => !r.ok && r.why === 'lease-held').length).toBe(0);
    expect(woken.slice(0, 3)).toEqual(['HAND-X1>SIM-CELL-01', 'HAND-X2>SIM-CELL-02', 'HAND-X3>SIM-CELL-04']);
    const live = assignmentsNow(store.rows, NOW, SILENCE);
    expect(live.length).toBe(20);
    expect(live.find((l) => l.cell === 'SIM-CELL-01')?.assignment).toEqual({ worker: 'HAND-X1', brain: 'gpt-6.1-terra', host: 'mbp', door: 'dsp-hand-turn' });
  });

  test('hand pull door (eln work next): 20 hands, 2 lease-held cells ranked first → 0 lost claims, 20 distinct claims', () => {
    const dir = mkdtempSync(join(tmpdir(), 'assign-door-'));
    setElanousConfigDir(dir);
    try {
      // the 12-03 pile: two cells held on the nexus lease by a hand the board does not show as owner
      for (const id of ['WF2G-EXECUTE', 'RLA-SUPERVISOR-ARG-GRAPH']) addItem(V, { id, title: id, priority: 'P0' });
      for (let i = 1; i <= 25; i++) addItem(V, { id: `PULL-${String(i).padStart(2, '0')}`, title: `pull cell ${i}`, priority: 'P1' });
      const store = memStore();
      for (const cell of ['WF2G-EXECUTE', 'RLA-SUPERVISOR-ARG-GRAPH']) {
        expect(claimCell(store, { cell: { id: cell, version: V }, seat: 'HAND-OLD', assignment: { worker: 'HAND-OLD', brain: null, host: 'gcp3', door: 'hand-pull' } },
          { nowMs: NOW - 5 * 60_000, silenceMin: SILENCE, policy: policy() }).ok).toBe(true);
      }
      const rows: Record<string, unknown>[] = [];
      const deps = (): WorkNextDeps => ({
        now: () => NOW, version: V,
        cells: () => listChecklist(V).items as readonly BoardCell[],
        scopeOf: () => 'OP', lastActiveMs: () => undefined,
        swap: (id, input) => swapOwnerIf(V, id, input),
        record: (row) => { rows.push(row); },
        leaseHeldBy: (cell, seat) => { const o = offerable({ id: cell.id, version: V }, { rows: store.read(), nowMs: NOW, silenceMin: SILENCE, policy: policy(), asker: seat }); return !o.ok && o.why === 'lease-held' ? o.holder : undefined; },
        noteLease: (cell, seat) => { const g = claimCell(store, { cell: { id: cell.id, version: V }, seat, assignment: { worker: seat, brain: null, host: 'mbp', door: 'hand-pull' } }, { nowMs: NOW, silenceMin: SILENCE, policy: policy() }); return g.ok ? { ok: true } : { ok: false, holder: g.why === 'lease-held' ? g.holder : 'never-offer' }; },
      });
      const claimed: string[] = [];
      for (let i = 1; i <= 20; i++) {
        const r = workNext(`HAND-${String(i).padStart(2, '0')}`, deps());
        expect(r.code).toBe(0);
        if (r.code === 0) claimed.push(r.cell.id);
      }
      expect(new Set(claimed).size).toBe(20);
      expect(claimed).not.toContain('WF2G-EXECUTE');
      expect(claimed).not.toContain('RLA-SUPERVISOR-ARG-GRAPH');
      expect(rows.filter((r) => r.outcome === 'lost').length).toBe(0);
      expect(rows.filter((r) => r.outcome === 'claimed').length).toBe(20);
      expect((rows[0] as { leaseHeldCount?: number }).leaseHeldCount).toBe(2);
      expect(assignmentsNow(store.rows, NOW, SILENCE).filter((l) => l.assignment?.door === 'hand-pull').length).toBe(22);
    } finally { resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
  }, 120_000); // 20 sequential pulls on a real sqlite checklist ledger
});

describe('one door · three backends', () => {
  const idleNone = (): CensusView => ({ profiles: [], assignable: [], sourceErrors: [] });

  test('no idle worker → fleet spawn on the first family brain · families narrow it · mission backend by brain', async () => {
    const store = memStore();
    const fleetCalls: string[] = [];
    const missionCalls: string[] = [];
    const backends = {
      fleet: (b: { model: string }) => { fleetCalls.push(b.model); return { ok: true as const, worker: `fleet-${fleetCalls.length}`, host: 'aws2' }; },
      mission: (b: { missionBackend: string }) => { missionCalls.push(b.missionBackend); return { ok: true as const, worker: `mission-sim-${missionCalls.length}` }; },
    };
    const d = { policy: policy(), leases: store, silenceMin: SILENCE, now: () => NOW, census: idleNone, backends };
    const a = await assignWork({ target: { cell: { id: 'F-1', version: V } }, door: 'fleet-spawn', owner: 'DSP' }, d);
    const b = await assignWork({ target: { cell: { id: 'F-2', version: V } }, door: 'fleet-spawn', owner: 'DSP', families: ['acp:claude'] }, d);
    const c = await assignWork({ target: { goal: 'write the brief', key: 'brief-1' }, door: 'mission', via: 'mission', owner: 'OP', families: ['acp:agy'] }, d);
    expect(fleetCalls).toEqual(['gpt-6.1-terra', 'claude:claude-sonnet-5']);
    expect(missionCalls).toEqual(['agy']);
    expect([a.ok && a.worker, b.ok && b.worker, c.ok && c.worker]).toEqual(['fleet-1', 'fleet-2', 'mission-sim-1']);
    const live = assignmentsNow(store.rows, NOW, SILENCE);
    expect(live.map((l) => `${l.cell}|${l.assignment?.worker}|${l.assignment?.brain}|${l.assignment?.host}|${l.assignment?.door}`)).toEqual([
      'F-1|fleet-1|gpt-6.1-terra|aws2|fleet-spawn',
      'F-2|fleet-2|claude:claude-sonnet-5|aws2|fleet-spawn',
      'goal:brief-1|mission-sim-1|agy:gemini-3.1-pro-preview|null|mission',
    ]);
  });

  test('a lease-held cell is never offered again: the backend is not called · umbrella refused · failed backend frees the cell', async () => {
    const store = memStore();
    let calls = 0;
    let fail = true;
    const d = { policy: policy(), leases: store, silenceMin: SILENCE, now: () => NOW, census: idleNone,
      backends: { fleet: () => { calls += 1; return fail ? { ok: false as const, detail: 'driver down' } : { ok: true as const, worker: 'fleet-ok' }; } } };
    const first = await assignWork({ target: { cell: { id: 'L-1', version: V } }, door: 'fleet-spawn', owner: 'DSP' }, d);
    expect(first.ok ? 'ok' : first.why).toBe('backend-failed');
    fail = false;
    const second = await assignWork({ target: { cell: { id: 'L-1', version: V } }, door: 'fleet-spawn', owner: 'DSP' }, d);
    expect(second.ok && second.worker).toBe('fleet-ok');
    const third = await assignWork({ target: { cell: { id: 'L-1', version: V } }, door: 'fleet-spawn', owner: 'GUARDIAN' }, d);
    expect(third.ok ? 'ok' : `${third.why}:${third.holder}`).toBe('lease-held:DSP');
    const umb = await assignWork({ target: { cell: { id: 'U-1', version: V, dispatchKind: 'umbrella' } }, door: 'door', owner: 'DSP' }, d);
    expect(umb.ok ? 'ok' : umb.why).toBe('never-offer');
    expect(calls).toBe(2);
  });

  test('fleet spawn goes through the door: brain picked when the runtime needs one · cell lease before the process · bound to the row', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'assign-fleet-'));
    try {
      const store = memStore();
      const reg = new WorkerRegistryStore(join(dir, 'reg.sqlite'));
      const argv: string[] = [];
      const driver: FleetDriver = {
        id: 'child-harness',
        spawn: async (req: { params?: Readonly<Record<string, unknown>> }) => { argv.push(String(req.params?.model)); return { ref: `ref-${argv.length}`, registryId: `child-${argv.length}`, adopt: false }; },
        observe: async () => ({ state: 'working' }), stop: async () => undefined, collect: async () => ({}),
      } as unknown as FleetDriver;
      const door = fleetDoor({ policy: policy(), store, silenceMin: SILENCE, now: () => NOW });
      const fleet = createWorkerFleet({ store: reg, drivers: [driver], door });
      const a = await fleet.spawn({ target: 'child-harness', owner: 'ELAN-1', goal: 'g', cellId: 'FL-1', params: { runtime: 'eln-model', families: ['acp:agy'] } });
      expect(a.ok).toBe(true);
      expect(argv).toEqual(['agy:gemini-3.1-pro-preview']);
      const b = await fleet.spawn({ target: 'child-harness', owner: 'ELAN-2', goal: 'g', cellId: 'FL-1', params: { runtime: 'eln-model' } });
      expect(b.ok ? 'ok' : b.refused).toBe('child-harness spawn: FL-1 is held by ELAN-1 (fleet-spawn · agy:gemini-3.1-pro-preview) since 2026-12-03T13:30:00.000Z');
      expect(argv.length).toBe(1);
      expect(assignmentsNow(store.rows, NOW, SILENCE).map((l) => `${l.cell}|${l.assignment?.worker}|${l.assignment?.door}`)).toEqual(['FL-1|child-1|fleet-spawn']);
      reg.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('a typed mission writes its row (worker mission-<branch> · brain by backend)', () => {
    const store = memStore();
    missionDoor({ policy: policy(), store, silenceMin: SILENCE, now: () => NOW }).note({ branch: 'feat-x', backend: 'claude', owner: 'OP', host: 'gcp1' });
    expect(assignmentsNow(store.rows, NOW, SILENCE).map((l) => `${l.cell}|${l.seat}|${l.assignment?.worker}|${l.assignment?.brain}|${l.assignment?.door}`))
      .toEqual(['goal:mission:feat-x|OP|mission-feat-x|claude:claude-sonnet-5|mission']);
  });
});

describe('stale leases — the door releases them before it offers', () => {
  const lease = (cell: string, seat: string, startedAt: string, assignment = true): CellWriterLease => ({
    cell, version: V, seat, worktree: '', head: 'unknown', startedAt, endedAt: null, lastReceiptAt: null, lastReceipt: null,
    ...(assignment ? { assignment: { worker: seat, brain: null, host: 'gcp3', door: 'hand-pull' } } : {}),
  });

  test('reaps only a confirmed dead local fleet-batch lease without assignment metadata', () => {
    const startedAt = new Date(NOW).toISOString();
    const rows = [
      lease('SUB-DEAD', 'FLEET-BATCH@LOCAL#101', startedAt, false),
      lease('SUB-LIVE', 'FLEET-BATCH@LOCAL#102', startedAt, false),
      lease('SUB-REMOTE', 'FLEET-BATCH@REMOTE#101', startedAt, false),
      lease('SUB-INVALID', 'FLEET-BATCH@LOCAL#0', startedAt, false),
      lease('OP-LEASE', 'OP', startedAt, false),
    ];
    const probe = { host: 'local', isGone: (pid: number) => pid === 101 };
    expect(staleLeases(rows, null, NOW, policy(), probe).map((s) => [s.lease.cell, s.why]))
      .toEqual([['SUB-DEAD', 'holder-gone']]);
  });

  test('gone holder · idle holder released · working holder and a coordinator row kept · a failed census read releases no gone holder', () => {
    const rows = [
      lease('S-GONE', 'HAND-DEAD', '2026-12-03T13:20:00.000Z'),
      lease('S-JUST-OPENED', 'fleet-9', '2026-12-03T13:28:00.000Z'),
      lease('S-NOPANE', 'HAND-NP', '2026-12-03T13:20:00.000Z'),
      lease('S-IDLE', 'HAND-IDLE', '2026-12-03T12:50:00.000Z'),
      lease('S-FRESH-IDLE', 'HAND-FRESH', '2026-12-03T13:10:00.000Z'),
      lease('S-WORK', 'HAND-WORK', '2026-12-03T12:50:00.000Z'),
      lease('S-COORD', 'OP', '2026-12-03T13:20:00.000Z', false),
    ];
    const profiles = [
      worker('HAND-NP', 'codex', { state: 'no-pane' }), worker('HAND-IDLE', 'claude'), worker('HAND-FRESH', 'agy'),
      worker('HAND-WORK', 'grok', { state: 'working', cell: 'S-WORK' }),
    ];
    const whole: CensusView = { profiles, assignable: [], sourceErrors: [] };
    expect(staleLeases(rows, whole, NOW, policy()).map((s) => `${s.lease.cell}:${s.why}`).sort())
      .toEqual(['S-GONE:holder-gone', 'S-IDLE:holder-idle', 'S-NOPANE:holder-gone']);
    const partial: CensusView = { ...whole, sourceErrors: ['liveHandPool: timeout'] };
    expect(staleLeases(rows, partial, NOW, policy()).map((s) => `${s.lease.cell}:${s.why}`)).toEqual(['S-IDLE:holder-idle']);
    const store = memStore([...rows]);
    expect(releaseStale(store, whole, NOW, policy()).length).toBe(3);
    expect(assignmentsNow(store.rows, NOW, SILENCE).map((l) => l.cell).sort()).toEqual(['S-COORD', 'S-FRESH-IDLE', 'S-JUST-OPENED', 'S-WORK']);
  });

  test('assignWork releases a dead holder\'s lease, then offers that cell', async () => {
    const store = memStore([lease('RE-1', 'HAND-DEAD', '2026-12-03T13:20:00.000Z')]);
    const r = await assignWork({ target: { cell: { id: 'RE-1', version: V } }, door: 'dsp-hand-turn', via: 'wake', owner: 'DSP' }, {
      policy: policy(), leases: store, silenceMin: SILENCE, now: () => NOW,
      census: () => ({ profiles: [worker('HAND-NEW', 'codex')], assignable: [worker('HAND-NEW', 'codex')], sourceErrors: [] }),
      backends: { wake: (w) => ({ ok: true, worker: w.id }) },
    });
    expect(r.ok && r.worker).toBe('HAND-NEW');
    expect(r.released.map((s) => `${s.lease.cell}:${s.lease.seat}:${s.why}`)).toEqual(['RE-1:HAND-DEAD:holder-gone']);
  });
});

afterEach(() => { resetElanousConfigDir(); });

test('a fresh DSP assignment wins the next pull before its mail is read', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsp-push-pull-'));
  try {
    expect(pullBeforeReadingMail(dir, NOW, 'fresh')).toEqual({ code: 0, cell: 'ASSIGNED', owned: ['ASSIGNED'] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
