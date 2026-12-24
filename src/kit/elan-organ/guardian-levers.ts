// kit/elan-organ/guardian-levers — GUARDIAN-ACT-BODY (0.4.18 P0 · 대표 12-17 20:4x «수호자 왜 응답 안 하죠? 근본 결함 아닌가»).
//
// S: 12-17 OP sent GUARDIAN four request orders (#419157 harness Pod pool 3/3 · #419782 grok review binary · #420088 rail regular2h
//    downgrade · #420444 the nudge). None carried a ref, so the mail act door (kit/mail-act-door · doors/resource.yaml) never matched and
//    the voice (one LLM turn) answered «경로 기록과 손 증설 제안을 실행한다» — nothing moved. The guardian had no act door for any of
//    the three: the same «coordinator without a body» TC · TRAIN-MANAGER · JUDGE-BUTLER had until today.
// C: the act-door contract exists (coordinator-authority.yaml `mode: act` · act-doors.ts runActDoor: hourly cap · refusal memory · one
//    act row per pull) and the mail → door map exists (structured refs, never the prose). What was missing: the levers themselves.
// A: two act levers ⊕ one observe proposal, each pure over ports, pulled by ONE runner (pullGuardianLever): authority door (organs.guardian) → the lever's own
//    snapshot written as the undo file FIRST ('wx') → runActDoor (cap · refusal memory · act row) → the lever → an immediate machine
//    verify read. Ranges = graphs/policies/guardian-levers.yaml (the values stay in their ledgers).
//    harness-pod-pool-resize — OBSERVE only (#47535 r1f scope cut): queue depth ≥ queue_min with a COMPLETE pool measurement → a
//      proposal line (first member cap + cap_step ≤ cap_max) · never written here (the write = GUARDIAN-POD-POOL-GATE-WIRE).
//    rail-downgrade-guard — the rail itself refuses an older main target (rail run · RAIL-REGULAR-DOWNGRADE · fail closed); this lever
//      re-pulls main's newest (rail.now) when the last rail was such a refusal inside refusal_window_min (nothing to undo · a request).
//    review-bin-supply — a reviewer whose ACP binary is missing on the review host is put out of the mix for the review loop's own
//      overload_cool_min (its overload exclusion · never the last reviewer standing · undo = the previous overload entry).
// 세 얼굴: 관측 = <state>/elan/organs/guardian/acts.jsonl ⊕ undo/<lever>-<at>-snapshot.json ⊕ the CLI / door reply / 판단 근거 =
//   guardian-levers.yaml ⊕ coordinator-authority.yaml organs.guardian ⊕ the facts each lever read (backpressure · host contexts · rail
//   ledger · review-loop state) / 수복과 인계 = the snapshot restores the value · a refusal is a reply with its reason and act 0 · the
//   hour's refusal memory and breaker are runActDoor's.
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { actsPath, loadActDoors, readActs, runActDoor, type ActDoor, type ActRow } from './act-doors.js';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';
import type { ReviewSwapState } from './rx-levers-bodies.js';

const MIN_MS = 60_000; // not-policy: unit conversion
export const GUARDIAN_ORGAN = 'guardian';
export const GUARDIAN_LEVERS = ['rail-downgrade-guard', 'review-bin-supply', 'harness-pod-pool-gate'] as const;
/** #47535 r1f (OP 22:0x scope cut): the Pod pool is OBSERVE-only here — measured and proposed, never written (no act door · no write ·
 *  no undo · no lock). The write joins GUARDIAN-POD-POOL-GATE-WIRE with a shared atomic config door. */
export const GUARDIAN_OBSERVE = ['harness-pod-pool-resize'] as const;
export type GuardianLeverId = typeof GUARDIAN_LEVERS[number];
const POLICY_PATH = join(import.meta.dir, '../../../graphs/policies/guardian-levers.yaml');

