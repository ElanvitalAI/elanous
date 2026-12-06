/**
 * LAND-STEWARD body cases — what the stopgap queue runner (seat-state/OP/tools/land-queue-runner-1127.sh → coach-land.sh)
 * landed by hand on 11-27 because the land graph refused or never saw them:
 *
 *   RED-RECEIPT        pregate writes a RED run to RES/evidence/PREGATE-RED/<PR>-<head12>-<host>/ — the graph read only
 *                      PREGATE-GREEN, so a RED whose only red steps are focused (+ its baseline) looked like «no receipt» and
 *                      the finisher re-ran pregate forever. Now: focused-only RED = a receipt with failing focused, landable by
 *                      the existing rule (baseline name diff introduced 0 · pregate focusedBaseline new 0) — e.g. #39891.
 *                      Any other red step (ratchets · merge-main · interference · diff-check · leak · no steps) = `pregate-red`.
 *   TSC-TIMEOUT        `changed-tsc` exit 124 on an overloaded host is «unmeasured», not a type error — the graph re-runs
 *                      pregate once on another host (`pregate-retry`); a second timeout goes to RES.
 *                      Land-time tsc preflight «unmeasured» (enqueue-tsc-preflight rc 2 → v2 STOP tsc-preflight rc=2) is the
 *                      same class: retried next tick on the next host (LAND_TSC_HOSTS rotation), twice at most.
 *   GUARD-ERROR        the stale-base-revert guard threw — `git merge-tree --write-tree` exits 1 on a conflict (→ merge-conflict ·
 *                      the finisher refreshes the branch) · a fetch / ref-lock / object error is transient (→ gh-error). 9 of 11
 *                      «stale-base-revert» refusals on 11-26 were this, and they stuck to the head.
 *   NEXT-ACTION        every non-land decision names who acts next (the graph itself via the finisher, or a seat) — the steward's
 *                      KPI «refusals without a next action = 0».
 */
