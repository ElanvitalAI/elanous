// LOOP-TICK-BUDGET-INCREMENTAL — the review loop's observe on the shared tick budget (kit/loop-tick-budget).
//
// S: 12-09 observe re-measured the receipt identity (git rev-parse · merge-base · diff · patch-id) of every waiting head and of the
//    settled heads of the same PRs on EVERY tick — 20–38 min at HQ load 70+ → killed at the 30-min run timeout → nothing kept → the
//    next tick started over (livelock), while last-tick.json stayed frozen.
// C: identity facts are pure functions of the heads, yet lived only in a per-process memo; the walk had no budget, no checkpoint.
// A: an identity memo under the agent home (heads → identity key · head pairs → same?) written after every item · the waits are
//    walked as tick items (fingerprint = head ⊕ trainRepo ⊕ the PR's settled/run/other-wait heads — card/ledger facts, no git) in
//    priority order inside the YAML budget · a wait whose identity facts are not measured yet is deferred (counted waiting, never
//    planned on a guessed key) · the plan reads the memo only (zero git) · back-pressure → one line per hour to COS.
// 세 얼굴: 관측 = <home>/tick-progress.json (heartbeat per item) ⊕ <home>/identity-memo.json ⊕ the observe facts line /
//          판단 근거 = graphs/policies/loop-tick-budget.yaml ⊕ agent.yaml identity_memo_ttl_min / 수복과 인계 = deferred waits carry
//          over by fingerprint · back-pressure line to COS (capacity owner).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { backPressureLine, loadTickBudgetPolicy, readTickProgress, runBudgetedTick, type TickBudgetPolicy, type TickItem, type TickOutcome } from '../../kit/loop-tick-budget/index.js';
import type { ReviewLoopState, ReviewWait } from '../../kit/review-loop/index.js';

export interface IdentityDoors {
  sameIdentity?(pr: number, oldHead: string, newHead: string, verdict?: string, repo?: string): boolean;
  identityKey?(pr: number, head: string, repo?: string): string | null;
}

interface MemoFile {
  v: 1;
  key: Record<string, { v: string | null; at: number }>;
  same: Record<string, { v: boolean; at: number }>;
  authors?: Record<string, { v: readonly string[] | null; at: number; tickId: string }>;
}
const kKey = (head: string, repo?: string) => `${head.toLowerCase()}|${repo ?? ''}`;
const sKey = (oldHead: string, newHead: string, verdict?: string, repo?: string) => `${oldHead.toLowerCase()}|${newHead.toLowerCase()}|${verdict ?? ''}|${repo ?? ''}`;