export interface GuardianLeverPolicy {
  readonly podPool: { readonly queueMin: number; readonly capStep: number; readonly capMax: number };
  readonly rail: { readonly refusalWindowMin: number };
}
/** Parse the range pack (refused with every reason). */
export function parseGuardianLeverPolicy(raw: unknown): { policy: GuardianLeverPolicy | null; errors: string[] } {
  const errors: string[] = [];
  const d = raw as { schema?: unknown; pod_pool?: Record<string, unknown>; rail?: Record<string, unknown> } | null;
  if (!d || d.schema !== 'guardian-levers@1') return { policy: null, errors: ['schema must be guardian-levers@1'] };
  const int = (v: unknown, k: string, min = 1): number => { if (typeof v !== 'number' || !Number.isInteger(v) || v < min) { errors.push(`${k} must be an integer ≥ ${min}`); return 0; } return v; };
  const queueMin = int(d.pod_pool?.queue_min, 'pod_pool.queue_min'); const capStep = int(d.pod_pool?.cap_step, 'pod_pool.cap_step');
  const capMax = int(d.pod_pool?.cap_max, 'pod_pool.cap_max'); const win = int(d.rail?.refusal_window_min, 'rail.refusal_window_min');
  return errors.length ? { policy: null, errors } : { policy: { podPool: { queueMin, capStep, capMax }, rail: { refusalWindowMin: win } }, errors };
}
export function loadGuardianLeverPolicy(path = POLICY_PATH): GuardianLeverPolicy {
  const r = parseGuardianLeverPolicy((require('yaml') as typeof import('yaml')).parse(readFileSync(path, 'utf8')));
  if (!r.policy) throw new Error(`guardian-levers.yaml refused: ${r.errors.join(' · ')}`);
  return r.policy;
}

/** One lever: what the undo needs (read BEFORE the act) · the act · the machine read after it. */
export interface GuardianLever {
  /** the coordinate the act changes (the act row's version · the refusal memory key) */
  readonly target: string;
  snapshot(): unknown;
  /** `ctx.record` (#47535 r1c): write the undo record of what this pull is about to change — called INSIDE the write's critical section
   *  BEFORE the write · false = the record could not be made durable → the lever must not write (act 0) */
  pull(ctx?: PullCtx): { readonly ok: boolean; readonly why: string };
  verify(): { readonly ok: boolean; readonly why: string };
}
export interface PullCtx { record(applied: unknown): boolean }

// ── harness-pod-pool-resize ──────────────────────────────────────────────────────────────────────────────────────────────────────