import type { LedgerRow, PrInfo, Receipt, RefusalClass } from './land-graph.js';
import { existsSync, readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { landPolicyPath } from './lane-order.js';
import { filterRoutable, hostsFor, resourceFacts, type ResourceFacts } from '../kit/resource-facts/index.js';

/** Steps of a focused failure and its own same-host baseline run. */
export const FOCUSED_STEPS = new Set(['focused', 'baseline-install', 'baseline-focused']);
export const MERGE_MAIN_STEP = 'merge-main';
export const TSC_STEP = 'changed-tsc';
export const TIMEOUT_EXIT = 124;

export type RedKind = 'focused-only' | 'tsc-timeout' | 'merge-conflict' | 'launcher-infra' | 'infra-only' | 'other';
export interface RedVerdict { kind: RedKind; tscTimeout: boolean; focusedRed: boolean; other: string[] }

/** Zero-step pregate launcher/infra failures (no stage ran on the PR — retryable infra, not an author pregate-red). */
export const TRANSIENT_PREGATE_FAILURES: ReadonlySet<string> = new Set([
  'launcher-exit-before-dispatch',
  'SOURCE_MUTATED_DURING_GATE',
]);

export function isTransientPregateInfraFailure(failure: string | undefined): boolean {
  if (!failure) return false;
  return TRANSIENT_PREGATE_FAILURES.has(failure.trim());
}

/** True when a ledger refusal `why` records a pre-dispatch/transient launcher exit rather than a PR check failure. */
export function isLauncherInfraFailure(why: string | undefined): boolean {
  if (!why) return false;
  for (const tag of TRANSIENT_PREGATE_FAILURES) {
    if (why.includes(`no failed step recorded (${tag})`)) return true;
  }
  return false;
}

/** True when a `pregate-red` refusal was strictly a `merge-main` conflict (auto-healed by finisher refresh). */
export function isHealablePregateMergeMain(why: string | undefined): boolean {
  return (why ?? '').trim() === 'pregate RED: merge-main=1';
}

/** RED receipt → which red it is. Fail closed: an unknown empty-step RED is `other`. */
export function redVerdict(r: Pick<Receipt, 'red'>): RedVerdict | null {
  if (!r.red) return null;
  const failed = r.red.failed;
  if (!failed.length && isTransientPregateInfraFailure(r.red.failure)) {
    return { kind: 'launcher-infra', tscTimeout: false, focusedRed: false, other: [] };
  }
  const measuredFailures = failed.filter(s => s.name !== 'infra-error');
  if (failed.length > 0 && measuredFailures.length === 0) {
    return { kind: 'infra-only', tscTimeout: false, focusedRed: false, other: [] };
  }
  if (measuredFailures.length > 0 && measuredFailures.every(s => s.name === MERGE_MAIN_STEP)) {
    return { kind: 'merge-conflict', tscTimeout: false, focusedRed: false, other: [] };
  }
  const tscTimeout = measuredFailures.some(s => s.name === TSC_STEP && s.exit === TIMEOUT_EXIT);
  const focusedRed = measuredFailures.some(s => FOCUSED_STEPS.has(s.name));
  const other = measuredFailures.filter(s => !FOCUSED_STEPS.has(s.name) && !(s.name === TSC_STEP && s.exit === TIMEOUT_EXIT)).map(s => `${s.name}=${s.exit}`);
  if (!failed.length) other.push(`no failed step recorded${r.red.failure ? ` (${r.red.failure})` : ''}`);
  const kind: RedKind = other.length ? 'other' : tscTimeout ? 'tsc-timeout' : 'focused-only';
  return { kind, tscTimeout, focusedRed, other };
}

/** Stale-base-revert guard error text → refusal class (null = a real stale-base revert). */
export function guardErrorClass(why: string): RefusalClass | null {
  if (!/^(guard error|fetch failed)/.test(why)) return null;
  // Only a recorded merge-tree exit 1 proves a conflict. Old empty-stderr
  // messages have no exit status and must remain retryable, not be guessed.
  if (/^guard error: Error: git merge-tree --write-tree \S+ \S+ failed: exit=1 signal=none(?:\s|$)/.test(why)) return 'merge-conflict';
  return 'gh-error';
}

/** Strip sticky `gate refused this head:` prefix (and optional incremental `· event: ...` suffix) when inspecting underlying refusal causes. */
function stripGateRefusalPrefix(why: string | undefined): string {
  return (why ?? '')
    .replace(/^gate refused this head:\s*/, '')
    .replace(/\s*·\s*event:\s*.*$/u, '')
    .trim();
}

/** Legacy ledger rows (before GUARD-ERROR / #41011) that stuck an unconfirmed guard error to a head as
 *  «stale-base-revert» or «merge-conflict» (no recorded `exit=1 signal=none`). */
export const legacyGuardError = (cls: RefusalClass | undefined, why: string | undefined): boolean => {
  const raw = stripGateRefusalPrefix(why);
  if (cls === 'stale-base-revert') return /^(guard error|fetch failed)/.test(raw);
  if (cls === 'merge-conflict') return guardErrorClass(raw) === 'gh-error';
  return false;
};

/**
 * AUTOPSY-LAND-REVIEW-DISPOSITION: op-direct-land-v2.sh wraps EVERY op-waiver.sh non-zero exit into exit 5
 * (`STOP waiver rc=$rc`). Only rc=6 is a genuine Terra finding disposition failure; rc=3 is a head mismatch
 * (`REFUSE 현재 PR head(<cur>) 와 다르다` — head moved mid-land or empty gh output) or non-main base
 * (`REFUSE PR base=<base>`), and rc=2/5 are CLI/JSON argument errors.
 */
export function classifyWaiverExit(rawText: string): RefusalClass {
  const lines = rawText.split('\n').filter(l => /^\s*(STOP|REFUSE)\b/.test(l)).join('\n');
  if (/REFUSE\s+(?:PR\s+)?base=/i.test(lines)) return 'base-not-main';
  if (/REFUSE\s+현재\s+PR\s+head\(\s*\)\s*와\s*다르다/.test(lines)) return 'gh-error';
  if (/REFUSE\s+현재\s+PR\s+head\([^)]+\)\s*와\s*다르다/.test(lines)) return 'head-moved';
  const rcMatch = /\bSTOP\s+waiver\s+rc=(\d+)\b/.exec(lines);
  if (rcMatch) {
    const subRc = Number(rcMatch[1]);
    if (subRc === 3) return 'head-moved';
    if (subRc === 2 || subRc === 5) return 'land-error';
  }
  return 'review-disposition';
}

/** Preserve the actionable `REFUSE …` line printed by op-waiver.sh before `STOP waiver rc=N`. */
export function waiverCause(rawText: string): string {
  const refuseLines = rawText
    .split('\n')
    .map(l => l.trim())
    .filter(l => l.startsWith('REFUSE '));
  if (!refuseLines.length) return '';
  return ` · ${refuseLines[refuseLines.length - 1]!.slice(0, 240)}`;
}

