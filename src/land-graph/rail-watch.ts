/**
 * Post-rail regression watch (JUD-RELAX · CEO 11-26) — the safety net after JUD stopped judging each PR before it lands.
 *
 * S  Landing is now receipt ⊕ focused 0 fail ⊕ veto only. A regression that the focused set did not cover reaches main and,
 *    on the next rail, every host.
 * C  The CEO chose detect-after-rail and recover with a one-line revert PR. No auto-revert.
 * Q  How do we notice after each rail that the installed build regressed, and hand over the exact revert?
 * A  Each tick reads the installed commit (install.json, written by the rail). The first tick that sees a new commit runs
 *    a small smoke set of read-only CLI commands against that build. A smoke that passed on the previous rail and fails
 *    now is a regression. It raises ONE card (deduped per commit and smoke set) to the landing owner and OP. The card
 *    names the PRs that landed between the two rails as suspects, each with a ready revert command. A smoke that already
 *    failed on the previous rail is a known break, not a regression. The first tick only records the baseline.
 *
 * RAIL-WATCH-ROLLBACK (OP 12-09 19:1x · rail-canary's duty moves here — detect and act in one place): when graphs/policies/rail-watch.yaml
 *    `rollback.enabled`, a regression is re-measured `confirm_reads` times on the same build; still failing AND the build was
 *    installed by the rail (install.json `source` matches `rail_source_pattern` — a person's manual install is never rolled back)
 *    AND once per sha · under max_per_day · past cooldown_min → the existing door `self-update --rollback` (install.json previous)
 *    and one Rx row {sha · prev · smokes · door · undo · verify_by}; the next tick on the rolled-back build re-runs the smokes and
 *    closes the Rx verified, or carded as a false rollback. A regression that does not reproduce is a flake: no rollback, no card.
 *    Nothing is restarted here (the installed services follow install.json through their own upgrade watch) — never a
 *    land-train-serve kickstart.
 *
 * 세 얼굴: 관측 = <stateRoot>/land-graph/rail-watch.json (last commit · per-smoke result · cards · rx) ⊕ the CLI JSON line ·
 * 판단 근거 = smoke id ⊕ exit/output tail ⊕ the rail range prev..now ⊕ rail-watch.yaml rollback · 수복과 인계 = the auto rollback
 * (rail installs only) ⊕ the card's revert commands (a person runs them).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tickIntakeCanary, type IntakeCanary } from './train/intake-canary.js';
import { join } from 'node:path';
import { readScheduledRunsChoice, scheduledRunsLine, writeScheduledRunsChoice, type ScheduledRunsChoice } from '../loops/scheduled-runs-root.js';

export interface Smoke { id: string; argv: string[] }
export interface SmokeResult { id: string; ok: boolean; detail: string; elapsedMs?: number; failure?: 'missing-tools' }
export interface Suspect { pr: number; sha: string; title: string }

/** Read-only, fast (< 2 s each on mshq 11-26), and on the paths a broken build breaks first: boot, land graph, triggers, decisions. */
export const SMOKES: readonly Smoke[] = [
  { id: 'version', argv: ['--version'] },
  { id: 'land-graph-status', argv: ['land', 'graph', 'status', '--json'] },
  { id: 'loop-trigger-list', argv: ['loop', 'trigger', 'list'] },
  { id: 'decisions-list', argv: ['decisions', 'list'] },
];

export interface RailWatchState {
  sha: string | null;
  at: string | null;
  smoke: Record<string, boolean>;
  /** The builds measured so far (newest last · kept 50): another eye tells the owners about an install that is missing here. */
  seen?: string[];
  /** Dedupe keys of cards already raised («<sha12>:<smoke ids>»). */
  carded: string[];
  /** RAIL-WATCH-ROLLBACK prescription rows (newest last · kept 50). */
  rx?: RollbackRx[];
  retryAfter?: string;
  retryReason?: string;
}

export interface RollbackRx {
  at: string; sha: string; prev: string; smokes: string[];
  door: string; undo: string; verifyBy: string;
  status: 'open' | 'verified' | 'false-rollback';
  /** Failed readings leading to this rollback, in observation order. */
  checks?: SmokeResult[];
  checkedAt?: string;
}

