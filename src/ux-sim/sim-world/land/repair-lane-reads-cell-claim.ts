// REPAIR-LANE-READS-CELL-CLAIM (C1 · E1 · E2 · U1):
// Exercises real `fleetDoor`, `fileLeaseStore`, `appendLedger`, `selectTargets`, `repairRun`, `readRepairBoard`,
// and `liveRepair` inside an isolated test universe.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendLedger, type PrInfo } from '../../../land-graph/land-graph.js';
import { repairRun } from '../../../land-graph/repair-run.js';
import { liveRepair } from '../../../land-graph/train/live.js';
import { loadRepairPolicy, readRepairBoard, repairLaneLine, selectTargets } from '../../../kit/smart-merge/repair-lane.js';
import { cellWriterLeasePath, fileLeaseStore, writerLeaseSilenceMin } from '../../../nexus/cell-writer-lease.js';
import { fleetDoor, loadAssignPolicy, readRepairCellClaims } from '../../../worker/assign.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

const HEAD_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const HEAD_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const HEAD_C = 'cccccccccccccccccccccccccccccccccccccccc';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REPAIR-LANE-READS-CELL-CLAIM',
    title: 'Repair lane reads nexus lease ledger and skips PRs held by active fleet batch',
    async run(ctx) {
      const root = join(ctx.universeRoot, `seed-${ctx.seed}`);
      rmSync(root, { recursive: true, force: true });
      mkdirSync(root, { recursive: true });

      const repairPolicy = loadRepairPolicy();
      const assignPolicy = loadAssignPolicy();
      if (!repairPolicy || !assignPolicy) {
        return { ok: false, reason: 'policy unreadable', diff: 'repairPolicy or assignPolicy null' };
      }

      const prClaimed = 43100 + ctx.seed;
      const prFree = 43200 + ctx.seed;
      const t0 = Date.parse('2026-12-10T04:00:00.000Z');
      const silenceMin = writerLeaseSilenceMin();
      const seat = `fleet-batch@test-host-${ctx.seed}#${process.pid}`;
      const expectedSeatUpper = seat.toUpperCase();
      const leasePath = cellWriterLeasePath(root);
      const store = fileLeaseStore(leasePath);
      const door = fleetDoor({ policy: assignPolicy, store, silenceMin, now: () => t0 });

      // C1: Fleet batch claims LAND-REPAIR-<prClaimed>; both PRs have recent merge-conflict refusals.
      const claimRes = door.claim({ cellId: `LAND-REPAIR-${prClaimed}`, owner: seat, params: { version: '0.4.11' } }, 'claude:sonnet');
      if (!claimRes.ok) {
        return { ok: false, reason: 'fleet claim setup failed', diff: claimRes.detail };
      }
      door.bind({ cellId: `LAND-REPAIR-${prClaimed}`, owner: seat, params: { version: '0.4.11' } }, 'capsule:r1', 'claude:sonnet');

      appendLedger(root, { mode: 'live', event: 'refused', at: new Date(t0).toISOString(), pr: prClaimed, head: HEAD_A, cls: 'merge-conflict', why: 'merge conflict' });
      appendLedger(root, { mode: 'live', event: 'refused', at: new Date(t0).toISOString(), pr: prFree, head: HEAD_B, cls: 'merge-conflict', why: 'merge conflict' });

      const openPrs: readonly PrInfo[] = [
        { number: prClaimed, title: `Claimed PR #${prClaimed}`, author: 'test-author', files: [], head: HEAD_A, headRef: `branch-${prClaimed}`, state: 'OPEN', draft: false, base: 'main', createdAt: new Date(t0 - 10_000).toISOString() },
        { number: prFree, title: `Free PR #${prFree}`, author: 'test-author', files: [], head: HEAD_B, headRef: `branch-${prFree}`, state: 'OPEN', draft: false, base: 'main', createdAt: new Date(t0 - 5_000).toISOString() },
      ];

      const repairedPrsPass1: number[] = [];
      const pass1 = await repairRun({
        stateRoot: root,
        now: new Date(t0 + 1_000),
        prs: openPrs,
        policy: repairPolicy,
        incident: null,
        behind: () => 0,
        repair: async (t) => {
          repairedPrsPass1.push(t.pr);
          return { pr: t.pr, head: t.head, result: 'repaired', newHead: HEAD_C, why: 'merged main cleanly' };
        },
        post: () => {},
      });

      const boardPass1 = readRepairBoard(root);
      const boardHasReason = boardPass1?.fleetClaimed?.some(
        (f) => f.pr === prClaimed && f.seat === expectedSeatUpper && f.why === `fleet-claimed ${expectedSeatUpper}`,
      ) ?? false;

      // liveRepair skips active fleet-claimed PR without spawning smart-merge-graph.
      let spawnCount = 0;
      const liveFn = liveRepair(5_000, {
        stateRoot: root,
        nowMs: () => t0 + 1_000,
        spawnRepair: async () => { spawnCount++; return { rc: 0, out: '{"outcome":"repaired"}' }; },
      });
      const liveWhileClaimed = await liveFn({ pr: prClaimed, head: HEAD_A });
      const spawnCountWhileClaimed = spawnCount;

      // U1 / Release: releasing the fleet claim lets the next pass pick PR up normally.
      door.release({ cellId: `LAND-REPAIR-${prClaimed}`, owner: seat, params: { version: '0.4.11' } });
      const repairedPrsPass2: number[] = [];
      const pass2 = await repairRun({
        stateRoot: root,
        now: new Date(t0 + 2_000),
        prs: openPrs.filter((p) => p.number === prClaimed),
        policy: repairPolicy,
        incident: null,
        behind: () => 0,
        repair: async (t) => {
          repairedPrsPass2.push(t.pr);
          return { pr: t.pr, head: t.head, result: 'repaired', newHead: HEAD_C, why: 'repaired after release' };
        },
        post: () => {},
      });
      const liveAfterRelease = await liveFn({ pr: prClaimed, head: HEAD_A });

      // E1: Silence expiry AND dead local batch PID both make the PR eligible again.
      const prExpired = 43300 + ctx.seed;
      const deadHost = 'dead-batch-host';
      const deadSeat = `fleet-batch@${deadHost}#99999`;
      const silentLeaseDir = join(ctx.universeRoot, `e1-${ctx.seed}`);
      const silentStore = fileLeaseStore(cellWriterLeasePath(silentLeaseDir));
      silentStore.append({
        cell: `LAND-REPAIR-${prExpired}`,
        version: '0.4.11',
        seat: deadSeat,
        worktree: '',
        head: 'unknown',
        startedAt: new Date(t0).toISOString(),
        endedAt: null,
        lastReceiptAt: null,
        lastReceipt: null,
      });
      const landRowsE1 = [{ event: 'refused' as const, at: new Date(t0).toISOString(), pr: prExpired, head: HEAD_A, cls: 'merge-conflict', why: 'conflict' }];
      const prsE1 = [{ number: prExpired, head: HEAD_A, branch: `b-${prExpired}`, draft: false, base: 'main' }];

      const e1WhileDeadPid = selectTargets({
        prs: prsE1,
        landRows: landRowsE1,
        triage: [],
        repairRows: [],
        behind: () => 0,
        policy: repairPolicy,
        nowMs: t0 + 60_000,
        stateRoot: silentLeaseDir,
        batch: { host: deadHost, isGone: (pid) => pid === 99999 },
      });
      const e1AfterSilence = selectTargets({
        prs: prsE1,
        landRows: landRowsE1,
        triage: [],
        repairRows: [],
        behind: () => 0,
        policy: repairPolicy,
        nowMs: t0 + (silenceMin + 1) * 60_000,
        stateRoot: silentLeaseDir,
        batch: { host: 'other-host', isGone: () => false },
      });

      // E2: Missing and corrupt lease ledgers fail open and emit one observation line.
      const e2Warnings: string[] = [];
      const missingDir = join(ctx.universeRoot, `e2-missing-${ctx.seed}`);
      const e2Missing = selectTargets({
        prs: prsE1,
        landRows: landRowsE1,
        triage: [],
        repairRows: [],
        behind: () => 0,
        policy: repairPolicy,
        nowMs: t0,
        stateRoot: missingDir,
        onLeaseReadIssue: (line) => e2Warnings.push(line),
      });

      const corruptDir = join(ctx.universeRoot, `e2-corrupt-${ctx.seed}`);
      mkdirSync(join(corruptDir, 'nexus'), { recursive: true });
      writeFileSync(cellWriterLeasePath(corruptDir), '{not-valid-json\n');
      const e2CorruptRead = readRepairCellClaims({
        stateRoot: corruptDir,
        nowMs: t0,
        warn: (line) => e2Warnings.push(line),
      });
      const e2CorruptTargets = selectTargets({
        prs: prsE1,
        landRows: landRowsE1,
        triage: [],
        repairRows: [],
        behind: () => 0,
        policy: repairPolicy,
        nowMs: t0,
        stateRoot: corruptDir,
      });

      const actual = {
        repairedPrsPass1,
        boardHasReason,
        boardLineHasFleet: repairLaneLine(boardPass1).includes('함대 임대 1'),
        liveWhileClaimed,
        spawnCountWhileClaimed,
        repairedPrsPass2,
        boardPass2ClaimedCount: pass2.board.fleetClaimed?.length ?? 0,
        liveAfterReleaseOutcome: liveAfterRelease.outcome,
        e1DeadPidTargetPrs: e1WhileDeadPid.targets.map((t) => t.pr),
        e1SilenceExpiredTargetPrs: e1AfterSilence.targets.map((t) => t.pr),
        e2MissingTargetPrs: e2Missing.targets.map((t) => t.pr),
        e2CorruptTargetPrs: e2CorruptTargets.targets.map((t) => t.pr),
        e2MissingNote: Boolean(e2Missing.leaseReadNote),
        e2CorruptError: Boolean(e2CorruptRead.error),
        e2WarningsCount: e2Warnings.length,
        pass1Waiting: pass1.board.waiting,
      };

      ctx.recorder.event('land.repair-lane-reads-cell-claim', actual);
      ctx.recorder.event(SIMKIT_METRIC_EVENT, { calls: 2, completed: 2, hints: 0, tasks: 2, timeMs: 25 });

      const ok =
        repairedPrsPass1.length === 1 &&
        repairedPrsPass1[0] === prFree &&
        boardHasReason &&
        actual.boardLineHasFleet &&
        liveWhileClaimed.outcome === 'skipped' &&
        liveWhileClaimed.detail === `fleet-claimed ${expectedSeatUpper}` &&
        spawnCountWhileClaimed === 0 &&
        repairedPrsPass2.length === 1 &&
        repairedPrsPass2[0] === prClaimed &&
        actual.boardPass2ClaimedCount === 0 &&
        liveAfterRelease.outcome === 'repaired' &&
        actual.e1DeadPidTargetPrs.includes(prExpired) &&
        actual.e1SilenceExpiredTargetPrs.includes(prExpired) &&
        actual.e2MissingTargetPrs.includes(prExpired) &&
        actual.e2CorruptTargetPrs.includes(prExpired) &&
        actual.e2MissingNote &&
        actual.e2CorruptError &&
        actual.e2WarningsCount === 2;

      return ok
        ? { ok: true }
        : { ok: false, reason: 'repair-lane-reads-cell-claim invariant failed', diff: JSON.stringify(actual) };
    },
  },
];