interface PoolPart { readonly context: string; readonly host: string | null; readonly cap: number | null; readonly reg: string | null }
const PART_RE = /^([^@:#,\s]+)(?:@([^:#,\s]+))?(?::(\d+))?(?:#(\S+))?$/u;
/** Pure: the spec's members as written (null = a part this lever cannot read — never rewritten). */
export function parsePoolParts(spec: string): PoolPart[] | null {
  const parts = spec.split(',').map(s => s.trim()).filter(Boolean);
  const out: PoolPart[] = [];
  for (const p of parts) { const m = PART_RE.exec(p); if (!m) return null; out.push({ context: m[1]!, host: m[2] ?? null, cap: m[3] === undefined ? null : Number(m[3]), reg: m[4] ?? null }); }
  return out.length ? out : null;
}
export const poolSpecOf = (parts: readonly PoolPart[]): string =>
  parts.map(p => `${p.context}${p.host ? `@${p.host}` : ''}${p.cap === null ? '' : `:${p.cap}`}${p.reg ? `#${p.reg}` : ''}`).join(',');

export interface Backpressure { readonly queueDepth: number | null; readonly launchBudget: number | null; readonly reasons: readonly string[] }
/** #47535 r1 must 2 — Pure: the backpressure JSON line → a reading, or null when any required field is missing / malformed (launchBudget
 *  number · reasons string[] · signals.queueDepth number) — a partial read is never «healthy». */
export function parseBackpressure(out: string): Backpressure | null {
  const line = out.trim().split('\n').map(l => l.trim()).filter(l => l.startsWith('{')).at(-1);
  if (!line) return null;
  let j: { launchBudget?: unknown; reasons?: unknown; signals?: { queueDepth?: unknown } };
  try { j = JSON.parse(line) as typeof j; } catch { return null; }
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  if (!num(j.launchBudget) || !num(j.signals?.queueDepth) || !Array.isArray(j.reasons) || !j.reasons.every(x => typeof x === 'string')) return null;
  return { queueDepth: j.signals!.queueDepth as number, launchBudget: j.launchBudget, reasons: j.reasons as string[] };
}

export interface PodPoolPorts {
  readSpec(): string | null;
  backpressure(): Backpressure | null;
}

/** Pure: the next spec, or why not. Never raises a cap over a pool it cannot measure (act blind = never). */
export function podPoolPlan(spec: string | null, bp: Backpressure | null, pol: GuardianLeverPolicy['podPool']):
  { readonly ok: true; readonly next: string; readonly why: string } | { readonly ok: false; readonly why: string } {
  if (!spec) return { ok: false, why: 'harness.podPool unset — no pool to resize' };
  const parts = parsePoolParts(spec);
  if (!parts) return { ok: false, why: `harness.podPool «${spec}» unreadable — not rewritten` };
  if (!bp) return { ok: false, why: 'harness queue backpressure unreadable — act 0 (never resize blind)' };
  // #47535 OP 12-17 21:xx: the member context names the LAUNCH kubeconfig (the HQ's local pool-msb1 → https://msb1:6550 · pod-command-job)
  // — never a context on the member host. A pool / unknown reason is a measurement fault (HARNESS-BACKPRESSURE-REMOTE-CONTEXT), not a
  // cap problem and not a reason to rename the member: act 0 with the reason.
  const partial = bp.reasons.filter(r => r.startsWith('pod-pool:') || r.startsWith('unknown:'));
  if (partial.length) return { ok: false, why: `pool measurement incomplete (${partial.join(' · ')}) — act 0 (never resize blind · a measurement fault is not a cap problem)` };
  if (bp.queueDepth === null) return { ok: false, why: 'queue depth unmeasured — act 0' };
  if (bp.queueDepth < pol.queueMin) return { ok: false, why: `queue depth ${bp.queueDepth} < ${pol.queueMin} — no resize needed` };
  const next = parts.map(p => ({ ...p }));
  const i = next.findIndex(p => (p.cap ?? 0) < pol.capMax);
  if (i < 0) return { ok: false, why: `every member at cap_max ${pol.capMax} — the next lever is more pool members (spot pool · TC/OP)` };
  const from = next[i]!.cap; const to = Math.min(pol.capMax, (from ?? 0) + pol.capStep);
  (next[i] as { cap: number | null }).cap = to;
  return { ok: true, next: poolSpecOf(next), why: `queue depth ${bp.queueDepth} ≥ ${pol.queueMin} → ${next[i]!.context} cap ${from ?? 'default'} → ${to} (≤ ${pol.capMax})` };
}

/** Observe-only: the plan as one proposal line (never written · the reader decides) · ok = a change is proposed. */
export function podPoolProposal(ports: PodPoolPorts, pol: GuardianLeverPolicy['podPool']): { readonly ok: boolean; readonly why: string } {
  const spec = ports.readSpec();
  const plan = podPoolPlan(spec, ports.backpressure(), pol);
  return plan.ok ? { ok: true, why: `제안(observe · 쓰기 없음): ${plan.why} · harness.podPool ${spec} → ${plan.next}` } : { ok: false, why: `제안 없음(observe): ${plan.why}` };
}

// ── rail-downgrade-guard ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface RailRow { readonly rc: number | null; readonly detail: string | null; readonly endedAt: string | null; readonly requestedAt: string | null }
export interface RailPorts {
  lastRail(): RailRow | null;
  /** emit rail.now (the rail graph's event door) · ok = accepted */
  railNow(why: string): { readonly ok: boolean; readonly line: string };
}
export function railDowngradeLever(ports: RailPorts, pol: GuardianLeverPolicy['rail'], now: Date, why: string): GuardianLever {
  let last: RailRow | null = null;
  return {
    target: 'rail.now',
    snapshot: () => { last = ports.lastRail(); return { lastRail: last, note: 'a request event — nothing to undo' }; },
    pull: () => {
      if (!last) return { ok: false, why: 'rail ledger unreadable — act 0' };
      const at = Date.parse(last.endedAt ?? last.requestedAt ?? '');
      if (!/old target refused/u.test(last.detail ?? '')) return { ok: false, why: `last rail rc=${last.rc ?? '?'} «${(last.detail ?? '').slice(0, 120)}» is not an old-target refusal — the guard in rail run holds (fail closed) · nothing to re-pull` };
      if (!Number.isFinite(at) || now.getTime() - at > pol.refusalWindowMin * MIN_MS) return { ok: false, why: `the old-target refusal is older than ${pol.refusalWindowMin} min — a later rail owns it` };
      const r = ports.railNow(`guardian rail-downgrade-guard: ${why}`.slice(0, 200));
      return r.ok ? { ok: true, why: `last rail refused an older target (${(last.detail ?? '').slice(0, 120)}) → rail.now re-pulls main's newest · ${r.line}` } : { ok: false, why: `rail.now refused: ${r.line}` };
    },
    verify: () => ({ ok: true, why: 'rail.now accepted — the next rail row (eln rail ledger) carries the install at main\'s newest' }),
  };
}

// ── review-bin-supply ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** #47535 r1 must 1: the review-loop state is changed ONLY inside the lock every review-loop writer holds (withReviewLoopStateLock) —
 *  the fresh read, the «last reviewer» decision and the write are one critical section · null = lock busy / state unreadable. */
export interface ReviewMixPorts {
  readonly reviewers: readonly string[];
  /** overload_streak_max · overload_cool_min — the loop's own agent.yaml policies */
  policy(): { streakMax: number; coolMin: number } | null;
  /** a read for the undo record only (never the decision) */
  read(): ReviewSwapState | null;
  /** read → decide → write under the review-loop state lock · `next` null = no write */
  update<T>(fn: (s: ReviewSwapState) => { readonly next: ReviewSwapState | null; readonly out: T }): { readonly out: T } | { readonly busy: string };
  /** is the reviewer's ACP binary missing on this host? true · false (present → never excluded) · null = cannot tell (not an ACP reviewer) */
  binaryMissing(reviewer: string): { readonly missing: boolean | null; readonly why: string };
}

type OverloadEntry = { streak: number; lastAt: string };
export interface ReviewBinApplied { readonly reviewer: string; readonly before: OverloadEntry | null; readonly wrote: OverloadEntry }
export function reviewBinLever(ports: ReviewMixPorts, reviewer: string | null, now: Date): GuardianLever {
  const who = (reviewer ?? '').trim();
  return {
    target: `review-mix:${who || '?'}`,
    snapshot: () => { const s = ports.read(); return { reviewer: who, overload: s ? s.overload[who] ?? null : 'unreadable' }; },
    pull: (ctx) => {
      if (!who) return { ok: false, why: 'no reviewer named — ref lever:review-bin-supply:<reviewer>' };
      if (!ctx) return { ok: false, why: 'no undo recorder — act 0 (the in-lock undo record is required before the write)' };
      if (!ports.reviewers.includes(who)) return { ok: false, why: `${who} is not a mix reviewer (${ports.reviewers.join(' · ')})` };
      const bin = ports.binaryMissing(who);
      if (bin.missing !== true) return { ok: false, why: `${who}: ACP binary ${bin.missing === false ? 'present' : 'not verifiable'} here (${bin.why}) — not excluded` };
      const pol = ports.policy();
      if (!pol) return { ok: false, why: 'review-loop policies unreadable (overload_streak_max · overload_cool_min)' };
      const nowMs = now.getTime();
      const r = ports.update<{ ok: boolean; why: string }>(s => {
        const out = (x: string) => { const v = s.overload[x]; return !!v && v.streak >= pol.streakMax && nowMs - Date.parse(v.lastAt) < pol.coolMin * MIN_MS; };
        if (out(who)) return { next: null, out: { ok: false, why: `${who} already out of the mix (overload until +${pol.coolMin} min)` } };
        const left = ports.reviewers.filter(x => x !== who && !out(x));
        if (!left.length) return { next: null, out: { ok: false, why: `${who} is the last reviewer standing — not excluded (supply the binary · TC)` } };
        const wrote = { streak: Math.max(s.overload[who]?.streak ?? 0, pol.streakMax), lastAt: now.toISOString() };
        const applied: ReviewBinApplied = { reviewer: who, before: s.overload[who] ? { ...s.overload[who]! } : null, wrote };
        // #47535 r1c: the undo record first (durable · wx ⊕ fsync), then the write — a record that fails = no write (act 0)
        if (!ctx.record(applied)) return { next: null, out: { ok: false, why: 'undo record (applied) could not be written — act 0 (nothing changed)' } };
        return { next: { ...s, overload: { ...s.overload, [who]: wrote } },
          out: { ok: true, why: `${who} out of the review mix for ${pol.coolMin} min (ACP binary missing: ${bin.why}) → the next pick takes ${left.join(' / ')}` } };
      });
      return 'busy' in r ? { ok: false, why: `review-loop state: ${r.busy} — act 0 (next pull retries)` } : r.out;
    },
    verify: () => { const s = ports.read(); const v = s?.overload[who]; return { ok: !!v && v.lastAt === now.toISOString(), why: `review-loop overload[${who}] = ${v ? `${v.streak}@${v.lastAt}` : 'none'}` }; },
  };
}

/** The undo of review-bin-supply (#47535 r1b must 2): under the same lock, restore the entry recorded INSIDE the write — only while
 *  the value this pull wrote is still there (another writer's later entry is never erased) · { ok, why }. */
export function undoReviewBin(ports: ReviewMixPorts, a: ReviewBinApplied): { readonly ok: boolean; readonly why: string } {
  const r = ports.update<{ ok: boolean; why: string }>(s => {
    const cur = s.overload[a.reviewer];
    if (!cur || cur.streak !== a.wrote.streak || cur.lastAt !== a.wrote.lastAt) return { next: null, out: { ok: false, why: `overload[${a.reviewer}] changed since the pull (${cur ? `${cur.streak}@${cur.lastAt}` : 'none'}) — not restored` } };
    const overload = { ...s.overload };
    if (a.before) overload[a.reviewer] = a.before; else delete overload[a.reviewer];
    return { next: { ...s, overload }, out: { ok: true, why: `overload[${a.reviewer}] restored to ${a.before ? `${a.before.streak}@${a.before.lastAt}` : 'none'}` } };
  });
  return 'busy' in r ? { ok: false, why: r.busy } : r.out;
}

export function liveReviewMixPorts(stateRoot: string): ReviewMixPorts {
  const b = require('./rx-levers-bodies.js') as typeof import('./rx-levers-bodies.js');
  const base = b.liveReviewSwapPorts(stateRoot);
  return {
    reviewers: base.reviewers, policy: base.policy, read: base.read,
    update: (fn) => {
      try {
        return base.locked!(() => {
          const s = base.read();
          if (!s) return { busy: 'state unreadable' } as const;
          const r = fn(s);
          if (r.next && !base.write(r.next)) return { busy: 'state write failed' } as const;
          return { out: r.out };
        });
      } catch (e) { return { busy: (e instanceof Error ? e.message : String(e)).slice(0, 120) }; }
    },
    binaryMissing: (reviewer) => {
      // the mix reviewer → its ACP backend (an id the registry does not know = not an ACP reviewer → cannot tell)
      const backendId = reviewer.replace(/-acp$/u, '');
      try {
        const { getAcpBackend } = require('../../acp/backend-registry.js') as typeof import('../../acp/backend-registry.js');
        const { resolveAcpBinPath } = require('../../acp/client.js') as typeof import('../../acp/client.js');
        const spec = getAcpBackend(backendId, { skipEnvGate: true });
        const bin = resolveAcpBinPath(spec);
        return bin.ok ? { missing: false, why: `${spec.id} resolves` } : {
          missing: bin.status === 'binary-missing' || bin.status === 'configured-missing' ? true : null,
          why: `${spec.id} ${bin.status}${bin.detail ? `: ${String(bin.detail).slice(0, 100)}` : ''}`,
        };
      } catch (e) { return { missing: null, why: `no ACP backend for ${reviewer} (${(e instanceof Error ? e.message : String(e)).slice(0, 80)})` }; }
    },
  };
}

/** Reconcile local review results with the guardian's binary-missing door. */
export function reconcileReviewBinFailures(stateRoot: string, reviewer: string, now = new Date()): GuardianPullResult | null {
  const release = tryAdvisoryFileLock(join(stateRoot, 'elan', 'organs', 'guardian', '.review-bin-failures.lock'));
  if (!release) return null;
  try {
    const { liveReviewerRuns } = require('../review-mix/live-failures.js') as typeof import('../review-mix/live-failures.js');
    const { loadReviewMixPolicy } = require('../review-mix/index.js') as typeof import('../review-mix/index.js');
    const policy = loadReviewMixPolicy();
    const streak = policy.failureStreak;
    if (!streak || !policy.reviewers[reviewer]) return null;
    const rows = liveReviewerRuns(stateRoot, policy);
    if (!rows) return null;
    const ordered = rows.filter(row => row.reviewer === reviewer).sort((a, b) => a.at - b.at);
    const nowMs = now.getTime();
    const recent: typeof ordered = [];
    for (let i = ordered.length - 1; i >= 0; i--) {
      const row = ordered[i]!;
      if (!row.failed || row.refused || row.overload || !/ACP_BIN_BLOCKED\(binary-missing\)/u.test(row.reason ?? '')
        || row.at > nowMs || row.at <= nowMs - streak.blockMin * MIN_MS) break;
      recent.unshift(row);
    }
    if (recent.length < streak.runs) return null;
    const first = recent[0]!.at;
    if (readActs(actsPath(stateRoot, GUARDIAN_ORGAN)).some(row => row.door === 'review-bin-supply'
      && row.version === `review-mix:${reviewer}` && Date.parse(row.at) >= first)) return null;
    return pullGuardianLever({ stateRoot, id: 'review-bin-supply',
      lever: liveGuardianLever('review-bin-supply', reviewer, 'consecutive binary-missing reviews', now, stateRoot),
      now, why: `${reviewer}: ${streak.runs} consecutive ACP_BIN_BLOCKED(binary-missing) review results since ${new Date(first).toISOString()}` });
  } finally { release(); }
}

// ── the runner ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface GuardianPullResult {
  readonly lever: string; readonly ok: boolean; readonly why: string; readonly undo: string | null;
  readonly row: ActRow | null; readonly verify: { readonly ok: boolean; readonly why: string } | null;
}

/** The in-lock undo record path next to the snapshot (`…-snapshot.json` → `…-applied.json`). */
export const appliedPath = (undo: string): string => undo.replace(/-snapshot\.json$/u, '-applied.json');
/** #47535 r1e ①: ONE durable write — missing directories made one by one, the file 'wx' ⊕ fsync, then the file's directory and the
 *  parent of every directory this call created (up to the ancestor that already existed) fsync'd · any failure = false (act 0). */
export function durableWrite(path: string, data: string): boolean {
  const fs = require('node:fs') as typeof import('node:fs');
  let fd: number | null = null;
  try {
    const missing: string[] = [];
    for (let d = dirname(path); !fs.existsSync(d); d = dirname(d)) { if (dirname(d) === d) return false; missing.push(d); }
    const created: string[] = [];
    for (const d of missing.reverse()) {
      try { fs.mkdirSync(d); created.push(d); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return false; }
    }
    fd = fs.openSync(path, 'wx');
    fs.writeSync(fd, data);
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = null;
    for (const d of new Set([dirname(path), ...created.map(c => dirname(c)).reverse()])) {
      const dfd = fs.openSync(d, 'r');
      try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); }
    }
    return true;
  } catch { return false; } finally { if (fd !== null) try { fs.closeSync(fd); } catch { /* closed */ } }
}