export interface RailWatchRollbackPolicy {
  enabled: boolean;
  /** false = a confirmed regression only raises the card. */
  auto: boolean;
  /** Extra smoke runs on the same build that must fail again before a rollback (a flake never rolls back). */
  confirmReads: number;
  maxPerDay: number;
  cooldownMin: number;
  /** install.json `source` of a rail install (regex) — anything else is a person's install and is never rolled back. */
  railSourcePattern: string;
  /** The next tick must verify within this many minutes (the Rx row's verify_by). */
  verifyMin: number;
  timeoutBackoffMin?: number;
  /** Smokes that raise a card but never roll back alone. */
  cardOnly?: readonly string[];
}

export interface RailWatchDeps {
  now(): Date;
  stateRoot: string;
  /** Commit the rail installed (install.json `commit`); null = unreadable. */
  installedSha(): string | null;
  runSmokes(): SmokeResult[];
  runPreviousSmokes?(ids: readonly string[]): SmokeResult[];
  railBusy?(): boolean;
  /** SCHEDULED-RUNS-ON-PREVIOUS: could the build `sha` take the scheduled runs of the installed one? `on` = the switch. */
  scheduledRuns?: { on: boolean; take(sha: string): Pick<ScheduledRunsChoice, 'from' | 'root' | 'why'> };
  /** Squash-merged PRs on main in (from, to] — the suspects of a regression between two rails. */
  landedBetween(from: string, to: string): Suspect[] | null;
  post(to: string, body: string): void;
  recipients: readonly string[];
  intake?: IntakeCanary;
  /** Measure landing stall even when no new rail was installed. */
  landingStall?(now: Date): void;
  /** RAIL-WATCH-ROLLBACK (absent = card only, the pre-12-09 behaviour). */
  rollbackPolicy?: RailWatchRollbackPolicy;
  /** install.json `source` of the installed build (null = unreadable). */
  installSource?(): string | null;
  /** The existing door: install.json previous becomes current. */
  rollback?(): { ok: true; to: string | null } | { ok: false; reason: string };
}

export interface RailWatchResult {
  status: 'rail-busy' | 'inconclusive' | 'unknown-sha' | 'same-rail' | 'baseline' | 'ok' | 'known-break' | 'regressed' | 'flake' | 'rolled-back' | 'rollback-verified' | 'false-rollback';
  sha: string | null; prev: string | null;
  smoke?: SmokeResult[]; regressed?: string[]; suspects?: Suspect[]; carded?: boolean;
  /** Why no rollback was taken on a regression (manual install · once per sha · daily cap · cooldown · door refused). */
  rollbackSkipped?: string;
  rx?: RollbackRx;
  reason?: string;
}

const statePath = (root: string) => join(root, 'land-graph', 'rail-watch.json');

export function readRailWatch(root: string): RailWatchState {
  try {
    const j = JSON.parse(readFileSync(statePath(root), 'utf8')) as Partial<RailWatchState>;
    return { sha: typeof j.sha === 'string' ? j.sha : null, at: typeof j.at === 'string' ? j.at : null,
      smoke: j.smoke && typeof j.smoke === 'object' ? j.smoke : {}, carded: Array.isArray(j.carded) ? j.carded.filter((x): x is string => typeof x === 'string') : [],
      retryAfter: j.retryAfter, retryReason: j.retryReason,
      ...(Array.isArray(j.seen) ? { seen: j.seen.filter((x): x is string => typeof x === 'string') } : {}),
      rx: Array.isArray(j.rx) ? j.rx.filter((r): r is RollbackRx => !!r && typeof r === 'object' && typeof (r as RollbackRx).sha === 'string') : [] };
  } catch { return { sha: null, at: null, smoke: {}, carded: [], rx: [] }; }
}

