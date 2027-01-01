/**
 * REPAIR-LANE run — one landing-heal tick of the repair lane (kit/smart-merge/repair-lane.ts holds the rules; this file is the
 * land-side wiring: which open PRs · the ledgers it reads · the writer's notice · the rework case · the board).
 *
 * Reads only local state: the land ledger (refusals · smart-merge rows), the PR-triage log (class c cases), the repair ledger,
 * the open-PR snapshot (gh-governor) and local git (commits behind main) — 0 extra `gh` calls.
 * Writes: <stateRoot>/land-graph/repair-lane.jsonl (one row per repair) · repair-lane.json (the board) · one info line to the
 * writer seat per repair push · rework cases (kit/incident · domain `repair-lane` · writer seat → no writer → DSP).
 */
import { preRebasePlan, bundleReady, type OverlapNode } from './pre-rebase.js';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { reserveRepair } from '../kit/work-pull/repair-reservation.js';
import { loadRepairLanePatrolPolicy } from '../kit/immune/repair-stall.js';
import { readRepairCellClaims } from '../worker/assign.js';
import { appendRepairRow, boardOf, excludedHeads, inParallel, readRepairRows, readRepairWake, repairedWaiting, selectTargets, writeRepairBoard, type RepairBoard, type RepairOutcome, type RepairPolicy, type RepairRow, type Target, type TargetClass, type TriageRow } from '../kit/smart-merge/repair-lane.js';
import type { PrRefResolveResult } from '../kit/smart-merge/pr-ref-resolve.js';
import { raise as raiseIncident, readIncidents, resolve as resolveIncident } from '../kit/incident/index.js';
import { landHome, readLedger, type PrInfo } from './land-graph.js';
import { fileQueueStore, landTrainQueuePath, reconcileRepairQueue, type QueueStore, type RepairQueueUpdate } from './train/queue.js';
import { readSweepRows } from './main-cell-link.js';
import { conflictFilesOf } from './conflict-route.js';
import { coordinatorOf, landKitPolicy, reconcileIncidents, resolveOwner, type IncidentPolicy, type Refusal } from './refusal-incident.js';

import { exhaustedPrLanding } from '../autopilot/triage.js';
import { supersededPrEvidence } from '../commitment/close.js';

export const REPAIR_DOMAIN = 'repair-lane';
/** ⑤ the downstream alarm (the guardian's land_slot_wait_p50): one incident key, raised over cap × N, resolved under it. */
export const LAND_WAIT_DOMAIN = 'repair-lane-downstream';
export const LAND_WAIT_KEY = 'repair-lane:repaired-waiting-over-land-cap';
export const LAND_WAIT_OWNER = 'GUARDIAN';

