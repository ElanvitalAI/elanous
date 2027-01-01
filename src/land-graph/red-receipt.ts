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
import { hasRetirementInfo, hostsFor, resourceFacts, type ResourceFacts } from '../kit/resource-facts/index.js';

/** Steps of a focused failure and its own same-host baseline run. */
export const FOCUSED_STEPS = new Set(['focused', 'baseline-install', 'baseline-focused']);
export const MERGE_MAIN_STEP = 'merge-main';
export const TSC_STEP = 'changed-tsc';
export const TIMEOUT_EXIT = 124;

export type RedKind = 'focused-only' | 'tsc-timeout' | 'merge-conflict' | 'launcher-infra' | 'infra-only' | 'no-focused-stage' | 'other';
export interface RedVerdict { kind: RedKind; tscTimeout: boolean; focusedRed: boolean; other: string[] }

/** Steps that only bring the code onto the server. When one of these is what failed, no check of the PR ran. */
export const SETUP_STEPS: ReadonlySet<string> = new Set(['fetch-main', 'fetch-head', 'fetch-base', 'checkout', 'install']);

/** Zero-step pregate launcher/infra failures (no stage ran on the PR — retryable infra, not an author pregate-red). */
export const TRANSIENT_PREGATE_FAILURES: ReadonlySet<string> = new Set([
  'launcher-exit-before-dispatch',
  'SOURCE_MUTATED_DURING_GATE',
  'LAND_BASE_NOT_MAIN_ANCESTOR', // the main of the server is older than the base of the pull request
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

/** Only measured content failures may block pregate for another head. */
export function contentRed(r: Pick<Receipt, 'red' | 'focusedBaseline'>): boolean {
  const failed = r.red?.failed ?? [];
  return failed.some(({ name, exit }) =>
    exit !== TIMEOUT_EXIT && (name === TSC_STEP || name === 'rules-and-ratchets'
      || (name === 'focused' && (!r.focusedBaseline || r.focusedBaseline.newFailures.length > 0))));
}

/** A RED that ended before any check of the PR: no step was recorded at all, whatever the failure is called, or only a setup step failed.
 *  A check whose step was killed, had no memory or ran out of time on a loaded server (HOST_LOAD_…) measured nothing either. */
function neverMeasured(red: NonNullable<Receipt['red']>): boolean {
  if (red.failure?.startsWith('HOST_LOAD_')) return true;
  return red.failed.length ? red.failed.every(s => SETUP_STEPS.has(s.name)) : !!red.noStep || isTransientPregateInfraFailure(red.failure);
}

const startCause = (red: NonNullable<Receipt['red']>): string => red.failure ?? (red.failed.map(s => `${s.name}=${s.exit}`).join(', ') || 'no reason recorded');

/** PREGATE-ZERO-STEP-NOT-MEASURED: one server that cannot start says nothing about the PR. The same head stopped for the same reason
 *  on a second server goes back to its author instead of being tried for ever. `reds` = one head, newest first. */
export function markStoppedTwice<T extends Receipt>(reds: readonly T[]): T[] {
  return reds.map((r, i) => {
    if (!r.red || !r.host || !neverMeasured(r.red)) return r;
    const cause = startCause(r.red);
    const other = reds.slice(i + 1).find(o => o.red && o.host && o.host !== r.host && neverMeasured(o.red) && startCause(o.red) === cause);
    return other ? { ...r, red: { ...r.red, alsoOn: other.host } } : r;
  });
}

/** RED receipt → which red it is. Fail closed: an unknown RED that ran steps is `other`. */
export function redVerdict(r: Pick<Receipt, 'red'> & Partial<Pick<Receipt, 'host'>>): RedVerdict | null {
  if (!r.red) return null;
  const failed = r.red.failed;
  if (neverMeasured(r.red)) {
    if (r.red.alsoOn) return { kind: 'other', tscTimeout: false, focusedRed: false, other: [`could not start on two servers${r.host ? `, ${r.host}` : ''}, also ${r.red.alsoOn} (${startCause(r.red)})`] };
    return { kind: 'launcher-infra', tscTimeout: false, focusedRed: false, other: [] };
  }
  const measuredFailures = failed.filter(s => s.name !== 'infra-error');
  if (failed.length > 0 && measuredFailures.length === 0) {
    return { kind: 'infra-only', tscTimeout: false, focusedRed: false, other: [] };
  }
  if (measuredFailures.length > 0 && measuredFailures.every(s => s.name === MERGE_MAIN_STEP && s.exit === 1)) {
    return { kind: 'merge-conflict', tscTimeout: false, focusedRed: false, other: [] };
  }
  // AUTOPSY-LAND-NO-FOCUSED-STAGE: the light pregate records the missing focused stage as its own failed step
  // (code diff, zero runnable tests). That is the focused-stage refusal, not a generic pregate-red.
  if (measuredFailures.length > 0 && measuredFailures.every(s => s.name === 'no-focused-stage')) {
    return { kind: 'no-focused-stage', tscTimeout: false, focusedRed: false, other: [] };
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
export const ratchetSuiteTimeout = (text: string): boolean =>
  /STOP preflight rc=[12]\b/u.test(text) &&
  /(?:terminated by signal SIGTERM \(Polite quit request\)|\bexitCode=124\b|reason=wall-timeout-\d+s\b)/u.test(text) &&
  !/^\s*(?:RATCHET_TEST\s+)?\(fail\)/mu.test(text);
export const ratchetUnmeasured = (text: string): boolean => /STOP preflight rc=2\b/.test(text) || ratchetSuiteTimeout(text);
/** The `RATCHET_PREFLIGHT result=unmeasured …` detail of a land output ('' = none) — the card names why it did not run. */
export function ratchetUnmeasuredReason(text: string): string {
  const line = text.split('\n').filter(l => /^RATCHET_PREFLIGHT result=unmeasured\b/.test(l.trim())).pop();
  return line ? line.trim().replace(/^RATCHET_PREFLIGHT result=unmeasured\s*/, '').slice(0, 200) : '';
}
/** Legacy ledger rows (before RATCHET-UNMEASURED) that stuck an unmeasured ratchet preflight to a head as `ratchet-preflight`. */
export const legacyRatchetUnmeasured = (cls: RefusalClass | undefined, why: string | undefined): boolean =>
  cls === 'ratchet-preflight' && ratchetUnmeasured((why ?? '').replace(/^gate refused this head:\s*/, ''));

/**
 * AUTOPSY-LAND-RATCHET-PREFLIGHT (12-07 10:43Z · mshq load 100–128 · ~11 ratchet preflights at once): 15 heads with a same-head
 * GREEN pregate were refused `STOP preflight rc=1` whose failing ratchet tests all ran past bun's test timeout (5003–23580 ms ·
 * the OSS-CLEANROOM directory scan = 0 hits on a clean tree). A preflight that failed only by test timeout is unmeasured, not a
 * ratchet failure. Raw output: every `RATCHET_TEST (fail)` line timed out (bun's «timed out after» marker on the line, or its
 * duration ≥ the policy `timeout_ms`), and no growth row (`RATCHET_TEST + "…"`). `timeoutMs` null = the policy names none → off.
 */
export function ratchetTimeoutOnly(text: string, timeoutMs: number | null): boolean {
  if (!/STOP preflight rc=1\b/.test(text)) return false;
  const lines = text.split('\n').map(l => l.trim());
  if (lines.some(l => /^RATCHET_TEST\s+\+\s+"/u.test(l))) return false;
  const fails = lines.filter(l => /^RATCHET_TEST\s+\(fail\)/u.test(l));
  return fails.length > 0 && fails.every(l => timedOutLine(l, timeoutMs));
}
const timedOutLine = (line: string, timeoutMs: number | null): boolean => {
  if (/timed out after/iu.test(line)) return true;
  const m = /\[(\d+(?:\.\d+)?)\s*ms\]/u.exec(line);
  return timeoutMs !== null && !!m && Number(m[1]) >= timeoutMs;
};
/** The why marker a land-time timeout-only ratchet refusal carries (ratchetTimeoutRow reads it back). */
export const RATCHET_TIMEOUT_MARK = ' · timed out (unmeasured)';
/** A `ratchet-preflight` ledger row that failed only by test timeout: the land-time marker, or (legacy rows before it) a
 *  `STOP preflight rc=1` whose first failure ran ≥ timeout_ms / timed out and whose cause names no growth row. */
export function ratchetTimeoutRow(cls: RefusalClass | undefined, why: string | undefined, timeoutMs: number | null): boolean {
  if (cls !== 'ratchet-preflight' || !why) return false;
  if (why.includes(RATCHET_TIMEOUT_MARK)) return true;
  const w = stripGateRefusalPrefix(why);
  if (!/STOP preflight rc=1\b/.test(w)) return false;
  const cause = /·\s*ratchet:\s*(.*?)(?:\s*·\s*first failure:|$)/u.exec(w)?.[1] ?? '';
  if (cause.split(' | ').some(part => /:\s*[\w-]+ \d+ > \d+$/u.test(part.trim()))) return false; // growth row = a real defect
  const first = /·\s*first failure:\s*(.*)$/u.exec(w)?.[1];
  return !!first && timedOutLine(first, timeoutMs);
}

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
export interface RatchetUnmeasuredPolicy {
  readonly retries: number; readonly backoffMin: number;
  /** AUTOPSY-LAND-RATCHET-PREFLIGHT: bun's test timeout (ms) a ratchet failure must reach to count as a timeout (null = off) ·
   *  timeout-only refusals of one head that stay unmeasured before the next one binds (a genuinely slow failing test). */
  readonly timeoutMs: number | null; readonly timeoutTries: number;
}
let ratchetPolicyMemo: RatchetUnmeasuredPolicy | null = null;
export function parseRatchetUnmeasuredPolicy(text: string): RatchetUnmeasuredPolicy {
  type Raw = { ratchet_unmeasured?: { retries?: unknown; backoff_min?: unknown; timeout_ms?: unknown; timeout_tries?: unknown } } | null;
  const raw = ((): Raw => { try { return parseYaml(text) as Raw; } catch { return null; } })(); // malformed → fallback
  const r = raw?.ratchet_unmeasured;
  const retries = Number.isInteger(r?.retries) && (r!.retries as number) > 0 ? r!.retries as number : TSC_LAND_RETRIES;
  const backoffMin = typeof r?.backoff_min === 'number' && r.backoff_min >= 0 ? r.backoff_min : 0;
  const timeoutMs = typeof r?.timeout_ms === 'number' && r.timeout_ms > 0 ? r.timeout_ms : null;
  const timeoutTries = Number.isInteger(r?.timeout_tries) && (r!.timeout_tries as number) > 0 ? r!.timeout_tries as number : retries;
  return { retries, backoffMin, timeoutMs, timeoutTries };
}
export function ratchetUnmeasuredPolicy(path = landPolicyPath()): RatchetUnmeasuredPolicy {
  if (ratchetPolicyMemo) return ratchetPolicyMemo;
  let text = '';
  try { text = existsSync(path) ? readFileSync(path, 'utf8') : ''; } catch { /* unreadable → fallback */ }
  ratchetPolicyMemo = parseRatchetUnmeasuredPolicy(text);
  return ratchetPolicyMemo;
}

/** Preferences may order or narrow the ledger rotation, never grant admission. */
export function defaultRetryHosts(facts: ResourceFacts = resourceFacts(), configured?: unknown, first?: string): string[] {
  if (!hasRetirementInfo(facts)) return [];
  const hosts = facts.hosts.filter(h => h.source === 'ledger');
  const eligible = hostsFor('tsc', { facts: { hosts } });
  const allowed = new Set(eligible);
  const preferred = Array.isArray(configured) && configured.every(h => typeof h === 'string' && /^[\w.-]+$/.test(h))
    ? configured.filter(h => allowed.has(h)) : [];
  const listed = facts.retryHosts.filter(h => allowed.has(h));
  const order = preferred.length ? preferred : listed.length ? listed : eligible;
  return first && allowed.has(first) ? [first, ...order.filter(h => h !== first)] : order;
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
  if (!hosts.length) return '';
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
    // LAND-NO-SPIN (d): the review loop (kit/review-loop · review-mix.yaml) reviews every PR whose latest decision is review-required,
    // once per PR-own diff (kit/receipt-identity carries the verdict to a head of equal identity) — not the author's hand.
    case 'review-required': return { owner: 'REVIEW-LOOP', action: 'review this PR-own diff once (review loop · graphs/policies/review-mix.yaml)' };
    default: break;
  }
  const to = o.fixTo ?? 'author';
  return { owner: to === 'author' ? pr.author : to === 'OP' ? o.landingOwner : to, action: cls };
}
