// REVIEW-REJECT-AUTO-REPAIR-OWNER — the live ports of the owner nodes (src/land-graph/review-reject-owner.ts). Every fact is read once
// per waiver run (the lease ledger is ~12 MB · the receipt ledger ~1 MB): board status · lease holders · the PR card's repair rows.
import { closeSync, existsSync, openSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import type { PrInfo } from './land-graph.js';
import type { RepairOwnerPorts, RepairStage } from './review-reject-owner.js';

export interface LiveRepairOwnerInput {
  /** The land state root (= the instance root · land-graph/receipts.jsonl ⊕ nexus/cell-writer-leases.jsonl live under it). */
  readonly stateRoot: string;
  /** The land repo checkout the fleet batch runs from. */
  readonly repoCwd: string;
  readonly slug: string | null;
  /** The patch id of a head's own change (the `odi` of its receipt rows) · null = unmeasured. */
  readonly ownDiffId: (head: string) => string | null;
  readonly post?: (to: string, text: string, correlationId: string) => void;
  /** TRAIN-MANAGER-REVIEW-FAIL-REPAIR-LEVER ④: the PR's reviews (the review index) — the re-review verdict of a pushed repair head. */
  readonly reviews?: (pr: number) => readonly { readonly head: string; readonly verdict: string; readonly at: string }[];
}

/** ④ — the newest PASS / FAIL review of a head (a 7–40 hex prefix) · null = none yet (pure). */
export function headVerdict(reviews: readonly { readonly head: string; readonly verdict: string; readonly at: string }[], head: string): 'PASS' | 'FAIL' | null {
  const h = head.toLowerCase();
  const mine = reviews.filter(r => typeof r.head === 'string' && h.length >= 7 && r.head.toLowerCase().startsWith(h))
    .map(r => ({ v: r.verdict.toUpperCase(), at: Date.parse(r.at) })).filter(r => r.v === 'PASS' || r.v === 'FAIL').sort((a, b) => a.at - b.at);
  return (mine.at(-1)?.v as 'PASS' | 'FAIL' | undefined) ?? null;
}

const REPAIR_HELD = new Set(['requested', 'launching', 'launched']);

// GitHub repository activity is newest first. The same SHA on another branch is not a push to this PR.
export function headPushTimes(prs: readonly PrInfo[], rows: readonly Record<string, unknown>[]): Map<number, string> {
  const times = new Map<number, string>();
  for (const pr of prs) {
    if (pr.crossRepo || !pr.headRef) continue;
    const push = rows.find(r => (r.activity_type === 'push' || r.activity_type === 'force_push' || r.activity_type === 'branch_creation')
      && r.after === pr.head && r.ref === `refs/heads/${pr.headRef}` && typeof r.timestamp === 'string' && Number.isFinite(Date.parse(r.timestamp)));
    if (typeof push?.timestamp === 'string') times.set(pr.number, push.timestamp);
  }
  return times;
}

export function liveRepairOwnerPorts(i: LiveRepairOwnerInput): RepairOwnerPorts {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const statusMemo = new Map<string, string | null>();
  const boardMemo = new Map<string, Map<string, string>>();
  const cellStatus = (id: string): string | null => {
    if (statusMemo.has(id)) return statusMemo.get(id)!;
    const { checklistHistory, listChecklist } = require('../release-loop/checklist.js') as typeof import('../release-loop/checklist.js');
    const { readBoardPointer } = require('../ops-dashboard/current-version.js') as typeof import('../ops-dashboard/current-version.js');
    const board = (v: string) => {
      let m = boardMemo.get(v);
      if (!m) { m = new Map(listChecklist(v).items.map(x => [x.id, x.status])); boardMemo.set(v, m); }
      return m;
    };
    // the cell's latest board first (its history names every board it lived on), then the board in play
    const versions = [...new Set([...checklistHistory(id).map(h => h.version).reverse(), readBoardPointer()].filter((v): v is string => !!v))];
    let status: string | null = null;
    for (const v of versions) { const s = board(v).get(id); if (s) { status = s; break; } }
    statusMemo.set(id, status);
    return status;
  };
  let leases: { rows: import('../nexus/cell-writer-lease.js').CellWriterLease[]; silence: number } | null = null;
  const liveHolder = (cells: readonly string[]): string | null => {
    const { foldLeases, activeLease, writerLeaseSilenceMin } = require('../nexus/cell-writer-lease.js') as typeof import('../nexus/cell-writer-lease.js');
    const { localFleetBatchLiveness } = require('../worker/assign.js') as typeof import('../worker/assign.js');
    if (!leases) {
      const path = `${i.stateRoot}/nexus/cell-writer-leases.jsonl`;
      const rows = existsSync(path) ? readFileSync(path, 'utf8').split('\n').flatMap(l => { try { return l ? [JSON.parse(l) as import('../nexus/cell-writer-lease.js').CellWriterLease] : []; } catch { return []; } }) : [];
      leases = { rows: [...foldLeases(rows).values()], silence: writerLeaseSilenceMin() };
    }
    const want = new Set(cells.map(c => c.toUpperCase()));
    const batch = localFleetBatchLiveness(); const now = Date.now(); const here = hostname().split('.')[0]!.toUpperCase();
    for (const row of leases.rows) {
      if (!want.has(row.cell.trim().toUpperCase()) || !activeLease([row], row.version, row.cell, now, leases.silence)) continue;
      // a fleet batch claim on this host whose pid the OS says is gone holds nothing (worker/assign.ts isFleetBatchGone)
      const m = /^FLEET-BATCH@([^#]+)#(\d+)$/u.exec(row.seat.toUpperCase());
      if (m && m[1] === here && batch.isGone(Number(m[2]))) continue;
      return row.seat;
    }
    return null;
  };
  let receipts: Record<string, unknown>[] | null = null;
  const receiptPath = () => {
    const { loadReceiptLedgerShape, receiptLedgerPath } = require('../kit/receipt/ledger-policy.js') as typeof import('../kit/receipt/ledger-policy.js');
    return receiptLedgerPath(i.stateRoot, loadReceiptLedgerShape());
  };
  const rowsOf = (pr: number): Record<string, unknown>[] => {
    if (!receipts) {
      const { readReceiptRows } = require('../kit/receipt/index.js') as typeof import('../kit/receipt/index.js');
      receipts = readReceiptRows<Record<string, unknown>>(receiptPath());
    }
    return receipts.filter(r => r && r.pr === pr);
  };
  const sameHead = (a: unknown, head: string) => typeof a === 'string' && a.length >= 7 && (head.startsWith(a.toLowerCase()) || a.toLowerCase().startsWith(head.slice(0, a.length)));
  return {
    cellsOf(pr) {
      const { prCellIds } = require('../kit/cell-busy/index.js') as typeof import('../kit/cell-busy/index.js');
      return [...prCellIds({ number: pr.number, title: pr.title, body: pr.body ?? null, state: pr.state })];
    },
    cellStatus,
    goalRows(cells) {
      const { checklistHistory, listChecklist } = require('../release-loop/checklist.js') as typeof import('../release-loop/checklist.js');
      const { readBoardPointer } = require('../ops-dashboard/current-version.js') as typeof import('../ops-dashboard/current-version.js');
      const { completionRowsOfCell } = require('./repair-cell.js') as typeof import('./repair-cell.js');
      for (const id of cells) {
        if (id.startsWith('LAND-REPAIR-')) continue;
        for (const version of new Set([...checklistHistory(id).map(h => h.version).reverse(), readBoardPointer()])) {
          const rows = version ? completionRowsOfCell(listChecklist(version).items.find(item => item.id === id)) : [];
          if (rows.length) return rows;
        }
      }
      return [];
    },
    liveHolder,
    repairCard(pr, head) {
      const repairs = rowsOf(pr).filter(r => r.kind === 'repair');
      const last = repairs.filter(r => sameHead(r.head, head)).at(-1);
      const stage: RepairStage | null = last && typeof last.status === 'string'
        ? { s: last.status, ...(typeof last.owner === 'string' ? { owner: last.owner } : {}), ...(typeof last.batch === 'string' ? { batch: last.batch } : {}) } : null;
      const rounds = new Set(repairs.filter(r => REPAIR_HELD.has(String(r.status)) && typeof r.head === 'string').map(r => String(r.head).slice(0, 12))).size;
      return { stage, rounds };
    },
    recordCard(row) {
      const { putReceiptRow } = require('../kit/receipt/index.js') as typeof import('../kit/receipt/index.js');
      const { loadReceiptLedgerShape, receiptLedgerPath } = require('../kit/receipt/ledger-policy.js') as typeof import('../kit/receipt/ledger-policy.js');
      const mine = rowsOf(row.pr);
      // The head's own patch id, else the one its receipt rows carry. Neither = no card and no launch. A head checked outside the product
      // has no receipt row, so the measured id is what lets it be repaired (REPAIR-CARD-WITHOUT-RECEIPT).
      const door = (() => { try { return i.ownDiffId(row.head); } catch { return null; } })();
      const odi = (door && /^[a-f0-9]{40}$/u.test(door) ? door : null)
        ?? mine.filter(r => sameHead(r.head, row.head) && typeof r.odi === 'string' && /^[a-f0-9]{40}$/u.test(r.odi)).map(r => String(r.odi)).at(-1) ?? null;
      if (!odi || !/^[a-f0-9]{40}$/u.test(odi)) return { error: 'own-diff identity of the head unmeasured — no card row' };
      // the card keeps the PR's own goal (the repair cell is the batch's claim, not the PR's goal)
      const goalRow = [...mine].reverse().find(r => typeof r.goal === 'string' || r.goal === null);
      const goal = goalRow && typeof goalRow.goal === 'string' ? goalRow.goal : null;
      try {
        const shape = loadReceiptLedgerShape();
        const out = putReceiptRow(receiptLedgerPath(i.stateRoot, shape), { kind: 'repair', goal, pr: row.pr, odi, head: row.head.toLowerCase(), status: row.status,
          ref: row.ref, owner: row.owner, batch: row.batch }, shape);
        receipts = null; // the next read sees this row
        return { id: out.id };
      } catch (e) { return { error: String(e).slice(0, 300) }; }
    },
    launch(argv, goalsFile, logFile) {
      const { spawnElanous } = require('../instance/spawn-elanous.js') as typeof import('../instance/spawn-elanous.js');
      let fd: number;
      try { fd = openSync(logFile, 'a'); } catch (e) { return { ok: false, detail: `log open: ${String(e).slice(0, 200)}` }; }
      try {
        const child = spawnElanous([...argv, '--goals-file', goalsFile, '--repo', i.repoCwd], { cwd: i.repoCwd, detached: true, stdio: ['ignore', fd, fd],
          env: { ...process.env, ...(i.slug ? { GH_REPO: i.slug } : {}) } });
        if (!child.pid) return { ok: false, detail: 'spawn failed (no pid)' };
        child.unref();
        return { ok: true, pid: child.pid };
      } catch (e) { return { ok: false, detail: `spawn failed: ${String(e).slice(0, 200)}` }; } finally { try { closeSync(fd); } catch { /* the child holds its own copy */ } }
    },
    async close(pr, comment) {
      if (!i.slug) return false;
      const { runGh } = require('../decisions/decision-cards.js') as typeof import('../decisions/decision-cards.js');
      return (await runGh(['pr', 'close', String(pr), '--repo', i.slug, '--comment', comment], '')) === 0;
    },
    ...(i.post ? { notice: (to: string, text: string, correlationId: string) => i.post!(to, text, correlationId) } : {}),
    ...(i.reviews ? { reviewVerdict: (pr: number, head: string) => headVerdict(i.reviews!(pr), head) } : {}),
    // One repository activity page per tick. A comment changes updatedAt, and a push may carry an old commit.
    pushedAt(prs) {
      let times = new Map<number, string>();
      if (i.slug) {
        try {
          const { runGhCliWithResult } = require('../git-fs/gh-cli.js') as typeof import('../git-fs/gh-cli.js');
          const out = runGhCliWithResult(['api', `repos/${i.slug}/activity`], { cwd: i.repoCwd });
          if (out.ok) times = headPushTimes(prs, JSON.parse(out.stdout.toString('utf8')));
        } catch { /* unavailable: keep the local head-time fallback */ }
      }
      const missing = prs.filter(pr => !times.has(pr.number));
      if (missing.length) {
        const { headCommitTimes } = require('../kit/pr-aging/index.js') as typeof import('../kit/pr-aging/index.js');
        const local = headCommitTimes(i.repoCwd, missing.map(pr => pr.head));
        for (const pr of missing) {
          const at = local.get(pr.head);
          if (at !== undefined) times.set(pr.number, new Date(at).toISOString());
        }
      }
      return times;
    },
  };
  /* eslint-enable @typescript-eslint/no-require-imports */
}