/** The in-lock undo record — carries its door (the undo never needs the snapshot) · durable before the state write · false = act 0. */
export function writeAppliedRecord(path: string, now: Date, door: string, applied: unknown): boolean {
  return durableWrite(path, JSON.stringify({ at: now.toISOString(), door, applied }));
}

/** #47535 r1d: the ONE undo door for a guardian pull (`eln guardian lever undo <undo-file>`) — by the door named in the undo file:
 *  review-bin-supply = undoReviewBin(its in-lock applied record · no record = refused) · harness-pod-pool-resize = the recorded `before`
 *  spec back through the same write port, only while the spec is still the recorded `wrote` · rail-downgrade-guard = nothing to undo. */
export function undoGuardianPull(undo: string, ports: { readonly mix: () => ReviewMixPorts; readonly gate?: () => Pick<import('./guardian-pod-pool-gate.js').PoolGatePorts, 'casSpec'> }): { readonly ok: boolean; readonly why: string } {
  const a = readAppliedRecord(undo);
  if (!a.ok) {
    // no in-lock record: only a pull that never needed one (rail.now · a request) is «nothing to undo» — anything else is refused
    try { const snap = JSON.parse(readFileSync(undo, 'utf8')) as { door?: unknown }; if (snap.door === 'rail-downgrade-guard') return { ok: true, why: 'a rail.now request — nothing to undo' }; }
    catch (e) { return { ok: false, why: `undo file unreadable: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}` }; }
    return { ok: false, why: a.why };
  }
  if (a.door === 'review-bin-supply') return undoReviewBin(ports.mix(), a.applied as ReviewBinApplied);
  // GUARDIAN-POD-POOL-GATE-WIRE: CAS back to `before` only while the spec is still `wrote` (the shared config lock)
  if (a.door === 'harness-pod-pool-gate') {
    if (!ports.gate) return { ok: false, why: 'no pool gate port — not restored' };
    const g = require('./guardian-pod-pool-gate.js') as typeof import('./guardian-pod-pool-gate.js');
    return g.undoPoolGate(ports.gate(), a.applied as { before?: unknown; wrote?: unknown });
  }
  return { ok: false, why: `unknown door ${String(a.door)} in the applied record` };
}