export interface RepairRunDeps {
  stateRoot: string; now: Date; prs: readonly PrInfo[]; policy: RepairPolicy; incident: IncidentPolicy | null;
  overlap?(): readonly OverlapNode[];
  capsule?(t: Target): Promise<RepairOutcome>;
  completedAt?(): Date;
  behind(head: string): number | null;
  /** One repair · may be async (the live side runs each in its own child process · `policy.parallel` at once). */
  repair(t: Target, i: number): RepairOutcome | Promise<RepairOutcome>;
  /** ③ the cheap pre-sort (git merge-tree) · absent = every target normal. */
  classify?(t: Target, semanticOnHead: boolean): { cls: TargetClass; why: string };
  /** release roster P0 cells' PRs · absent = none. */
  p0?(): ReadonlySet<number>;
  /** ⑤ the land slot cap in force (the guardian's stage-slots snapshot) · null = unknown. */
  landCap?(): number | null;
  /** SMART-MERGE-SNAPSHOT-MISS: fallback branch/head lookup via `git ls-remote` when an open PR lacks `headRef` in snapshot. */
  resolveMissingBranch?(pr: PrInfo): PrRefResolveResult;
  /** Optional queue store override (tests/sims); defaults to `<stateRoot>/land-graph/train/hq-lane.queue` when present. */
  queue?: Pick<QueueStore, 'read' | 'take' | 'requeue'> & { transact?: (update: (before: string) => string | undefined) => boolean };
  post(to: string, body: string, opts?: { kind: 'request' | 'event'; deadlineAt?: string; correlationId: string; threadRef?: string }): void;
  /** REPAIR-LANE-STOP-AFTER-N: one PR comment on a head the lane gave up on (true = posted) · absent = no comment door (no row). */
  comment?(pr: number, body: string): boolean;
  rebuild?: {
    base: string;
    landed(): readonly { pr: number; cells: readonly string[] }[];
    knownCells?(): readonly string[];
    verifyLanding?(cell: string, mergedPr: number): boolean;
    close(pr: PrInfo, body: string): boolean | Promise<boolean>;
    launch(pr: PrInfo): Promise<{ id: string; existing: boolean }>;
    /** PR-REBUILD-SAY-TARGET-PATHS: the queue outcome of a submitted rebuild goal · absent = a submission is final (no retry). */
    outcome?(goalId: string): 'pending' | 'succeeded' | 'retryable' | 'removed' | 'unknown';
    failureReason?(goalId: string): string;
    /** A `retryable` goal (launch refused / failed) is submitted again after backoffMinutes × 2^(attempts−1), up to maxAttempts. */
    retry?: { maxAttempts: number; backoffMinutes: number };
  };
  synthetic?: boolean;
}
export interface RepairRunResult {
  outcome: 'ok'; targets: Target[]; outcomes: RepairOutcome[]; board: RepairBoard; cases: { opened: string[]; open: number } | null;
  /** ③ the pre-sort of this tick's whole queue. */
  byClass: Record<TargetClass, number>;
  /** ⑤ repaired → waiting for a land slot over cap × land_wait_alarm_per_cap (the guardian's case is open). */
  landAlarm: boolean;
  rebuildActions: { pr: number; action: 'closed' | 'queued' | 'already-queued' | 'requeued' | 'deferred'; evidence: string }[];
}

/** The PR-triage log's newest row per PR (class c = an `incident` row about a conflict / stale base). */
export function readTriageRows(stateRoot: string, maxLines = 2000): TriageRow[] {
  const p = join(landHome(stateRoot), 'pr-triage.jsonl');
  if (!existsSync(p)) return [];
  const last = new Map<number, TriageRow>();
  for (const l of readFileSync(p, 'utf8').split('\n').filter(Boolean).slice(-maxLines)) {
    try { const r = JSON.parse(l) as TriageRow; if (typeof r.pr === 'number' && typeof r.head === 'string') last.set(r.pr, { pr: r.pr, head: r.head, cls: String(r.cls ?? ''), why: String(r.why ?? '') }); } catch { /* a torn line */ }
  }
  return [...last.values()];
}

/**
 * Memoize `rev-list --count <head>..origin/main` per `(main, head)` across repair ticks; invalidated automatically
 * whenever `main` advances so repeated idle/same-main ticks avoid redundant `git rev-list` spawns.
 */