/** Legacy ledger rows (before AUTOPSY-LAND-REVIEW-DISPOSITION) that recorded op-waiver.sh rc=3 (head moved / empty gh / non-main base) as sticky `review-disposition`. */
export const legacyWaiverMisclassification = (cls: RefusalClass | undefined, why: string | undefined): boolean => {
  if (cls !== 'review-disposition') return false;
  const raw = stripGateRefusalPrefix(why);
  return /\bSTOP\s+waiver\s+rc=3\b/.test(raw)
    || /REFUSE\s+현재\s+PR\s+head\(/i.test(raw)
    || /REFUSE\s+(?:PR\s+)?base=/i.test(raw);
};

/** Legacy ledger rows (before AUTOPSY-LAND-MERGE-CONFLICT) that misclassified `op-direct-land-v2.sh` rc=3 (`git fetch origin main` failure) as `merge-conflict`. */
export const legacyRc3Misclassification = (cls: RefusalClass | undefined, why: string | undefined): boolean =>
  cls === 'merge-conflict' && stripGateRefusalPrefix(why) === 'rc=3';

/**
 * TA-LAND-LAND-ISOLATION-GATE: op-direct-land-v2.sh wraps every isolation-merge-check.sh failure into exit 9
 * (`STOP isolation-gate rc=$rc`). Exit 1 is a real hardcoding violation; exit 2 means "측정 불가" (merge-tree /
 * worktree setup failed before ci-isolation-hardcode-gate.ts could run) — transient/retryable, not an author hardcode.
 */
export function classifyIsolationExit(rawText: string): RefusalClass {
  const stopLines = rawText.split('\n').filter(l => /^\s*(STOP|REFUSE)\b/.test(l)).join('\n');
  if (/\bSTOP\s+isolation-gate\s+rc=2\b/.test(stopLines)) return 'gh-error';
  return 'isolation-gate';
}

/** Preserve the first offending file/line reported by isolation-merge-check.sh on FAIL. */
export function isolationCause(rawText: string): string {
  const lines = rawText.split(/\r?\n/u).map(l => l.trim()).filter(Boolean);
  const hit = lines.find(l => /^src\/.*:\s*\d+\s*→/.test(l) || /^-\s+line\s+\d+:/.test(l) || /^src\/.*→/.test(l));
  if (!hit) return '';
  return ` · ${hit.slice(0, 200)}`;
}

/** Legacy ledger rows (before TA-LAND-LAND-ISOLATION-GATE) that stuck unmeasured `STOP isolation-gate rc=2` as `isolation-gate`. */
export const legacyIsolationUnmeasured = (cls: RefusalClass | undefined, why: string | undefined): boolean => {
  if (cls !== 'isolation-gate') return false;
  const raw = (why ?? '').replace(/^gate refused this head:\s*/, '');
  return /\bSTOP\s+isolation-gate\s+rc=2\b/.test(raw);
};

/** Land command output → «tsc preflight unmeasured» (enqueue-tsc-preflight rc 2 = timeout / ssh / no result line). */
export const tscUnmeasured = (text: string): boolean => /STOP tsc-preflight rc=2\b/.test(text);

/** LAND-REFUSAL-TOPN: the why-tokens of an unmeasured tsc preflight (` · reason=<x> [waited=<n>s] [runner=<…>]` · '' = none) — the
 *  supervisor's B4 table refines tsc-timeout by them (slots-unmeasured · runner stale = the checker · no-free-slot = the hosts). */
export function tscUnmeasuredCause(text: string): string {
  const line = text.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('TSC_PREFLIGHT result=unmeasured')).pop();
  if (!line) return '';
  const keep = line.split(/\s+/u).filter((w) => w.startsWith('reason=') || w.startsWith('waited=') || w.startsWith('runner='));
  return keep.length ? ` · ${keep.join(' ').slice(0, 160)}` : '';
}

/** RATCHET-UNMEASURED: land command output → «ratchet preflight unmeasured» (enqueue-ratchet-preflight rc 2 = host not allowed ·
 *  bundle copy · ssh · no result line → op-direct-land-v2 `STOP preflight rc=2`). Not a ratchet failure. */