/** Identity facts that outlive the tick process. `warm` measures on a miss (live doors) and stores · `cached` never measures. */
export function identityMemo(file: string, live: IdentityDoors & {
  authorFamilies?(pr: number, head: string, repo?: string, timeoutMs?: number): readonly string[] | null;
}, o: { ttlMs: number; missTtlMs?: number; now: () => number; keep?: number; tickId?: string; previousTickId?: string }) {
  let m: MemoFile;
  try { const j = JSON.parse(readFileSync(file, 'utf8')) as MemoFile; m = j?.v === 1 && j.key && j.same ? j : { v: 1, key: {}, same: {} }; } catch { m = { v: 1, key: {}, same: {} }; }
  const fresh = (at: number) => o.now() - at < o.ttlMs;
  // an unmeasured head (null · a gone head · a failed read) is kept briefly, then measured again (the plan keys it by head meanwhile)
  const freshKey = (e: { v: unknown; at: number }, now = o.now()) => now - e.at < (e.v === null ? o.missTtlMs ?? o.ttlMs : o.ttlMs);
  const save = () => {
    const keep = o.keep ?? 5000;
    const trim = <V extends { at: number }>(r: Record<string, V>, keepEntry: (entry: V) => boolean = entry => fresh(entry.at)) =>
      Object.fromEntries(Object.entries(r).filter(([, entry]) => keepEntry(entry)).sort((a, b) => a[1].at - b[1].at).slice(-keep));
    const authors = trim(m.authors ?? {}, entry => fresh(entry.at) || (entry.v === null && entry.tickId === o.previousTickId));
    m = { v: 1, key: trim(m.key), same: trim(m.same), authors };
    if (!existsSync(dirname(file))) mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(m)); renameSync(tmp, file);
  };
  const warm: Required<IdentityDoors> = {
    identityKey(pr, head, repo) {
      const hit = m.key[kKey(head, repo)];
      if (hit && freshKey(hit)) return hit.v;
      const v = live.identityKey?.(pr, head, repo) ?? null;
      m.key[kKey(head, repo)] = { v, at: o.now() };
      return v;
    },
    sameIdentity(pr, oldHead, newHead, verdict, repo) {
      if (oldHead.toLowerCase() === newHead.toLowerCase()) return true;
      const hit = m.same[sKey(oldHead, newHead, verdict, repo)];
      if (hit && fresh(hit.at)) return hit.v;
      const v = live.sameIdentity?.(pr, oldHead, newHead, verdict, repo) === true;
      m.same[sKey(oldHead, newHead, verdict, repo)] = { v, at: o.now() };
      return v;
    },
  };
  const cached: Required<IdentityDoors> = {
    identityKey: (_pr, head, repo) => { const hit = m.key[kKey(head, repo)]; return hit && freshKey(hit) ? hit.v : null; },
    sameIdentity: (_pr, oldHead, newHead, verdict, repo) => {
      if (oldHead.toLowerCase() === newHead.toLowerCase()) return true;
      const hit = m.same[sKey(oldHead, newHead, verdict, repo)]; return !!hit && fresh(hit.at) && hit.v;
    },
  };
  /** Every identity fact the plan reads for this wait is in the memo (no guessed key). */
  const complete = (w: ReviewWait, pairs: readonly { old: string; verdict?: string }[]): boolean => {
    if (!live.identityKey && !live.sameIdentity) return true;
    if (live.identityKey) { const hit = m.key[kKey(w.head, w.trainRepo)]; if (!hit || !freshKey(hit)) return false; }
    return !live.sameIdentity || pairs.every(p => p.old.toLowerCase() === w.head.toLowerCase() || (() => { const hit = m.same[sKey(p.old, w.head, p.verdict, w.trainRepo)]; return !!hit && fresh(hit.at); })());
  };
  const authorKey = (w: Pick<ReviewWait, 'pr' | 'head' | 'trainRepo'>) => `${w.pr}@${kKey(w.head, w.trainRepo)}`;
  const families = (w: Pick<ReviewWait, 'pr' | 'head' | 'trainRepo'>, now = o.now()): readonly string[] | null | undefined => {
    const hit = m.authors?.[authorKey(w)];
    // Always yield the tick after a failed lookup, even if a delayed wake exceeded the miss TTL.
    return hit && (freshKey(hit, now) || (hit.v === null && hit.tickId === o.previousTickId)) ? hit.v : undefined;
  };
  const warmAuthor = (w: Pick<ReviewWait, 'pr' | 'head' | 'trainRepo'>, timeoutMs: number) => {
    if (!live.authorFamilies || families(w) !== undefined) return;
    let v: readonly string[] | null;
    try { v = live.authorFamilies(w.pr, w.head, w.trainRepo, timeoutMs); } catch { v = null; }
    // Checkpoint failures too: an expensive miss must yield the next tick to the rest of the queue.
    (m.authors ??= {})[authorKey(w)] = { v, at: o.now(), tickId: o.tickId ?? '' };
  };
  return { warm, cached, save, complete, families, warmAuthor };
}

/** The heads a wait is compared with by the plan: runs ⊕ settled rows ⊕ other waits of the same PR. */
export function comparePairs(w: ReviewWait, st: Pick<ReviewLoopState, 'runs' | 'settled'>, waits: readonly ReviewWait[]): { old: string; verdict?: string }[] {
  const pairs: { old: string; verdict?: string }[] = [];
  for (const r of st.runs) if (r.pr === w.pr) pairs.push({ old: r.head });
  for (const r of Object.values(st.settled)) if (r.pr === w.pr) pairs.push({ old: r.head, verdict: r.verdict });
  for (const o of waits) if (o !== w && o.pr === w.pr) pairs.push({ old: o.head });
  return pairs;
}