function writeRailWatch(root: string, s: RailWatchState): void {
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  const tmp = `${statePath(root)}.${process.pid}.tmp`;
  const seen = [...new Set([...readRailWatch(root).seen ?? [], ...(s.rx ?? []).map(r => r.sha), ...(s.sha ? [s.sha] : [])])].slice(-50);
  writeFileSync(tmp, JSON.stringify({ ...s, seen }, null, 2));
  renameSync(tmp, statePath(root)); // atomic: a crash mid-write never leaves a half state read as «no baseline»
}

/** The one-line revert a person runs (a revert PR through the normal land path — never an auto-revert). */
export function revertCommand(s: Suspect, smokes: readonly string[], railSha: string): string {
  const b = `revert-${s.pr}`;
  return `cd ~/elanous-hq/repo.git && git fetch -q origin main && git switch -c ${b} origin/main && git revert --no-edit ${s.sha} && git push -u origin ${b} `
    + `&& gh pr create --base main --head ${b} --title "revert: #${s.pr} (post-rail regression: ${smokes.join(', ')})" `
    + `--body "rail-watch: ${smokes.join(', ')} passed on the previous rail and fail on ${railSha.slice(0, 12)} · suspect #${s.pr} ${s.sha.slice(0, 12)}"`;
}

export function regressionCard(input: { sha: string; prev: string; failed: SmokeResult[]; suspects: Suspect[] | null; rolledBack?: boolean; rollbackSkipped?: string; scheduledRuns?: string }): string {
  const ids = input.failed.map(f => f.id);
  const lines = [`[rail-watch · post-rail regression] rail ${input.prev.slice(0, 12)} → ${input.sha.slice(0, 12)}: ${ids.join(', ')} passed before and fail now.`];
  for (const f of input.failed) lines.push(`  ✗ ${f.id}: ${f.detail.slice(0, 160)}`);
  if (input.suspects === null) lines.push('  suspects: main log unreadable — `git log --oneline ' + `${input.prev.slice(0, 12)}..${input.sha.slice(0, 12)}` + '`');
  else if (!input.suspects.length) lines.push('  suspects: no squash-merged PR in the range (host/config change?) — check the rail log');
  else {
    lines.push(`  suspects (${input.suspects.length}, newest first) · revert one with:`);
    for (const s of input.suspects) lines.push(`  #${s.pr} «${s.title.slice(0, 60)}» ${s.sha.slice(0, 12)}\n    ${revertCommand(s, ids, input.sha)}`);
  }
  if (input.scheduledRuns && !input.rolledBack) lines.push(`  ${input.scheduledRuns}`);
  if (input.rolledBack) lines.push(`  Auto rolled back to the previous build ${input.prev.slice(0, 12)} (self-update --rollback · confirmed re-measure) — the next tick verifies. Still revert the PR the failure names; the next rail re-checks.`);
  else lines.push(`  Not auto-reverted${input.rollbackSkipped ? ` (${input.rollbackSkipped})` : ''}. Revert the PR the failure names (check the smoke output), then the next rail re-checks.`);
  return lines.join('\n');
}

const MIN_MS = 60_000; // not-policy: unit conversion

/** Why a confirmed regression is NOT rolled back (null = roll back). */
export function rollbackRefusal(p: RailWatchRollbackPolicy, st: RailWatchState, sha: string, source: string | null, nowMs: number): string | null {
  if (!p.enabled) return 'rollback disabled (rail-watch.yaml)';
  if (!p.auto) return 'automatic rollback is off (rail-watch.yaml rollback.auto)';
  if (source === null || !new RegExp(p.railSourcePattern).test(source)) return `not a rail install (source ${source ?? 'unreadable'}) — a person's install is never rolled back`;
  const rx = st.rx ?? [];
  if (rx.some(r => r.sha === sha)) return 'already rolled back once for this build';
  const day = rx.filter(r => nowMs - Date.parse(r.at) < 1440 * MIN_MS); // not-policy: «per day» = 1440 min
  if (day.length >= p.maxPerDay) return `daily cap ${p.maxPerDay} reached`;
  const last = rx[rx.length - 1];
  if (last && nowMs - Date.parse(last.at) < p.cooldownMin * MIN_MS) return `cooldown ${p.cooldownMin} min`;
  return null;
}