/** #47535 r1c (c): the undo of a pull reads ONLY its in-lock record — no record = no restore from the pre-lock snapshot (OP / person). */
export function readAppliedRecord(undo: string): { readonly ok: true; readonly door: string; readonly applied: unknown } | { readonly ok: false; readonly why: string } {
  const path = undo.endsWith('-applied.json') ? undo : appliedPath(undo);
  try {
    const j = JSON.parse(readFileSync(path, 'utf8')) as { door?: unknown; applied?: unknown };
    return j.applied && typeof j.door === 'string' ? { ok: true, door: j.door, applied: j.applied } : { ok: false, why: 'applied record empty or without its door' };
  } catch { return { ok: false, why: `no in-lock undo record at ${path} — not restored from the pre-lock snapshot (OP / person)` }; }
}

export function pullGuardianLever(o: { readonly stateRoot: string; readonly id: string; readonly lever: GuardianLever | null; readonly now: Date; readonly why: string; readonly doors?: readonly ActDoor[];
  /** the undo recorder (tests inject a failing one) · default = writeAppliedRecord next to the snapshot */
  readonly record?: (applied: unknown) => boolean }): GuardianPullResult {
  const base = { lever: o.id, undo: null, row: null, verify: null };
  let doors: readonly ActDoor[];
  try { doors = o.doors ?? loadActDoors(GUARDIAN_ORGAN); } catch (e) { return { ...base, ok: false, why: `coordinator-authority.yaml refused: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` }; }
  const door = doors.find(d => d.id === o.id);
  if (!door) return { ...base, ok: false, why: `no act door organs.guardian.decisions.${o.id} (have: ${doors.map(d => d.id).join(' · ') || 'none'})` };
  if (!o.lever) return { ...base, ok: false, why: `lever ${o.id} has no body here` };
  // the undo first: the lever's own snapshot of what it may change, written 'wx' before any act
  let undo: string;
  try {
    const snap = o.lever.snapshot();
    undo = join(dirname(actsPath(o.stateRoot, GUARDIAN_ORGAN)), 'undo', `${o.id}-${o.now.toISOString().replace(/[:.]/gu, '')}-${process.pid}-${randomBytes(3).toString('hex')}-snapshot.json`);
    if (!durableWrite(undo, JSON.stringify({ at: o.now.toISOString(), organ: GUARDIAN_ORGAN, door: o.id, undo: door.undo, snapshot: snap }))) throw new Error('durable write failed');
  } catch (e) { return { ...base, ok: false, why: `undo snapshot failed — not pulled: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}` }; }
  const lever = o.lever;
  let pulled: { ok: boolean; why: string } | null = null;
  const r = runActDoor({ stateRoot: o.stateRoot, organ: GUARDIAN_ORGAN, door, now: o.now, items: [{ id: o.id, version: lever.target, why: o.why.slice(0, 300) }],
    port: { run: () => { pulled = lever.pull({ record: o.record ?? (a => writeAppliedRecord(appliedPath(undo), o.now, o.id, a)) }); return { ok: pulled.ok, detail: pulled.why }; } } });
  if (r.busy) return { ...base, undo, ok: false, why: 'another pull of this lever holds the lock — act 0' };
  if (r.breaker) return { ...base, undo, ok: false, why: `${o.id} refused ${door.perHourMax} times this hour — stopped for the hour (breaker)` };
  if (r.remembered) return { ...base, undo, ok: false, why: `${o.id} on ${lever.target} was refused this hour — not tried again until the hour passes` };
  const row = r.acted[0] ?? null;
  if (!row) return { ...base, undo, ok: false, why: `cap ${door.perHourMax}/h reached — act 0` };
  const p = pulled as { ok: boolean; why: string } | null;
  if (!row.ok || !p?.ok) return { ...base, undo, row, ok: false, why: p?.why ?? row.why };
  let verify: { ok: boolean; why: string };
  try { verify = lever.verify(); } catch (e) { verify = { ok: false, why: `verify threw: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}` }; }
  return { ...base, undo, row, ok: true, why: p.why, verify };
}