export const ratchetUnmeasured = (text: string): boolean => /STOP preflight rc=2\b/.test(text);
/** The `RATCHET_PREFLIGHT result=unmeasured …` detail of a land output ('' = none) — the card names why it did not run. */
export function ratchetUnmeasuredReason(text: string): string {
  const line = text.split('\n').filter(l => /^RATCHET_PREFLIGHT result=unmeasured\b/.test(l.trim())).pop();
  return line ? line.trim().replace(/^RATCHET_PREFLIGHT result=unmeasured\s*/, '').slice(0, 200) : '';
}
/** Legacy ledger rows (before RATCHET-UNMEASURED) that stuck an unmeasured ratchet preflight to a head as `ratchet-preflight`. */
export const legacyRatchetUnmeasured = (cls: RefusalClass | undefined, why: string | undefined): boolean =>
  cls === 'ratchet-preflight' && ratchetUnmeasured((why ?? '').replace(/^gate refused this head:\s*/, ''));

/** A fix commit on main (commit time · subject) — the land graph reads them once per tick (GATE-FIX-RECHECKS-REFUSED). */
export interface GateFix { readonly at: string; readonly subject: string }
/** The gate tags a ratchet refusal names: the leading UPPER-HYPHEN id of each describe/test title segment in its `ratchet:`
 *  cause («… > PUBLIC-EXPORT — …» → PUBLIC-EXPORT). Growth rows («file: kind N > M») carry no tag. */
export function ratchetTags(why: string | undefined): string[] {
  const m = /·\s*ratchet:\s*(.*?)(?:\s*·\s*first failure:|$)/u.exec(stripGateRefusalPrefix(why));
  if (!m) return [];
  const tags = m[1]!.split(' | ').flatMap(part => part.split(' > ').flatMap(seg => {
    const t = /^([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+)(?![A-Za-z0-9])/u.exec(seg.trim());
    return t ? [t[1]!] : [];
  }));
  return [...new Set(tags)];
}
/**
 * GATE-FIX-RECHECKS-REFUSED (12-03: #42161 fixed the PUBLIC-EXPORT gate test timeout · 47 heads kept their sticky
 * `ratchet-preflight` refusal and were never re-checked). A ratchet refusal stops binding once a `fix` commit naming one of
 * its gate tags (word-bounded · «PUBLIC-EXPORT-GATE-TIMEOUT» names PUBLIC-EXPORT) landed on main after it. The re-check runs
 * once: its new refusal row is later than the fix and binds again. Returns the fix subject or null.
 */
export function gateFixAfter(row: Pick<LedgerRow, 'at' | 'cls' | 'why'>, fixes: readonly GateFix[]): string | null {
  if (row.cls !== 'ratchet-preflight' || !fixes.length) return null;
  const tags = ratchetTags(row.why);
  if (!tags.length) return null;
  const at = Date.parse(row.at);
  if (!Number.isFinite(at)) return null;
  for (const f of fixes) {
    const t = Date.parse(f.at);
    if (!Number.isFinite(t) || t <= at || !/^fix(?:\([^)]*\))?!?:/u.test(f.subject)) continue;
    // tag = [A-Z0-9-] only (ratchetTags) — no escaping needed
    if (tags.some(tag => new RegExp(`(?<![A-Za-z0-9-])${tag}(?![A-Za-z0-9])`, 'u').test(f.subject))) return f.subject;
  }
  return null;
}
/** RATCHET-UNMEASURED policy (graphs/loop-agents/land-steward/policies.yaml `ratchet_unmeasured:`): tries per head on the next
 *  ticks, then minutes between tries. Unreadable / malformed → the tsc retry count and no backoff (retry every tick · never sticky). */
export interface RatchetUnmeasuredPolicy { readonly retries: number; readonly backoffMin: number }
let ratchetPolicyMemo: RatchetUnmeasuredPolicy | null = null;
export function parseRatchetUnmeasuredPolicy(text: string): RatchetUnmeasuredPolicy {
  type Raw = { ratchet_unmeasured?: { retries?: unknown; backoff_min?: unknown } } | null;
  const raw = ((): Raw => { try { return parseYaml(text) as Raw; } catch { return null; } })(); // malformed → fallback
  const r = raw?.ratchet_unmeasured;
  const retries = Number.isInteger(r?.retries) && (r!.retries as number) > 0 ? r!.retries as number : TSC_LAND_RETRIES;
  const backoffMin = typeof r?.backoff_min === 'number' && r.backoff_min >= 0 ? r.backoff_min : 0;
  return { retries, backoffMin };
}
export function ratchetUnmeasuredPolicy(path = landPolicyPath()): RatchetUnmeasuredPolicy {
  if (ratchetPolicyMemo) return ratchetPolicyMemo;
  let text = '';
  try { text = existsSync(path) ? readFileSync(path, 'utf8') : ''; } catch { /* unreadable → fallback */ }
  ratchetPolicyMemo = parseRatchetUnmeasuredPolicy(text);
  return ratchetPolicyMemo;
}