/** The installed build's scheduled runs lost their tools: name the last build whose runs were fine as the one that may take them. */
function moveScheduledRuns(d: RailWatchDeps, st: RailWatchState, at: string): { line: string; why?: string } | null {
  if (!d.scheduledRuns) return null;
  const good = st.smoke['scheduled-tools'] === true ? st.sha : readScheduledRunsChoice(d.stateRoot)?.sha ?? null;
  const choice = good ? { ...d.scheduledRuns.take(good), sha: good, at } : null;
  if (choice) writeScheduledRunsChoice(d.stateRoot, choice);
  return { line: scheduledRunsLine(choice, d.scheduledRuns.on), ...(choice?.why ? { why: choice.why } : {}) };
}

export function tickRailWatch(d: RailWatchDeps): RailWatchResult {
  const sha = d.installedSha();
  const st = readRailWatch(d.stateRoot);
  const at = d.now().toISOString();
  d.landingStall?.(new Date(at));
  if (d.intake) tickIntakeCanary(d.intake, d.stateRoot, Date.parse(at), sha, (to, body) => d.post(to, body));
  if (!sha) return { status: 'unknown-sha', sha: null, prev: st.sha };
  if (d.railBusy?.()) return { status: 'rail-busy', sha, prev: st.sha };
  if (st.retryAfter && Date.parse(at) < Date.parse(st.retryAfter)) return { status: 'inconclusive', sha, prev: st.sha, reason: st.retryReason };
  let timeoutReason = 'verification-timeout';
  const inconclusive = (): RailWatchResult => {
    writeRailWatch(d.stateRoot, { ...st, retryReason: timeoutReason, retryAfter: new Date(Date.parse(at) +
      (d.rollbackPolicy?.timeoutBackoffMin ?? 0) * MIN_MS).toISOString() });
    return { status: 'inconclusive', sha, prev: st.sha, reason: timeoutReason };
  };
  const timeout = (s: SmokeResult) => !s.ok && s.detail.startsWith('exit timeout');
  const hostSlow = (results: SmokeResult[]): boolean => {
    const ids = results.filter(timeout).map(s => s.id);
    if (!ids.length) return false;
    if (d.railBusy?.()) { timeoutReason = 'rail-busy'; return true; }
    const previous = d.runPreviousSmokes?.(ids) ?? [];
    timeoutReason = ids.every(id => previous.some(s => s.id === id && timeout(s))) ? 'host-load' : 'previous-control-not-passing';
    // Missing/failed control is not evidence against the new build either.
    return ids.some(id => !previous.some(s => s.id === id && s.ok));
  };
  // RAIL-WATCH-ROLLBACK verify: an open Rx whose rollback target is the build installed now → re-run the smokes once.
  const open = (st.rx ?? []).find(r => r.status === 'open' && r.prev === sha);
  if (open) {
    const smoke = d.runSmokes();
    if (d.railBusy?.() || smoke.some(s => s.detail === 'rail-busy')) return { status: 'rail-busy', sha, prev: st.sha };
    if (smoke.some(timeout)) return inconclusive();
    const still = smoke.filter(x => open.smokes.includes(x.id) && !x.ok).map(x => x.id);
    const closed: RollbackRx = { ...open, status: still.length ? 'false-rollback' : 'verified', checkedAt: at };
    const rx = (st.rx ?? []).map(r => (r === open ? closed : r));
    if (still.length) for (const to of d.recipients) { try { d.post(to, `[rail-watch · false rollback] rolled back ${open.sha.slice(0, 12)} → ${sha.slice(0, 12)} but ${still.join(', ')} still fail on the previous build — not the new build's fault (host/config?). No second automatic move.`); } catch { /* the Rx row carries it */ } }
    writeRailWatch(d.stateRoot, { ...st, sha, at, smoke: Object.fromEntries(smoke.map(x => [x.id, x.ok])), rx });
    return { status: still.length ? 'false-rollback' : 'rollback-verified', sha, prev: open.sha, smoke, rx: closed };
  }
  if (st.sha === sha) { writeRailWatch(d.stateRoot, { ...st, at }); return { status: 'same-rail', sha, prev: st.sha }; }
  const smoke = d.runSmokes();
  if (d.railBusy?.() || smoke.some(s => s.detail === 'rail-busy')) return { status: 'rail-busy', sha, prev: st.sha };
  if (hostSlow(smoke)) return inconclusive();
  // The rail may install again while the smokes run: results then belong to no single commit — re-run next tick.
  if (d.installedSha() !== sha) return { status: 'unknown-sha', sha, prev: st.sha };
  const now: Record<string, boolean> = Object.fromEntries(smoke.map(s => [s.id, s.ok]));
  if (!st.sha) { writeRailWatch(d.stateRoot, { sha, at, smoke: now, carded: st.carded }); return { status: 'baseline', sha, prev: null, smoke }; }
  // Regression = failed now AND observed passing on the previous rail. A smoke the previous rail never ran is unobserved:
  // its first result is its baseline, never a regression.
  let failed = smoke.filter(s => !s.ok && st.smoke[s.id] === true);
  // A policy error or an absent measurement is not evidence that a tool is missing.
  const missingTools = (results: SmokeResult[]) => results.some(s => s.id === 'scheduled-tools' && !s.ok && s.failure === 'missing-tools');
  let confirmedTools = missingTools(smoke);
  const p = d.rollbackPolicy;
  const regression = failed.length > 0;
  // Scheduled-run routing always requires a re-read, including a known break and when rollback is disabled.
  const confirms = Math.max(failed.some(timeout) ? 1 : 0, confirmedTools && d.scheduledRuns ? 1 : 0, p?.enabled && d.rollback && regression ? p.confirmReads : 0);
  const checks = [...failed];
  for (let i = 0; i < confirms && (failed.length || confirmedTools); i++) {
    if (d.railBusy?.()) return { status: 'rail-busy', sha, prev: st.sha };
    let again = d.runSmokes();
    if (d.railBusy?.() || again.some(s => s.detail === 'rail-busy')) return { status: 'rail-busy', sha, prev: st.sha };
    if (hostSlow(again)) return inconclusive();
    checks.push(...again.filter(a => !a.ok && failed.some(f => f.id === a.id)));
    // A control run must precede the last new-build reading, even when the last confirmation timed out.
    if (i === confirms - 1 && again.some(timeout)) {
      again = d.runSmokes();
      if (d.railBusy?.() || again.some(s => s.detail === 'rail-busy')) return { status: 'rail-busy', sha, prev: st.sha };
      checks.push(...again.filter(a => !a.ok && failed.some(f => f.id === a.id)));
    }
    if (d.installedSha() !== sha) return { status: 'unknown-sha', sha, prev: st.sha };
    if (failed.some(f => !again.some(a => a.id === f.id))) { timeoutReason = 'new-check-missing'; return inconclusive(); }
    failed = failed.filter(f => again.some(a => a.id === f.id && !a.ok));
    confirmedTools = confirmedTools && missingTools(again);
  }
  if (regression && !failed.length) return { status: 'flake', sha, prev: st.sha, smoke };
  const runs = () => confirmedTools ? moveScheduledRuns(d, st, at) : null;
  if (!regression) {
    const runsNote = runs();
    if (runsNote?.why && d.scheduledRuns?.on) for (const to of d.recipients) d.post(to, `[rail-watch] rail ${sha.slice(0, 12)}: scheduled runs still find no tools. ${runsNote.line}`);
    writeRailWatch(d.stateRoot, { ...st, sha, at, smoke: now }); return { status: smoke.every(s => s.ok) ? 'ok' : 'known-break', sha, prev: st.sha, smoke };
  }
  const key = `${sha.slice(0, 12)}:${failed.map(f => f.id).sort().join(',')}`;
  const suspects = d.landedBetween(st.sha, sha);
  let rolled: RollbackRx | null = null; let rollbackSkipped: string | undefined;
  if (p && d.rollback) {
    if (d.railBusy?.()) return { status: 'rail-busy', sha, prev: st.sha };
    if (d.installedSha() !== sha) return { status: 'unknown-sha', sha, prev: st.sha };
    const why = failed.every(f => p.cardOnly?.includes(f.id)) ? `card only for ${failed.map(f => f.id).join(', ')} (rail-watch.yaml)`
      : rollbackRefusal(p, st, sha, d.installSource?.() ?? null, d.now().getTime());
    if (why) rollbackSkipped = why;
    else {
      const r = d.rollback();
      if (!r.ok) rollbackSkipped = `rollback door refused: ${r.reason}`;
      else rolled = { at, sha, prev: r.to ?? d.installedSha() ?? st.sha, smokes: failed.map(f => f.id), checks: checks.filter(c => failed.some(f => f.id === c.id)), door: 'self-update --rollback (install.json previous)',
        undo: `self-update reinstall of ${sha.slice(0, 12)} (the rail's next install)`, verifyBy: new Date(d.now().getTime() + p.verifyMin * MIN_MS).toISOString(), status: 'open' };
    }
  }
  // Publish only after rollback has refused or been skipped, never while it is in progress.
  const runsNote = rolled ? null : runs();
  // One card per (commit · smoke set · recipient): a recipient that already got it is never posted again, a failed post
  // is retried next tick (the rail is not marked seen until every recipient has the card).
  const body = regressionCard({ sha, prev: rolled?.prev ?? st.sha, failed, suspects, rolledBack: !!rolled, ...(rollbackSkipped ? { rollbackSkipped } : {}), ...(runsNote ? { scheduledRuns: runsNote.line } : {}) });
  const sent: string[] = []; let postFailed = false; let postError: unknown;
  for (const to of d.recipients) {
    const k = `${key}@${to}`;
    if (st.carded.includes(k)) continue;
    try { d.post(to, body); sent.push(k); } catch (e) { postFailed = true; postError = e; }
  }
  const carded = [...st.carded, ...sent].slice(-100);
  const rx = rolled ? [...(st.rx ?? []), rolled].slice(-50) : st.rx ?? [];
  if (postFailed) { // a boolean, not the thrown value: `throw null` / `throw 0` is still a failed post
    writeRailWatch(d.stateRoot, rolled ? { ...st, at, carded, rx } : { ...st, at, carded });
    throw postError instanceof Error ? postError : new Error(`card post failed: ${String(postError)}`);
  }
  // Rolled back: the previous rail's build is installed again — keep its smoke record as the baseline; the next tick verifies.
  if (rolled) { writeRailWatch(d.stateRoot, { sha: rolled.prev, at, smoke: st.smoke, carded, rx }); return { status: 'rolled-back', sha, prev: st.sha, smoke, regressed: failed.map(f => f.id), ...(suspects ? { suspects } : {}), carded: sent.length > 0, rx: rolled }; }
  // The failing smokes stay recorded as failing: the next rail cards only what regresses again from a pass.
  writeRailWatch(d.stateRoot, { sha, at, smoke: now, carded, rx });
  return { status: 'regressed', sha, prev: st.sha, smoke, regressed: failed.map(f => f.id), ...(suspects ? { suspects } : {}), carded: sent.length > 0, ...(rollbackSkipped ? { rollbackSkipped } : {}) };
}

/** `git log --format=%H%x09%s from..to` (first-parent squash subjects «… (#N)») → suspects, newest first. */
export function parseSuspects(log: string): Suspect[] {
  const out: Suspect[] = [];
  for (const line of log.split('\n')) {
    const tab = line.indexOf('\t'); if (tab < 0) continue;
    const sha = line.slice(0, tab); const title = line.slice(tab + 1);
    const m = /\(#(\d+)\)\s*$/.exec(title);
    if (m && /^[0-9a-f]{40}$/.test(sha)) out.push({ pr: Number(m[1]), sha, title: title.replace(/\s*\(#\d+\)\s*$/, '') });
  }
  return out;
}

export const installJsonCommit = (installRoot: string): string | null => {
  try {
    const p = join(installRoot, 'install.json'); if (!existsSync(p)) return null;
    const c = (JSON.parse(readFileSync(p, 'utf8')) as { commit?: unknown }).commit;
    return typeof c === 'string' && /^[0-9a-f]{7,40}$/i.test(c) ? c : null;
  } catch { return null; }
};