/** One answer line for the door reply / CLI. */
export function guardianPullLine(r: GuardianPullResult): string {
  return `${r.ok ? '■ 당김' : '✗ 집행 0'} ${r.lever} — ${r.why}${r.verify ? ` · 확인 ${r.verify.ok ? 'ok' : 'miss'}: ${r.verify.why}` : ''}${r.undo ? ` · undo ${r.undo}` : ''}`;
}

// ── live ports ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const elnSync = (args: readonly string[], timeoutSec: number): { status: number | null; out: string; err: string } => {
  const { spawnElanousSync } = require('../../instance/spawn-elanous.js') as typeof import('../../instance/spawn-elanous.js');
  const r = spawnElanousSync(args, { timeout: timeoutSec * 1000, encoding: 'utf8' }); // not-policy: unit conversion
  return { status: r.status, out: String(r.stdout ?? ''), err: String(r.stderr ?? '') };
};
const lastLine = (s: string): string => s.split('\n').map(l => l.trim()).filter(Boolean).at(-1) ?? '';

export function livePodPoolPorts(): PodPoolPorts {
  return {
    readSpec: () => { const r = elnSync(['config', 'get', 'harness.podPool'], 30); const v = r.out.trim().replace(/^"|"$/gu, ''); return r.status === 0 && v && v !== 'undefined' ? v : null; },
    backpressure: () => {
      const r = elnSync(['harness', 'queue', 'backpressure', '--json'], 90);
      if (r.status !== 0) return null;
      try { return parseBackpressure(r.out); } catch { return null; }
    },
  };
}

