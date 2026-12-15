// GOAL-CELL-CLAIM-BLOCKS-FLEET-PICK-PROOF (0.4.16 P1 · Claude OP 12-15 12:1x · Atelier supervisor 5).
// 12-15: `eln release checklist claim <ID> --by OP` on cells OP already owned (ATELIER-PANEL-BG-SUBSCRIPTION · ATELIER-APP-CODEX-CONNECT)
// printed «✅ 주인 OP» and wrote no row — no claim row (the claim ledger the fleet reads) and no writer lease — so fleet capsules built
// the same cells next to the hands (#46603 next to #46599 · #46585 next to #46588).
// The scene runs the REAL claim door (claimItem over an isolated checklist store ⊕ the instance's writer-lease ledger), the REAL fleet
// conductor read node (nodeRead · cellBusyFacts with the real liveCellLeases port) and a hand's REAL `work next` (liveBusyOf):
//   C1 / U1  OP claims a cell it already owns → one claim row (by OP · to OP) ⊕ one lease row (seat OP · receipt «checklist claim»).
//   C2 / U1  the conductor's candidates skip that cell («claimed by OP …») and a cell a hand holds by lease alone («leased by
//            HAND-12 …») · the skip row names both · an unclaimed cell is picked · a hand's `work next` skips them the same way.
//   E1       a lease past the ledger's silence window no longer holds its cell · a cell whose only PR is closed is picked · a cell
//            with no owner and no claim is picked (fleet self-supply keeps working).
//   r1 ②     (#46614 r1) a lease of the same cell id on another board never holds this board's cell (keyed by board · cell) ·
//            (r2) one cell id on both boards with a different hand's lease on each: the conductor's read and a hand's `work next`
//            on each board name only that board's lease (HAND-A on 9.9.16 · HAND-B on 9.9.17).
//   r1 ①     (#46614 r1) a lease row that cannot be written is the claim's error (the claim row stands) · the same claim again,
//            once the ledger is writable, records the lease · edge: a claim of a cell another seat holds by lease keeps that lease
//            and names it (outcome held).
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, claimItem, listChecklist } from '../../../release-loop/checklist.js';
import { loadFleetConductorPolicy, nodeRead, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { BoardItem } from '../../../kit/fleet-conductor/index.js';
import { claimsFromHistory, loadCellBusyPolicy, type ClaimHistoryRow, type OpenPrLike } from '../../../kit/cell-busy/index.js';
import { liveCellLeases } from '../../../kit/cell-busy/leases-live.js';
import { liveBusyOf } from '../../../kit/cell-busy/live.js';
import { cellWriterLeasePath, writerLeaseSilenceMin } from '../../../nexus/cell-writer-lease.js';
import type { WorkNextContext } from '../../../kit/work-pull/board-walk-live.js';
import { workNext, type BoardCell } from '../../../steward/space/work-next.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const V = '9.9.16';
/** OP already owns it and claims it again (the 12-15 shape) */
const OWNED = 'SIM-OP-OWNED-CLAIMED';
/** OP coordinates it and a hand pulled it as writer — held by that lease only (no claim row) */
const LEASED = 'SIM-HAND-LEASED';
/** a lease past the silence window */
const STALE = 'SIM-LEASE-EXPIRED';
/** its only PR was closed */
const CLOSED = 'SIM-PR-CLOSED';
/** no owner · no claim */
const FREE = 'SIM-FREE-UNOWNED';
/** #46614 r1 core 2: a lease of the same cell id on ANOTHER board — never this board's lease */
const CROSS = 'SIM-OTHER-BOARD-LEASE';
const V_OTHER = '9.9.17';
/** #46614 r2 core 2: the same cell id on both boards · a different hand's lease on each */
const TWO = 'SIM-TWO-BOARDS';
/** #46614 r1 core 1: the claim whose lease row cannot be written (then the same claim again) */
const WRITEFAIL = 'SIM-LEASE-WRITE-FAILS';

export async function claimScene(root: string) {
  const before = getElanousConfigDirOverride(); const beforeSource = getElanousConfigDirOverrideSource();
  const track = process.env.ELANOUS_TRACK;
  setElanousConfigDir(root);
  process.env.ELANOUS_TRACK = 'OP';
  try {
    for (const id of [OWNED, LEASED, STALE, CLOSED, FREE, CROSS, WRITEFAIL]) {
      addItem(V, { id, title: `${id} title`, ...(id === FREE ? {} : { owner: 'OP' }), priority: id === OWNED || id === LEASED ? 'P0' : 'P1',
        dispatchKind: 'code', doneCriterion: `${id} works`, contract: simCellContract(id) });
    }
    const leases = cellWriterLeasePath(root);
    mkdirSync(join(root, 'nexus'), { recursive: true });
    const now = Date.now();
    const silence = writerLeaseSilenceMin();
    const row = (cell: string, seat: string, minAgo: number, version = V) => appendFileSync(leases, `${JSON.stringify({ cell, version, seat, worktree: `/sim/${seat}`, head: 'unknown',
      startedAt: new Date(now - minAgo * 60_000).toISOString(), endedAt: null, lastReceiptAt: null, lastReceipt: null })}\n`);
    row(LEASED, 'HAND-12', 5);
    row(STALE, 'HAND-09', silence + 15);
    row(CROSS, 'HAND-77', 3, V_OTHER);

    // C1: the real claim door, on a cell whose owner is already the claimant
    const historyBefore = listChecklist(V).history.length;
    claimItem(V, OWNED, 'OP', { actor: 'OP' });
    const after = listChecklist(V);
    const claimRow = after.history.at(-1) as unknown as ClaimHistoryRow & { from?: unknown };
    const leaseRows = readFileSync(leases, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { cell: string; seat: string; lastReceipt?: string | null; endedAt: string | null });
    const opLease = leaseRows.filter(r => r.cell === OWNED && r.seat === 'OP' && !r.endedAt);

    // C2: the conductor's read node over this board (the live board reader attaches each cell's claim from the claim rows)
    const claims = claimsFromHistory(after.history as unknown as ClaimHistoryRow[]);
    const board: BoardItem[] = after.items.map(x => ({ id: x.id, title: x.title, status: 'yellow', priority: x.priority ?? 'P1', doneCriterion: x.doneCriterion ?? '', owner: x.owner ?? null,
      dispatchKind: 'code', contract: x.contract, claim: claims.get(x.id) ?? null }));
    const openPrs: OpenPrLike[] = [{ number: 946601, title: `[TC] ${CLOSED} — abandoned`, body: '', state: 'CLOSED', updatedAt: new Date(now - 30 * 60_000).toISOString() }];
    const policy = loadFleetConductorPolicy();
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const ports = {
      boards: () => [V], throughput: () => ({ lands: 9, target: 30 }), boardList: () => board.map(x => ({ ...x })), boardSet: () => true,
      brain: async () => null, hosts: (purpose: string) => (purpose === 'ta-launch' ? ['spot-1', 'spot-2', 'spot-3'] : []), preemptible: () => true,
      accountPin: () => ({ account: null, why: 'sim' }), launch: () => ({ ok: true, detail: 'sim' }), readBatch: () => null,
      pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => false, mail: () => false,
      openPrs: () => openPrs, cellLeases: () => liveCellLeases(root, now),
    } as unknown as ConductorPorts;
    const d: ConductorDeps = { now: new Date(now), dir, runId: 'sim-claim-blocks', policy, ports, cellBusy: loadCellBusyPolicy() };
    await nodeRead(d);
    const cand = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as { candidates: Array<{ id: string }> };
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(x => JSON.parse(x) as { kind?: string; skipped?: Record<string, string> });
    const skipped = Object.assign({}, ...events.filter(e => e.kind === 'cell-busy-skip').map(e => e.skipped ?? {})) as Record<string, string>;

    // C2: a hand's `work next` through the real liveBusyOf (claim rows ⊕ open PRs ⊕ the lease ledger of this universe)
    const ctx = { now, claims: () => claims, openPrs: () => [], knownSeats: () => new Set(['OP', 'TC', 'HAND-07', 'HAND-12']) } as unknown as WorkNextContext;
    const busyOf = liveBusyOf('HAND-07', V, now, ctx, root)!;
    const cells: BoardCell[] = board.map(x => ({ id: x.id, title: x.title ?? '', status: 'yellow', priority: x.priority as BoardCell['priority'], doneCriterion: x.doneCriterion ?? '',
      ...(x.owner ? { owner: x.owner } : {}), updatedAt: new Date(now - 60 * 60_000).toISOString() } as BoardCell));
    const rows: Array<Record<string, unknown>> = [];
    const hand = workNext('HAND-07', { now: () => now, version: V, cells: () => cells, scopeOf: () => 'OP', lastActiveMs: () => undefined, homeScope: 'OP',
      swap: () => ({ outcome: 'swapped' }), record: r => { rows.push(r); }, busyOf });
    const busyRow = rows.find(r => (r.skipped as { busy?: string[] } | undefined)?.busy) as { skipped: { busy: string[] } } | undefined;

    // #46614 r2 core 2: one cell id on both boards (9.9.16 · 9.9.17) · HAND-A leases it on 9.9.16, HAND-B on 9.9.17 — the conductor's
    // read and a hand's `work next` on each board name only that board's lease
    addItem(V, { id: TWO, title: `${TWO} title`, owner: 'OP', priority: 'P0', dispatchKind: 'code', doneCriterion: `${TWO} works`, contract: simCellContract(TWO) });
    addItem(V_OTHER, { id: TWO, title: `${TWO} title`, owner: 'OP', priority: 'P0', dispatchKind: 'code', doneCriterion: `${TWO} works`, contract: simCellContract(TWO) }, { allowDuplicateId: true });
    row(TWO, 'HAND-A', 4, V);
    row(TWO, 'HAND-B', 2, V_OTHER);
    const twoBoards: Record<string, { conductor: string; workNext: string }> = {};
    for (const version of [V, V_OTHER]) {
      const items = listChecklist(version).items.filter(x => x.id === TWO);
      const b: BoardItem[] = items.map(x => ({ id: x.id, title: x.title, status: 'yellow', priority: 'P0', doneCriterion: x.doneCriterion ?? '', owner: 'OP', dispatchKind: 'code', contract: x.contract, claim: null }));
      const dv = join(root, 'loop-agents', `fleet-conductor-${version}`);
      mkdirSync(dv, { recursive: true });
      await nodeRead({ ...d, dir: dv, ports: { ...ports, boards: () => [version], boardList: () => b.map(x => ({ ...x })) } as unknown as ConductorPorts });
      const ev = readFileSync(join(dv, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(x => JSON.parse(x) as { kind?: string; skipped?: Record<string, string> });
      const why = (Object.assign({}, ...ev.filter(e => e.kind === 'cell-busy-skip').map(e => e.skipped ?? {})) as Record<string, string>)[TWO] ?? '';
      const r2: Array<Record<string, unknown>> = [];
      workNext('HAND-07', { now: () => now, version, cells: () => [{ id: TWO, title: TWO, status: 'yellow', priority: 'P0', doneCriterion: `${TWO} works`, owner: 'OP',
        updatedAt: new Date(now - 60 * 60_000).toISOString() } as BoardCell], scopeOf: () => 'OP', lastActiveMs: () => undefined, homeScope: 'OP',
        swap: () => ({ outcome: 'swapped' }), record: r => { r2.push(r); }, busyOf: liveBusyOf('HAND-07', version, now, ctx, root)! });
      const busy = ((r2.find(r => (r.skipped as { busy?: string[] } | undefined)?.busy) as { skipped: { busy: string[] } } | undefined)?.skipped.busy ?? []).find(x => x.startsWith(`${TWO}:`)) ?? '';
      twoBoards[version] = { conductor: why.split(' ').slice(0, 3).join(' '), workNext: busy.slice(TWO.length + 1).trim().split(' ').slice(0, 3).join(' ') };
    }

    // edge (#46614 r1): OP claims the cell HAND-12 holds by lease — the claim row is written, HAND-12's lease is kept and named
    const heldClaim = claimItem(V, LEASED, 'OP', { actor: 'OP' });
    const leasedRows = readFileSync(leases, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { cell: string; seat: string; endedAt: string | null });
    const held = { lease: heldClaim.lease ?? null, claimRow: (listChecklist(V).history.at(-1) as unknown as { id?: string; field?: string; to?: unknown }),
      leaseSeats: [...new Set(leasedRows.filter(r => r.cell === LEASED && !r.endedAt).map(r => r.seat))].sort() };

    // #46614 r1 core 1: the lease ledger cannot be written (a directory stands where the file is) → the claim reports it (the claim
    // row stands) · the same claim again, once the ledger is writable, records the lease
    renameSync(leases, `${leases}.aside`); mkdirSync(leases);
    const historyAtFail = listChecklist(V).history.length;
    let failError = '';
    try { claimItem(V, WRITEFAIL, 'OP', { actor: 'OP' }); } catch (e) { failError = e instanceof Error ? e.message : String(e); }
    const rowsAtFail = listChecklist(V).history.length - historyAtFail;
    rmSync(leases, { recursive: true, force: true }); renameSync(`${leases}.aside`, leases);
    const retry = claimItem(V, WRITEFAIL, 'OP', { actor: 'OP' });
    const writeFail = { error: failError.startsWith(`${WRITEFAIL}: claim recorded, but its lease row was not written`), claimRowStood: rowsAtFail,
      retry: retry.lease?.outcome ?? null,
      leased: readFileSync(leases, 'utf8').split('\n').filter(Boolean).some(l => { const r = JSON.parse(l) as { cell: string; seat: string }; return r.cell === WRITEFAIL && r.seat === 'OP'; }) };
    const handBusy = Object.fromEntries((busyRow?.skipped.busy ?? []).map(x => { const i = x.indexOf(':'); return [x.slice(0, i), x.slice(i + 1).trim().split(' ').slice(0, 3).join(' ')] as const; })
      .sort(([a], [b]) => a.localeCompare(b)));
    return {
      observed: {
        claimRows: after.history.length - historyBefore, claimRow: { field: claimRow.field, by: claimRow.by, from: claimRow.from ?? null, to: claimRow.to }, owner: after.items.find(x => x.id === OWNED)?.owner ?? null,
        opLeases: opLease.length, opLeaseReceipt: opLease.at(-1)?.lastReceipt ?? null,
        candidates: cand.candidates.map(c => c.id).sort(),
        skippedOwned: (skipped[OWNED] ?? '').split(' ').slice(0, 3).join(' '), skippedLeased: (skipped[LEASED] ?? '').split(' ').slice(0, 3).join(' '),
        skippedOthers: Object.keys(skipped).filter(k => k !== OWNED && k !== LEASED).sort(),
        handBusy, handCell: hand.code === 0 ? hand.cell.id : null,
        twoBoards,
        held: { lease: held.lease, claim: { id: held.claimRow.id, field: held.claimRow.field, to: held.claimRow.to }, leaseSeats: held.leaseSeats },
        writeFail,
      },
      expected: {
        claimRows: 1, claimRow: { field: 'claim', by: 'OP', from: 'OP', to: 'OP' }, owner: 'OP',
        opLeases: 1, opLeaseReceipt: 'checklist claim',
        candidates: [CLOSED, CROSS, FREE, STALE, WRITEFAIL].sort(),
        skippedOwned: 'claimed by OP', skippedLeased: 'leased by HAND-12',
        skippedOthers: [],
        handBusy: Object.fromEntries([[OWNED, 'claimed by OP'], [LEASED, 'leased by HAND-12']].sort(([a], [b]) => a!.localeCompare(b!))), handCell: FREE as string | null,
        twoBoards: { [V]: { conductor: 'leased by HAND-A', workNext: 'leased by HAND-A' }, [V_OTHER]: { conductor: 'leased by HAND-B', workNext: 'leased by HAND-B' } },
        held: { lease: { outcome: 'held', holder: 'HAND-12' } as unknown, claim: { id: LEASED, field: 'claim', to: 'OP' as unknown }, leaseSeats: ['HAND-12'] },
        writeFail: { error: true, claimRowStood: 1, retry: 'leased' as string | null, leased: true },
      },
    };
  } finally {
    if (track === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = track;
    if (before) setElanousConfigDir(before, beforeSource); else resetElanousConfigDir();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CELL-CLAIM-BLOCKS-FLEET-PICK-PROOF',
  title: 'A claim of a cell its owner already holds is recorded (claim row ⊕ lease) and the fleet\'s picking skips claimed and leased cells, naming why',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), `cell-claim-s${ctx.seed}-`));
    try {
      const { observed, expected } = await claimScene(root);
      ctx.recorder.event('cell.claim-blocks', { observed });
      const keys = Object.keys(expected) as (keyof typeof expected)[];
      const wrong = keys.filter(k => JSON.stringify(observed[k]) !== JSON.stringify(expected[k]));
      if (wrong.length) return { ok: false, reason: 'observed ≠ expected', diff: wrong.map(k => `${k}=${JSON.stringify(observed[k])} (want ${JSON.stringify(expected[k])})`).join(' · ').slice(0, 1500) };
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