/** Default host rotation for re-runs — the registry's retryHosts (resource facts) minus any host it rules out for tsc;
 *  when every listed host is out, the registry's tsc hosts (RESOURCE-FACTS-FROM-LEDGER · no fixed list). */
export function defaultRetryHosts(facts: ResourceFacts = resourceFacts()): string[] {
  const listed = filterRoutable(facts.retryHosts, 'tsc', facts);
  return listed.length ? listed : hostsFor('tsc', { facts });
}

/** The next host after `avoid` in the rotation (never `avoid` itself unless it is the only one). '' = no routable host
 *  (every tsc host is unhealthy / reserved / off in the registry) — the caller must not retry onto a blocked host. */
export function nextHost(avoid: string | undefined, hosts: readonly string[] = defaultRetryHosts(), skip = 0): string {
  const pool = hosts.filter(h => h !== avoid);
  const list = pool.length ? pool : [...hosts];
  return list.length ? list[skip % list.length]! : '';
}

/** LAND_TSC_HOSTS for the n-th land attempt of a head (n = earlier tsc-unmeasured refusals): rotate the list. */
export function tscHostsFor(attempt: number, hosts: readonly string[] = defaultRetryHosts()): string {
  if (!hosts.length) return hostsFor('tsc')[0] ?? '';
  const k = attempt % hosts.length;
  return [...hosts.slice(k), ...hosts.slice(0, k)].join(' ');
}
/** Land-time tsc unmeasured retries per head before it becomes a RES card. */
export const TSC_LAND_RETRIES = 2;

export interface NextAction { owner: string; action: string }
/** Who acts next on a non-land decision. `finisher` = the graph does it itself this / next tick. */
export function nextAction(cls: RefusalClass | undefined, pr: Pick<PrInfo, 'author'>, o: { finisher?: string | null; landingOwner: string; fixTo?: 'author' | 'JUD' | 'GUARDIAN' | 'OP' }): NextAction | null {
  if (!cls) return null;
  if (o.finisher) return { owner: 'land-graph', action: `finisher ${o.finisher}` };
  switch (cls) {
    case 'main-moved-overlap': case 'gh-error': case 'head-moved': case 'ratchet-unmeasured': return { owner: 'land-graph', action: 'retry next tick' };
    case 'waits-on-base': return { owner: 'land-graph', action: 'wait for base PR to land (auto-retarget to main)' };
    case 'held': return { owner: 'JUD', action: 'lift or keep the veto' };
    case 'no-receipt': case 'stale-head': return { owner: 'land-graph', action: 'finisher pregate (needs the finisher dep)' };
    default: break;
  }
  const to = o.fixTo ?? 'author';
  return { owner: to === 'author' ? pr.author : to === 'OP' ? o.landingOwner : to, action: cls };
}

export interface LandRefusalDeath {
  readonly id: string;
  readonly kind: 'land-refused';
  readonly ref: string;
  readonly at: string;
  readonly cls: string | null;
  readonly text: string;
}

const HEALABLE_LAND_CONFLICTS = new Set<string>(['merge-conflict', 'stale-base-revert']);

const REPAIR_HEALED_RESULTS = new Set<string>(['repaired', 'up-to-date']);