export function cachedBehindByMain(stateRoot: string, main: string, measure: (head: string) => number | null): { behind: (head: string) => number | null; flush: () => void } {
  const path = join(landHome(stateRoot), 'repair-behind-cache.json');
  let counts: Record<string, number> = {};
  if (main) {
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as { main?: unknown; counts?: Record<string, unknown> };
      if (parsed.main === main && parsed.counts && typeof parsed.counts === 'object') {
        for (const [k, v] of Object.entries(parsed.counts)) if (typeof v === 'number' && Number.isFinite(v)) counts[k] = v;
      }
    } catch { /* cold or corrupt cache */ }
  }
  let dirty = false;
  return {
    behind: (head: string) => {
      if (main && Object.prototype.hasOwnProperty.call(counts, head)) return counts[head]!;
      const n = measure(head);
      if (main && n !== null && Number.isFinite(n)) { counts[head] = n; dirty = true; }
      return n;
    },
    flush: () => {
      if (!dirty || !main) return;
      try {
        mkdirSync(dirname(path), { recursive: true });
        const tmp = `${path}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify({ main, counts }));
        renameSync(tmp, path);
        dirty = false;
      } catch { /* non-fatal cache write */ }
    },
  };
}

/** The writer seat of a PR for the repair lane: PR body / branch rule / cell → that seat · nobody → the policy fallback (DSP). */
export function writerOf(pr: PrInfo, ip: IncidentPolicy | null, fallback: string): { seat: string; basis: string } {
  if (!ip) return { seat: fallback, basis: 'fallback' };
  const o = resolveOwner(pr, ip);
  return o.basis === 'fallback' ? { seat: fallback, basis: 'fallback' } : o;
}

/** ⑦ The one comment on a head the lane gave up on (REPAIR-LANE-STOP-AFTER-N). */
export function needsRebuildComment(o: { head: string; behind: number | null; files: readonly string[]; attempts: number }): string {
  const files = o.files.length ? `충돌 파일 ${o.files.length}(${o.files.slice(0, 5).join(', ')}${o.files.length > 5 ? ' …' : ''})` : '충돌 파일 ?';
  return [`[수리 레인 · needs-rebuild] @${o.head.slice(0, 12)} — 이 head 에서 수리 레인이 ${o.attempts}회 main 병합에 실패해 더 시도하지 않는다.`,
    `main 보다 ${o.behind ?? '?'} 커밋 뒤 · ${files} · origin/main 에서 새 가지로 다시 올리거나 닫기 권장 · 함대 XS8 재구현 대상.`,
    '새 head 를 push 하면 수리 레인·착지 그래프가 다시 본다(REPAIR-LANE-STOP-AFTER-N).'].join('\n');
}

export function readRebuildLandings(stateRoot: string, version: string) {
  return readSweepRows(stateRoot).filter(row => row.version === version && row.mergedAt && row.cells.length).reverse();
}

export async function repairRun(d: RepairRunDeps): Promise<RepairRunResult> {
  const open = d.prs.filter(p => p.state === 'OPEN');
  const byNo = new Map(open.map(p => [p.number, p] as const));
  const rows = readRepairRows(d.stateRoot).filter(r => !!r.synthetic === !!d.synthetic);
  const record = (row: RepairRow) => { appendRepairRow(d.stateRoot, row); rows.push(row); };
  const curEngine = d.policy.engineHash;
  const tag = { ...(d.synthetic ? { synthetic: true } : {}), ...(curEngine ? { engineHash: curEngine } : {}) };
  const enrichedOpen = open.map(p => {
    if (p.headRef || p.crossRepo || (p.base !== undefined && p.base !== 'main') || !d.resolveMissingBranch) return p;
    let res: PrRefResolveResult;
    try { res = d.resolveMissingBranch(p); }
    catch (e) { res = { ok: false, pr: p.number, head: p.head, reason: 'ls-remote-failed', state: 'UNKNOWN', why: `resolveMissingBranch threw: ${String(e).slice(0, 200)}` }; }
    if (res.ok) return { ...p, headRef: res.branch, head: p.head || res.head };
    record({ at: d.now.toISOString(), pr: p.number, head: p.head || res.head || 'unknown', result: 'failed', why: `[repair-lane] snapshot-missing-branch · ls-remote fallback failed (${res.reason}): ${res.why}`.slice(0, 2000), ...tag });
    return p;
  });
  const landRows = readLedger(d.stateRoot).filter(r => !!r.synthetic === !!d.synthetic);
  // REPAIR-LANE-SEMANTIC-CACHE-INVALIDATE: only `semantic-conflict` rows written under the current smart-merge policy/engine
  // hash count as cached semantic hits; legacy rows (missing hash) or older hashes are invalidated so the head re-evaluates once.
  const semantic = new Set(
    landRows
      .filter(r => r.event === 'smart-merge' && r.result === 'semantic-conflict' && (!curEngine || r.engineHash === curEngine))
      .map(r => `${r.pr}@${r.head}`),
  );
  // ④ the event entrance: a PR·head the land graph just refused for churn goes first (after roster P0) — the trigger woke us for it.
  const wakes = readRepairWake(d.stateRoot)?.prs ?? [];
  const woken = new Set(wakes.map(x => `${x.pr}@${x.head}`));
  const freshness = new Set(wakes.filter(x => x.freshness).map(x => `${x.pr}@${x.head}`));
  const requested = new Set(wakes.filter(x => x.requested && Number.isFinite(Date.parse(x.at)) && !rows.some(r => r.pr === x.pr && r.head === x.head && Date.parse(r.at) >= Date.parse(x.at))).map(x => `${x.pr}@${x.head}`));
  let p0: ReadonlySet<number> = new Set();
  try { p0 = d.p0?.() ?? p0; } catch { /* the roster unreadable → no P0 order this tick */ }
  const since = d.now.getTime() - d.policy.windowH * 3_600_000;
  const preRebase = preRebasePlan(d.stateRoot, enrichedOpen, rows, since, d.synthetic, d.overlap);
  const qPath = landTrainQueuePath(d.stateRoot);
  const queue = d.queue ?? (!d.synthetic && existsSync(qPath) ? fileQueueStore(qPath) : null);
  const transientWaitMin = loadRepairLanePatrolPolicy()?.stallAfterMin;
  // Restore a deadline if the process stopped between writing the outcome and updating the queue.
  if (queue && transientWaitMin) {
    const latest = new Map<string, RepairRow>();
    for (const row of rows) latest.set(`${row.pr}@${row.head}`, row);
    const exclusions = excludedHeads(rows, d.policy);
    for (const p of open) {
      const key = `${p.number}@${p.head}`, row = latest.get(key);
      const at = row ? Date.parse(row.at) : NaN;
      if (row?.result !== 'transient' || !Number.isFinite(at) || exclusions.has(key)) continue;
      try { reconcileRepairQueue(queue, [{ pr: p.number, kind: 'retry-after', head: p.head, at: new Date(at + transientWaitMin * 60_000).toISOString() }]); }
      catch { /* retry on the next tick */ }
    }
  }
  if (preRebase.pending.size) for (const line of queue?.read() ?? []) {
    if (line.note.startsWith('pre-rebase bundle after #') && line.note.endsWith('head=' + byNo.get(line.pr)?.head))
      preRebase.pending.delete(line.pr);
  }
  for (const p of enrichedOpen) if (preRebase.pending.has(p.number)) woken.add(`${p.number}@${p.head}`);
  const sel = selectTargets({
    preRebase,
    prs: enrichedOpen.map(p => ({ number: p.number, head: p.head, branch: p.headRef ?? null, draft: p.draft, base: p.base, ...(p.crossRepo ? { crossRepo: true } : {}), ...(p.createdAt ? { createdAt: p.createdAt } : {}) })),
    landRows, triage: readTriageRows(d.stateRoot), repairRows: rows,
    behind: d.behind, policy: d.policy, nowMs: d.now.getTime(), p0, woken, freshness, requested,
    stateRoot: d.stateRoot,
    ...(d.classify ? { classify: (t: Target) => d.classify!(t, semantic.has(`${t.pr}@${t.head}`)) } : {}),
  });
  // ③ a · c never take a repair slot: a vanished head → its row (off the land line · close recommended) · a semantic head → the
  // rework row straight away (the writer's case below) — the ladder already said so on this head and the policy settles nothing more.
  for (const t of sel.vanished) record({ at: d.now.toISOString(), pr: t.pr, head: t.head, result: 'vanished', why: `${t.why} · ${t.clsWhy ?? ''}`.slice(0, 2000), ...tag });
  // A rework case is a mail and a repair goal, so one run opens no more of them than it repairs. The rest come in the next runs.
  for (const t of sel.semantic.slice(0, d.policy.perTickMax)) record({ preRebase: preRebase.pending.get(t.pr), at: d.now.toISOString(), pr: t.pr, head: t.head, result: 'rework', why: `pre-sort: ${t.clsWhy ?? 'semantic'} · ${t.why}`.slice(0, 2000), ...tag });
  const targets = bundleReady(queue, preRebase.groups, sel.targets);
  // ② up to policy.parallel repairs at once (each its own worktree · its focused tests on a remote host)
  const outcomes = await inParallel(targets, d.policy.parallel, async (t, i) => {
    // Selection is advisory. A hand may have claimed while this target waited for a slot.
    using reservation = reserveRepair(d.stateRoot, t.pr);
    const held = readRepairCellClaims({ stateRoot: d.stateRoot, nowMs: d.now.getTime() }).claims.get(t.pr);
    let o: RepairOutcome;
    if (!reservation || held) o = { pr: t.pr, head: t.head, result: 'transient', why: held ? 'lease-held ' + held.seat : 'repair reserved' };
    else try { o = await d.repair(t, i); } catch (e) { o = { pr: t.pr, head: t.head, result: 'failed', why: `repair threw: ${String(e).slice(0, 300)}` }; }
    const pre = preRebase.pending.get(t.pr);
    if (pre && o.result === 'rework' && d.capsule) {
      try { o = await d.capsule(t); }
      catch (e) { o = { ...o, why: 'Smart merge failed: ' + String(e) }; }
    }
    const completed = d.completedAt?.() ?? d.now;
    record({ ...(pre ? { preRebase: { ...pre, through: d.now.toISOString() } } : {}), at: completed.toISOString(), pr: o.pr, head: o.head, result: o.result, why: `${t.why}${t.cls ? ` · ${t.cls}` : ''} · ${o.why}`.slice(0, 2000), ...(o.newHead ? { newHead: o.newHead } : {}), ...tag });
    if (queue && o.result === 'transient' && transientWaitMin) {
      try { reconcileRepairQueue(queue, [{ pr: o.pr, kind: 'retry-after', head: o.head, at: new Date(completed.getTime() + transientWaitMin * 60_000).toISOString() }]); }
      catch { /* the ledger stands; a later tick can retry the queue update */ }
    }
    // Do not hold a repaired car behind the other, potentially slow, repairs in this batch.
    if (queue && o.result === 'repaired' && o.newHead) {
      try { reconcileRepairQueue(queue, [{ pr: o.pr, kind: 'repaired', oldHead: o.head, newHead: o.newHead, why: o.why }]); }
      catch { /* the ledger stands; the batch reconciliation will retry */ }
    }
    return o;
  });
  for (const o of outcomes) {
    const pr = byNo.get(o.pr);
    if (o.result === 'repaired' && pr && o.newHead) {
      const w = writerOf(pr, d.incident, d.policy.reworkOwnerFallback);
      const rc = o.receipt?.kept ? '영수 유지(자기 diff 동일)' : o.receipt?.fast ? '빠른 차선(기계적 해소 · 착지 때 pregate 재확인)' : `자기 파일 델타 → focused ${o.receipt?.focused.length ?? 0} 통과${o.receipt?.host ? `(${o.receipt.host})` : ''}`;
      try { d.post(w.seat, `[수리 레인] #${o.pr} 에 main 병합 커밋을 올렸다 ${o.head.slice(0, 8)} → ${o.newHead.slice(0, 8)} · ${rc}${o.resolved?.length ? ` · ${o.resolved.slice(0, 4).join(', ')}` : ''} · 로컬 가지는 pull 후 작업`); } catch { /* the row stands */ }
    }
  }
  // ⑤ rework cases: every open PR whose CURRENT head the lane judged semantic (one case per PR · the ladder and clock of kit/incident).
  let cases: RepairRunResult['cases'] = null;
  const ex = excludedHeads(rows, d.policy);
  // REPAIR-LANE-DIVERT-NOT-LOST: update `parked: repair-lane` lines in the train queue with `repaired` new heads or `unrepairable` reasons.
  const queueUpdates: RepairQueueUpdate[] = [];
  for (const o of outcomes) {
    if (o.result === 'repaired' && o.newHead) queueUpdates.push({ pr: o.pr, kind: 'repaired', oldHead: o.head, newHead: o.newHead, why: o.why });
  }
  for (const p of open) {
    const e = ex.get(`${p.number}@${p.head}`);
    if (e?.state === 'unrepairable') queueUpdates.push({ pr: p.number, kind: 'unrepairable', head: p.head, why: e.why });
    if (e?.state === 'needs-rebuild') queueUpdates.push({ pr: p.number, kind: 'unrepairable', label: 'needs-rebuild', head: p.head, why: e.why.replace(/^repair lane: needs-rebuild — /u, '') });
  }
  const rebuildActions: RepairRunResult['rebuildActions'] = [];
  const handled = new Set<number>();
  if (d.rebuild) {
    const port = d.rebuild;
    const candidates = open.filter(p => p.base === port.base && !p.crossRepo && ex.get(`${p.number}@${p.head}`)?.state === 'needs-rebuild');
    // A notice is scoped to a head. A rebuild submission is scoped to the original PR — a failed one (queue outcome `retryable`:
    // the launch preflight refused it · the run exited non-zero) is submitted again on the backoff, up to the policy cap.
    const submissions = new Map<string, (RepairRow & { rebuildGoal: string })[]>();
    const key = (pr: number, head: string) => `${pr}@${head}`;
    for (const r of rows) if ('rebuildGoal' in r) submissions.set(key(r.pr, r.head), [...(submissions.get(key(r.pr, r.head)) ?? []), r as RepairRow & { rebuildGoal: string }]);
    const retryDue = (n: number, head: string): { due: boolean; attempt: number; previous?: string; failure?: string } => {
      const subs = submissions.get(key(n, head)) ?? [];
      const last = subs.at(-1);
      if (!last) return { due: true, attempt: 1 };
      if (!port.outcome || !port.retry) return { due: false, attempt: subs.length };
      let o: ReturnType<NonNullable<typeof port.outcome>>;
      try { o = port.outcome(last.rebuildGoal); } catch { return { due: false, attempt: subs.length }; }
      const waitMs = port.retry.backoffMinutes * 60_000 * 2 ** (subs.length - 1);
      const due = o === 'retryable' && subs.length < port.retry.maxAttempts && d.now.getTime() - Date.parse(last.at) >= waitMs;
      return { due, attempt: subs.length + 1, previous: last.rebuildGoal, ...(o === 'retryable' && port.failureReason ? { failure: port.failureReason(last.rebuildGoal) } : {}) };
    };
    // One row per PR, head and reason: a refusal that repeats every tick is not written every tick.
    const deferred = (pr: PrInfo, reason: string) => {
      const why = `rebuild deferred: ${reason}`.slice(0, 2000);
      if (!rows.some(r => r.pr === pr.number && r.head === pr.head && r.why === why)) record({ at: d.now.toISOString(), pr: pr.number, head: pr.head, result: 'needs-rebuild', why, ...tag });
    };
    if (candidates.length) {
      try {
        const landed = port.landed();
        const knownCells = port.knownCells?.() ?? [];
        for (const pr of candidates) {
          try {
            const proof = exhaustedPrLanding(pr, landed, knownCells, port.verifyLanding);
            if (proof.length) {
              const evidence = supersededPrEvidence(proof);
              if (!await port.close(pr, evidence)) throw new Error('close refused or PR head changed');
              handled.add(pr.number);
              rebuildActions.push({ pr: pr.number, action: 'closed', evidence });
            } else {
              const due = retryDue(pr.number, pr.head);
              if (due.failure) {
                deferred(pr, due.failure);
                if (!due.due) rebuildActions.push({ pr: pr.number, action: 'deferred', evidence: due.failure });
              }
              if (!due.due) continue;
              const result = await port.launch(pr);
              const submission: RepairRow & { rebuildGoal: string } = {
                at: d.now.toISOString(), pr: pr.number, head: pr.head, result: 'needs-rebuild',
                why: `rebuild goal ${result.id}${due.previous ? ` · attempt ${due.attempt} after ${due.previous} retryable` : ''}`, rebuildGoal: result.id, ...tag,
              };
              record(submission);
              submissions.set(key(pr.number, pr.head), [...(submissions.get(key(pr.number, pr.head)) ?? []), submission]);
              rebuildActions.push({ pr: pr.number, action: result.existing ? 'already-queued' : due.previous ? 'requeued' : 'queued',
                evidence: due.previous ? `${result.id} · attempt ${due.attempt} · previous ${due.previous} retryable${due.failure ? ` · ${due.failure}` : ''}` : result.id });
            }
          } catch (error) {
            deferred(pr, String(error));
            rebuildActions.push({ pr: pr.number, action: 'deferred', evidence: String(error) });
          }
        }
      } catch (error) {
        for (const pr of candidates) {
          deferred(pr, String(error));
          rebuildActions.push({ pr: pr.number, action: 'deferred', evidence: String(error) });
        }
      }
    }
  }
  // ⑦ REPAIR-LANE-STOP-AFTER-N: one comment per PR·head. Submission rows carry rebuildGoal; notice rows record a successful comment.
  if (d.comment) {
    const noticed = new Set(rows.filter(r => r.result === 'needs-rebuild' && !('rebuildGoal' in r) && !r.why.startsWith('rebuild deferred: ')).map(r => `${r.pr}@${r.head}`));
    for (const p of open) {
      const k = `${p.number}@${p.head}`; const e = ex.get(k);
      if (e?.state !== 'needs-rebuild' || noticed.has(k) || handled.has(p.number)) continue;
      const body = needsRebuildComment({ head: p.head, behind: (() => { try { return d.behind(p.head); } catch { return null; } })(),
        files: conflictFilesOf(e.detail), attempts: rows.filter(r => r.pr === p.number && r.head === p.head && ['rework', 'red', 'failed'].includes(r.result)).length });
      let ok = false;
      try { ok = d.comment(p.number, body); } catch { ok = false; }
      if (ok) record({ at: d.now.toISOString(), pr: p.number, head: p.head, result: 'needs-rebuild', why: body.slice(0, 2000), ...tag });
    }
  }
  if (queueUpdates.length) {
    try {
      if (queue) reconcileRepairQueue(queue, queueUpdates);
    } catch { /* fail-soft: repair ledger + board remain authoritative */ }
  }
  if (d.incident && !d.synthetic) {
    const refusals: Refusal[] = []; const blocked = new Set<number>();
    for (const p of open) {
      const e = ex.get(`${p.number}@${p.head}`);
      if (e?.state === 'vanished') {
        blocked.add(p.number);
        const w = writerOf(p, d.incident, d.policy.reworkOwnerFallback);
        refusals.push({ pr: p.number, head: p.head, cls: 'content-vanished', title: p.title, owner: { seat: w.seat, basis: w.basis } as Refusal['owner'],
          coordinator: coordinatorOf(w.seat, d.incident),
          fix: `main 을 병합하면 이 PR 의 자기 diff 가 비거나 공백뿐이다(내용이 이미 main 에 있음) — 닫기 권고 · 남길 내용이 있으면 main 병합 뒤 그 내용만 push (수리 레인은 PR 을 닫지 않는다)` });
        continue;
      }
      if (e?.state === 'needs-rebuild') { blocked.add(p.number); continue; } // still blocked — the PR comment carries it, not a new case
      if (e?.state !== 'rework') continue;
      blocked.add(p.number);
      const w = writerOf(p, d.incident, d.policy.reworkOwnerFallback);
      const pretsc = e.cause === 'train-pretsc';
      refusals.push({ pr: p.number, head: p.head, cls: pretsc ? 'tsc-preflight' : 'merge-conflict', title: p.title, owner: { seat: w.seat, basis: w.basis } as Refusal['owner'],
        coordinator: coordinatorOf(w.seat, d.incident),
        fix: pretsc ? `main ⊕ 차량 사전 tsc 실패 · ${e.detail.slice(0, 400)} · 타입 오류를 수정하고 새 head 를 push`
          : `수리 레인이 main 병합을 시도했지만 의미 충돌이 남았다 — ${e.why.slice(0, 400)} · origin/main 을 병합해 같은 키·자기 파일 충돌을 직접 정하고 push` });
    }
    const t = reconcileIncidents({ stateRoot: d.stateRoot, policy: d.incident, now: d.now, refusals, domain: REPAIR_DOMAIN,
      openPrs: new Map(open.map(p => [p.number, p.head] as const)), stillBlocked: blocked,
      post: (to, body, o) => { try { d.post(to, body, { ...o, kind: o.kind ?? 'event' }); } catch { /* the case row stands */ } } });
    cases = { opened: t.opened, open: t.open };
  }
  const settled = sel.targets.length - targets.length + outcomes.filter(o => o.result !== 'transient').length;
  const openHeads = new Map(open.map(p => [p.number, p.head] as const));
  const board = boardOf(rows, openHeads, Math.max(0, sel.waiting - settled), d.policy, d.now, {
    ...(sel.fleetClaimed.length ? { fleetClaimed: sel.fleetClaimed } : {}),
    ...(sel.leaseReadNote ? { leaseNote: sel.leaseReadNote } : {}),
  });
  const minutes = rows.flatMap(r => r.preRebase && r.result === 'repaired' && r.newHead && Date.parse(r.at) >= since
    ? [(Date.parse(r.at) - Date.parse(r.preRebase.landedAt)) / 60_000] : []).filter(m => m >= 0).sort((a, b) => a - b);
  const n = minutes.length;
  board.preRebase = { samples: n, p50Minutes: n ? (minutes[Math.floor((n - 1) / 2)]! + minutes[Math.floor(n / 2)]!) / 2 : null };
  // ⑤ the next bottleneck: repaired heads waiting for a land slot vs the land slot cap (the slot policy itself is the guardian's)
  let landCap: number | null = null;
  try { landCap = d.landCap?.() ?? null; } catch { landCap = null; }
  // a repaired draft is not waiting for a land slot (REPAIR-LANE-SKIP-DRAFTS) — count only heads that can land
  board.landWait = { repairedWaiting: repairedWaiting(rows, new Map(open.filter(p => !p.draft).map(p => [p.number, p.head] as const))), landCap };
  const landAlarm = landCap !== null && board.landWait.repairedWaiting > landCap * d.policy.landWaitAlarmPerCap;
  if (d.incident && !d.synthetic) {
    const k = landKitPolicy(d.incident);
    if (k) {
      const io = { stateRoot: d.stateRoot, policy: k, domain: LAND_WAIT_DOMAIN,
        notify: (n: { kind: string; to: string; body: string; deadlineAt?: string; key: string; mailKind?: 'event' | 'request'; threadRef?: string }) => {
          if (n.kind === 'mail') {
            try { d.post(n.to, n.body, { kind: n.mailKind ?? 'event', ...(n.deadlineAt ? { deadlineAt: n.deadlineAt } : {}), correlationId: n.key, ...(n.threadRef ? { threadRef: n.threadRef } : {}) }); } catch { /* the case row stands */ }
          }
        } };
      try {
        if (landAlarm) raiseIncident(io, { key: LAND_WAIT_KEY, owner: LAND_WAIT_OWNER, by: 'loop:train-manager/repair-lane', severity: 'P2',
          detail: `수리됨 → 착지 대기 ${board.landWait.repairedWaiting} > land slot cap ${landCap} × ${d.policy.landWaitAlarmPerCap} — 수리 레인 처리량이 착지 슬롯에서 막힘 (land_slot_wait_p50 · graphs/policies/stage-slots.yaml stages.land)` }, d.now);
        else if (readIncidents(io).some(i => i.key === LAND_WAIT_KEY && i.state !== 'resolved')) resolveIncident(io, LAND_WAIT_KEY, { by: 'loop:train-manager/repair-lane', why: `수리됨 → 착지 대기 ${board.landWait.repairedWaiting} ≤ cap ${landCap ?? '?'} × ${d.policy.landWaitAlarmPerCap}` }, d.now);
      } catch { /* fail-soft: the board line carries the numbers */ }
    }
  }
  if (!d.synthetic) writeRepairBoard(d.stateRoot, board);
  return { outcome: 'ok', targets, outcomes, board, cases, byClass: sel.byClass, landAlarm, rebuildActions };
}
