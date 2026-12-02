// SIM-WORLD supervisors · CELL-WRITER-LEASE-LEDGER (0.4.3 P0 · E4 conformance)
// Proves the unified nexus writer lease ledger across all three reader doors and 5 seeds (both engines):
//   1. Injects 10 writer-unknown ✋ raises -> 10/10 auto-answered from nexus lease rows (audit KPI: 0 unknown/day).
//   2. Same-cell two-seat contention -> 2nd seat refused (1), keeping the 1st holder row intact.
//   3. 45-min silence window (`graphs/policies/work-pull.yaml` writer.lease_min) -> sweep returns cell (1) -> next seat claims.
//   4. All three readers (`workNext`, `resolveWriterCheck`, `judge-butler` `runTick`) read the nexus lease first,
//      lease key matches WorkerRow.owner (`workerOwnershipKey`), and absorbs WRITER-CHECK-INTENT-GATE-E4 /
//      WORK-PULL-OPEN-PR-WRITER / CELL-OWNER-RELEASE-VERB.
//   5. Failure path: unleased cell + no fallback PR/worktree escalates cleanly without fabricating an answer.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  acquireLease,
  activeLease,
  CELL_WRITER_LEASE_ABSORBED,
  fileLeaseStore,
  leaseAnswer,
  recordLeaseReceipt,
  releaseLease,
  summarizeWriterCheckKpi,
  sweepSilent,
  workerOwnershipKey,
  writerLeaseSilenceMin,
} from '../../../nexus/cell-writer-lease.js';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { resolveWriterCheck, type WriterCheckPorts } from '../../../steward/space/writer-resolver.js';
import { workNext, type BoardCell, type WorkNextDeps } from '../../../steward/space/work-next.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const MINUTE_MS = 60_000; // Source: graphs/policies/work-pull.yaml writer.lease_min unit (minutes -> ms)
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneCellWriterLeaseLedger(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const root = mkdtempSync(join(tmpdir(), `sim-cwl-s${seed}-`));
  try {
    const store = fileLeaseStore(join(root, 'nexus', 'cell-writer-leases.jsonl'));
    const version = '0.4.3';
    const baseMs = Date.parse('2026-12-02T05:00:00.000Z') + seed * MINUTE_MS;
    const silenceMin = writerLeaseSilenceMin(REPO);

    // Verify absorption table contains all 3 absorbed predecessor rules/cells.
    const absorbedIds = new Set(CELL_WRITER_LEASE_ABSORBED.map((e) => e.id));
    for (const required of ['WRITER-CHECK-INTENT-GATE-E4', 'WORK-PULL-OPEN-PR-WRITER', 'CELL-OWNER-RELEASE-VERB']) {
      if (!absorbedIds.has(required)) return fail('absorption-missing', required);
    }

    // 1. Seed 10 concurrent claims + pregate receipt updates -> resolve 10 writer-unknown ✋ raises via reader 1 (✋ resolver).
    const seats = Array.from({ length: 10 }, (_, idx) => `SIM-H-${idx + 1}`);
    const heads = new Map<string, string>();
    const auditOutcomes: Array<{ resolvedByLease: boolean; cause?: string }> = [];

    for (const seat of seats) {
      const cell = `SIM-CELL-${seed}-${seat}`;
      const head = `${String(seed).padStart(2, '0')}${seat.toLowerCase().replace(/[^a-z0-9]/gu, '')}${'a'.repeat(32)}`.slice(0, 40);
      heads.set(cell, head);
      // Shared ownership key matches WorkerRegistryStore WorkerRow.owner.
      if (workerOwnershipKey(` ${seat.toLowerCase()} `) !== seat) {
        return fail('ownership-key-mismatch', seat);
      }
      const claim = acquireLease(store, {
        version,
        cell,
        seat,
        worktree: `/sim-wt/${seed}/${seat}`,
        head,
        nowMs: baseMs,
      }, silenceMin);
      if (!claim.ok) return fail('initial-claim-failed', cell);
      const updated = recordLeaseReceipt(store, {
        version,
        cell,
        seat,
        receipt: `pregate:${seed}:${seat}`,
        nowMs: baseMs + 5_000,
      });
      if (!updated?.lastReceipt || !updated.lastReceiptAt) {
        return fail('receipt-update-failed', cell);
      }

      const ports: WriterCheckPorts = {
        worktreeOf: () => null,
        uncommitted: () => [],
        openPrs: () => [],
        recentCommits: () => [],
        leaseOf: (asker, qCell) => leaseAnswer(activeLease(store.read(), version, qCell ?? '', baseMs + 10_000, silenceMin), asker),
      };
      const verdict = resolveWriterCheck(
        { reason: 'OWNER_UNKNOWN', refs: [`cell:${cell}`, 'reason:OWNER_UNKNOWN', `seat:${seat}`], blockedSeat: seat },
        ports,
      );
      if (!verdict || verdict.kind !== 'resolve' || !verdict.answer.includes(`head ${head}`) || !verdict.answer.includes(`worktree /sim-wt/${seed}/${seat}`)) {
        return fail('hand-not-resolved-from-lease', `${cell}: ${JSON.stringify(verdict)}`);
      }
      auditOutcomes.push({ resolvedByLease: true, cause: verdict.cause });
    }

    const kpi = summarizeWriterCheckKpi(auditOutcomes);
    if (kpi.leaseAnswered !== 10 || kpi.unknownWriterHands !== 0) {
      return fail('kpi-unknown-writer-nonzero', JSON.stringify(kpi));
    }

    // 2. Reader 2 (`workNext`): two-seat contention on the same cell -> second seat refused (1), keeping first holder row.
    const contendCell = `SIM-CONTEND-${seed}`;
    let ownerInChecklist: string | null = null;
    const pullLog: Record<string, unknown>[] = [];
    const mkWorkDeps = (_actor: string, claimNowMs: number): WorkNextDeps => ({
      now: () => claimNowMs,
      version,
      cells: (): BoardCell[] => [{
        id: contendCell,
        title: contendCell,
        status: 'yellow',
        ...(ownerInChecklist ? { owner: ownerInChecklist } : {}),
        doneCriterion: 'PASS when nexus lease enforces single writer',
        updatedAt: new Date(baseMs).toISOString(),
      }],
      scopeOf: () => 'SIM-COORD',
      lastActiveMs: () => claimNowMs,
      swap: (_id, input) => {
        ownerInChecklist = input.to;
        return { outcome: 'swapped' as const };
      },
      noteLease: (cell, seat) => {
        const res = acquireLease(store, {
          version,
          cell: cell.id,
          seat,
          worktree: `/sim-wt/${seed}/${seat}`,
          head: `h-${seat}`,
          nowMs: claimNowMs,
        }, silenceMin);
        return res.ok ? { ok: true } : { ok: false, holder: res.holder.seat };
      },
      record: (row) => pullLog.push(row),
    });

    const firstPull = workNext('SIM-ALPHA', mkWorkDeps('SIM-ALPHA', baseMs + 20_000));
    if (firstPull.code !== 0 || firstPull.cell.id !== contendCell) {
      return fail('first-seat-claim-failed', JSON.stringify(firstPull));
    }
    // Second seat tries to claim despite stale checklist snapshot showing unowned -> refused by nexus lease-held guard.
    ownerInChecklist = null;
    const secondPull = workNext('SIM-BETA', mkWorkDeps('SIM-BETA', baseMs + 20_000));
    if (secondPull.code !== 3 || !pullLog.some((r) => r.outcome === 'lost' && r.why === 'lease-held' && r.holder === 'SIM-ALPHA')) {
      return fail('second-seat-not-refused', JSON.stringify({ secondPull, pullLog }));
    }
    if (activeLease(store.read(), version, contendCell, baseMs + 20_000, silenceMin)?.seat !== 'SIM-ALPHA') {
      return fail('holder-overwritten', 'expected SIM-ALPHA to stay active');
    }

    // 3. Silence expiry (`silenceMin` = 45 min with no receipt) -> sweepSilent returns cell (1) -> next seat claims.
    const expiredMs = baseMs + 20_000 + silenceMin * MINUTE_MS + 1_000;
    const swept = sweepSilent(store, expiredMs, silenceMin);
    const sweptContend = swept.filter((r) => r.cell === contendCell && r.endedAt !== null);
    if (sweptContend.length !== 1) {
      return fail('silence-sweep-count', JSON.stringify(swept));
    }
    ownerInChecklist = null;
    const afterSweepPull = workNext('SIM-BETA', mkWorkDeps('SIM-BETA', expiredMs));
    if (afterSweepPull.code !== 0 || activeLease(store.read(), version, contendCell, expiredMs, silenceMin)?.seat !== 'SIM-BETA') {
      return fail('post-sweep-claim-failed', JSON.stringify(afterSweepPull));
    }
    if (!releaseLease(store, { version, cell: contendCell, seat: 'SIM-BETA', nowMs: expiredMs + 5_000 })?.endedAt) {
      return fail('explicit-release-failed', contendCell);
    }

    // 4. Reader 3 (`judge-butler`): runTick reads nexus leaseOf BEFORE stale checklist/owner on sign refusal routing.
    const mem = fileMemory(root);
    const cellJ = `SIM-JUDGE-${seed}`;
    acquireLease(store, {
      version,
      cell: cellJ,
      seat: 'SIM-LEASE-OWNER',
      worktree: `/sim-wt/${seed}/lease`,
      head: 'deadbeef',
      nowMs: expiredMs,
    }, silenceMin);
    const view: ButlerView = {
      now: new Date(expiredMs + 1_000),
      version,
      actable: true,
      cells: [{
        id: cellJ,
        title: cellJ,
        status: 'yellow',
        owner: 'SIM-FALLBACK-COORD',
        writerSeat: 'SIM-STALE-WRITER',
        evidence: 'PR #41991\nPREGATE-GREEN/41991-deadbeef-sim\nfocused 10/0',
        doneCriterion: 'criterion',
        updatedAt: new Date(expiredMs).toISOString(),
        updatedBy: 'SIM-STALE-WRITER',
      }],
      prFacts: new Map<number, PrFacts>([[41991, {
        pr: 41991,
        merged: true,
        landedHead: 'deadbeef',
        files: ['src/nexus/cell-writer-lease.ts'],
        securityFindings: [],
        binding: null,
        receipt: { head: 'deadbeef', dir: '/r/41991-deadbeef-sim', focusedFiles: 1, focusedExit: 0, focused: { pass: 10, fail: 0 } },
      }]]),
      holds: [],
      blocks: [],
      hands: [],
    };
    const butlerPorts: ButlerPorts = {
      memory: mem,
      merged: new Set<number>([41991]),
      readCell: () => view.cells[0]!,
      leaseOf: (cellId) => activeLease(store.read(), version, cellId, expiredMs + 1_000, silenceMin)?.seat,
      sign: () => { throw new Error('forced-sign-refusal-to-check-writer'); },
      freshFacts: () => new Map(view.prFacts),
      expireHolds: () => [],
      post: () => 999,
      answerHand: () => null,
      escalateHand: () => null,
    };
    await runTick(view, butlerPorts);
    const cases = mem.cases().filter((k) => k.subject === cellJ);
    const judgeCase = cases.find((k) => k.kind === 'not-signed' || k.kind === 'sign-refused');
    const resolvedTo = (judgeCase?.extra as { to?: string } | undefined)?.to;
    if (!judgeCase || resolvedTo !== 'SIM-LEASE-OWNER') {
      return fail('judge-butler-did-not-read-lease', JSON.stringify(cases));
    }

    // 5. Failure path: unleased cell with no PR/worktree/commit must escalate cleanly instead of guessing.
    const failureVerdict = resolveWriterCheck(
      { reason: 'OWNER_UNKNOWN', refs: [`cell:UNLEASED-${seed}`, 'reason:OWNER_UNKNOWN'], blockedSeat: 'SIM-LOST' },
      {
        worktreeOf: () => null,
        uncommitted: () => [],
        openPrs: () => [],
        recentCommits: () => [],
        leaseOf: (_asker, qCell) => leaseAnswer(activeLease(store.read(), version, qCell ?? '', expiredMs, silenceMin), 'SIM-LOST'),
      },
    );
    if (!failureVerdict || failureVerdict.kind !== 'escalate') {
      return fail('failure-path-did-not-escalate', JSON.stringify(failureVerdict));
    }

    ctx.recorder.event('sup:cell-writer-lease-ledger', {
      seed,
      engine: ctx.engine,
      silenceMin,
      unknownHandsInjected: seats.length,
      autoAnswered: kpi.leaseAnswered,
      auditUnknownWriterPerDay: kpi.unknownWriterHands,
      secondSeatRefused: 1,
      silentReturned: sweptContend.length,
      readers: ['work-next', 'writer-resolver', 'judge-butler'],
      absorbedIds: [...absorbedIds],
      failurePathEscalated: true,
    });
    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'CELL-WRITER-LEASE-LEDGER',
    title: 'CELL-WRITER-LEASE-LEDGER: 10/10 writer-unknown auto-answers, 2nd seat refusal, 45m sweep, 3 readers, and 0 unknown-writer KPI across 5 seeds',
    run: sceneCellWriterLeaseLedger,
  },
];