function extractLandRefusalDeathsCore(
  rows: readonly LedgerRow[],
  sinceMs: number,
  classifyFallback: (rc: number, why: string) => RefusalClass | null,
  repairRows: readonly RepairOutcomeSummary[],
): { deaths: LandRefusalDeath[]; lastRefusal: Map<number, string> } {
  const landedAtByPr = new Map<number, number>();
  const healedHeads = new Set<string>();
  const autoMergedKeys = new Set<string>();
  for (const r of rows) {
    if (r.synthetic || r.mode !== 'live') continue;
    if (r.event === 'landed') {
      const t = Date.parse(r.doneAt ?? r.at);
      if (Number.isFinite(t) && t > (landedAtByPr.get(r.pr) ?? -Infinity)) landedAtByPr.set(r.pr, t);
    } else if (r.event === 'smart-merge' && r.result === 'auto-merged') {
      healedHeads.add(`${r.pr}:${r.head}`);
    } else if (r.event === 'refused' && r.autoMerge && r.cls) {
      autoMergedKeys.add(`${r.pr}:${r.head}:${r.cls}`);
    }
  }
  for (const rr of repairRows) {
    if (!rr.synthetic && REPAIR_HEALED_RESULTS.has(rr.result)) {
      healedHeads.add(`${rr.pr}:${rr.head}`);
    }
  }
  const deaths: LandRefusalDeath[] = [];
  const lastRefusal = new Map<number, string>();
  const seen = new Set<string>();
  for (const r of rows) {
    const isRefusal = r.event === 'refused' || (r.event === 'decision' && r.action === 'refuse');
    if (!isRefusal || r.synthetic || r.mode !== 'live') continue;
    const cls = r.cls ?? classifyFallback(1, r.why ?? '') ?? null;
    if (cls === 'waits-on-base' || cls === 'base-not-main') continue;
    if (
      legacyGuardError(cls ?? undefined, r.why)
      || legacyWaiverMisclassification(cls ?? undefined, r.why)
      || legacyRc3Misclassification(cls ?? undefined, r.why)
      || legacyIsolationUnmeasured(cls ?? undefined, r.why)
    ) continue;
    if (cls === 'pregate-red' && isLauncherInfraFailure(r.why)) continue;
    if (r.autoMerge) continue;
    if (r.event === 'decision' && cls && (r.why ?? '').startsWith('gate refused this head: ') && autoMergedKeys.has(`${r.pr}:${r.head}:${cls}`)) continue;
    if (cls) lastRefusal.set(r.pr, cls);
    const atMs = Date.parse(r.at);
    if (!Number.isFinite(atMs) || atMs < sinceMs) continue;
    const healableConflict = !!cls && (HEALABLE_LAND_CONFLICTS.has(cls) || (cls === 'pregate-red' && isHealablePregateMergeMain(r.why)));
    if (healableConflict && ((landedAtByPr.get(r.pr) ?? -Infinity) >= atMs || healedHeads.has(`${r.pr}:${r.head}`))) continue;
    const id = `land:${r.pr}:${String(r.head).slice(0, 12)}:${cls ?? '?'}`;
    if (seen.has(id)) continue;
    seen.add(id);
    deaths.push({ id, kind: 'land-refused', ref: `pr:${r.pr}`, at: r.at, cls, text: String(r.why ?? '').slice(0, 300) });
  }
  return { deaths, lastRefusal };
}

export interface RepairOutcomeSummary {
  readonly pr: number;
  readonly head: string;
  readonly result: string;
  readonly synthetic?: boolean;
}

/**
 * Pure extraction of land-refusal deaths from land-graph ledger rows:
 * - ignores legacy unconfirmed guard errors (`legacyGuardError`), waiver rc=3 rows (`legacyWaiverMisclassification`),
 *   and legacy land rc=3 fetch errors (`legacyRc3Misclassification`);
 * - ignores `autoMerge: true` handoffs (including `gate refused this head:` sticky re-broadcasts of them)
 *   per LAND-SMART-MERGE-NOT-REFUSE ①;
 * - ignores transient merge-conflict / stale-base-revert refusals healed by smart-merge or later land.
 */
export function extractLandRefusalDeaths(
  rows: readonly LedgerRow[],
  sinceMs: number,
  classifyFallback: (rc: number, why: string) => RefusalClass | null,
): { deaths: LandRefusalDeath[]; lastRefusal: Map<number, string> } {
  return extractLandRefusalDeathsCore(rows, sinceMs, classifyFallback, []);
}

/** Variant of `extractLandRefusalDeaths` that also excludes heads healed by `repair-lane` (`repaired` / `up-to-date`). */
export function extractLandRefusalDeathsWithRepairs(
  rows: readonly LedgerRow[],
  sinceMs: number,
  classifyFallback: (rc: number, why: string) => RefusalClass | null,
  repairRows: readonly RepairOutcomeSummary[],
): { deaths: LandRefusalDeath[]; lastRefusal: Map<number, string> } {
  return extractLandRefusalDeathsCore(rows, sinceMs, classifyFallback, repairRows);
}