export interface BudgetedWaits {
  readonly deadlineMs: number;
  readonly ready: ReviewWait[];
  readonly deferred: ReviewWait[];
  readonly outcome: TickOutcome | null;
  readonly line: string;
  readonly backPressure: string | null;
}

/** Walk the waits as tick items inside the budget, warming the identity memo; split ready (memo complete) from deferred. */
export async function budgetWaits(o: {
  readonly home: string; readonly agent: string; readonly waits: readonly ReviewWait[]; readonly st: ReviewLoopState;
  readonly memo: ReturnType<typeof identityMemo>; readonly rank: (w: ReviewWait) => number; readonly now: () => number; readonly tickId: string;
  readonly policy?: TickBudgetPolicy;
  readonly startedMs: number;
  readonly needsAuthor?: (w: ReviewWait) => boolean;
  readonly allowColdAuthor?: boolean;
}): Promise<BudgetedWaits> {
  let policy: TickBudgetPolicy;
  try {
    policy = o.policy ?? loadTickBudgetPolicy(o.agent);
  } catch (e) {
    return { deadlineMs: o.startedMs, ready: [], deferred: [...o.waits], outcome: null,
      line: `틱 예산 정책 읽기 실패 — 다음 틱으로 이월 (${String(e).slice(0, 80)})`, backPressure: null };
  }
  const deadlineMs = o.startedMs + policy.budgetMs;
  const pairsOf = new Map(o.waits.map(w => [w, comparePairs(w, o.st, o.waits)] as const));
  // REVIEW-DEFER-MEMO-EXPIRY (12-10 05:2x: 10 waits deferred every tick since 12-07 — their memo facts expired (TTL) while their
  // fingerprint never changed, so the incremental tick never measured them again · review running 0): a wait done with this very
  // fingerprint whose memo is incomplete now is dirty again (one re-measure per expiry · a new wait is dirty anyway).
  const doneBefore = readTickProgress(join(o.home, 'tick-progress.json'))?.done ?? {};
  const identityComplete = (w: ReviewWait) => o.memo.complete(w, pairsOf.get(w)!);
  const complete = (w: ReviewWait) => identityComplete(w)
    && (!o.needsAuthor?.(w) || o.memo.families(w) !== undefined);
  const items = o.waits.map(w => {
    const key = `${w.pr}@${w.head.toLowerCase()}|${w.trainRepo ?? ''}`;
    const base = pairsOf.get(w)!.map(p => `${p.old.slice(0, 12)}:${p.verdict ?? ''}`).sort().join(',');
    const expired = doneBefore[key] === base && !complete(w);
    return { key, fingerprint: expired ? `${base}|memo-miss@${o.tickId}` : base,
    rank: o.rank(w), since: w.since, wait: w } satisfies TickItem & { wait: ReviewWait };
  });
  const outcome = await runBudgetedTick({
    items, file: join(o.home, 'tick-progress.json'), policy: { ...policy, budgetMs: Math.max(0, deadlineMs - o.now()) }, tickId: o.tickId, now: o.now,
    work: (item) => {
      const w = item.wait;
      o.memo.warm.identityKey(w.pr, w.head, w.trainRepo);
      for (const p of pairsOf.get(w)!) o.memo.warm.sameIdentity(w.pr, p.old, w.head, p.verdict, w.trainRepo);
      const remainingMs = deadlineMs - o.now();
      if (remainingMs > 0 && o.needsAuthor?.(w)) o.memo.warmAuthor(w, remainingMs);
      o.memo.save(); // checkpoint the measured facts before the kit checkpoints the item
    },
  });
  const ready: ReviewWait[] = []; const deferred: ReviewWait[] = [];
  for (const w of o.waits) ((o.allowColdAuthor ? identityComplete(w) : complete(w)) ? ready : deferred).push(w);
  const line = `틱 예산 ${Math.round(policy.budgetMs / 1000)}s · 변경 ${outcome.dirty}/${o.waits.length} · 이번 틱 측정 ${outcome.processed.length} · 미측정 이월 ${deferred.length}`;
  return { deadlineMs, ready, deferred, outcome, line, backPressure: backPressureLine(o.agent, outcome) };
}