export function liveRailPorts(): RailPorts {
  return {
    lastRail: () => {
      const r = elnSync(['rail', 'ledger', '--json', '--limit', '1'], 60);
      try { const j = JSON.parse(r.out) as { lastByKind?: { rail?: RailRow } }; return j.lastByKind?.rail ?? null; } catch { return null; }
    },
    railNow: (why) => {
      const r = elnSync(['loop', 'trigger', 'emit', 'rail.now', '--data', 'actor=GUARDIAN', `why=${why}`, '--json'], 60);
      return { ok: r.status === 0, line: lastLine(r.out).slice(0, 160) || lastLine(r.err).slice(0, 160) || `rc=${r.status}` };
    },
  };
}

/** The lever body by id (live ports) · null = no body. */
export function liveGuardianLever(id: string, arg: string | null, why: string, now: Date, stateRoot: string, pol: GuardianLeverPolicy = loadGuardianLeverPolicy()): GuardianLever | null {
  if (id === 'rail-downgrade-guard') return railDowngradeLever(liveRailPorts(), pol.rail, now, why);
  if (id === 'harness-pod-pool-gate') {
    const g = require('./guardian-pod-pool-gate.js') as typeof import('./guardian-pod-pool-gate.js');
    const { userConfigPath } = require('../../user-config/path.js') as typeof import('../../user-config/path.js');
    return g.podPoolGateLever(g.livePoolGatePorts(stateRoot, userConfigPath()), now);
  }
  if (id === 'review-bin-supply') {
    return reviewBinLever(liveReviewMixPorts(stateRoot), arg, now);
  }
  return null;
}
