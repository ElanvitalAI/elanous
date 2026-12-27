// RELEASE-CUT-TRIGGER-OWNER (0.4.1 P0 · 대표 11-30 05:2x «바로 시작 · 컷 한순간 전체가 0.4.1 일을 시작해야 한다»).
//
// S: the release graph runs a version only when config `release.graph.mode = live` ∧ `release.graph.version = <v>`; after the
//    11-29 federation change nobody owned that knob (the release manager's never_auto held «release.graph.version 바꾸기» and
//    «컷 실행»), so it stayed 0.3.39 and the 0.3.40 cut at 04:00 had no run — eln OP cut by hand at 04:28 and the graph's own
//    cut later failed on the existing worktree (exit 128).
// C: the cut time is a fact (release schedule `cutAt`), the run creation is idempotent (`createRun` no-clobber link), and the
//    countdown executor (graphs/release-rocket/release-rocket.yaml · 2-min tick) already walks any live run.
// Q: who turns the knob and opens the run at the cut time, without a new door?
// A: the release manager (loop agent release-rocket) — its `start-cut-run` action calls this one function: knob → the cut
//    version (one ledger row: from → to · by · cause) ⊕ the quick-surgery run (createdBy release-rocket). Mode stays the OP's
//    knob (never flipped here). Undo = the ledger row's `from` (set it back) · the run is archived by hand.
//
// 세 얼굴: 관측 = `<stateRoot>/release-graph/version-knob.jsonl` (one row per change) ⊕ the run's `created` row (by) ·
//          판단 근거 = the release schedule row (cutAt passed) — the caller decides, this only writes ·
//          수복과 인계 = a backward move is refused (never re-opens an older version) · an unreadable config throws → the
//          caller's action fails (journal ⊕ the L0 escalation for a late cut).
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getElanousConfigDirOverride } from '../elanous-config-dir.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { withFileLockSync } from '../storage/file-lock.js';
import { userConfigPath } from '../user-config.js';
import { compareBoardVersions, isBoardVersion } from './current-board.js';
import { createRun, loadRun, type ReleaseClock } from './release-graph-exec.js';
import { writeSchedule } from './feature-store.js';
import { nextBoardSchedule } from './next-board-schedule.js';
import { loadReleaseCadencePolicy } from '../kit/release-cadence/index.js';

/** The config file the release graph reads (release-graph-cli readConfig): the instance root in a config-dir universe. */
export function releaseGraphConfigPath(): string {
  return getElanousConfigDirOverride() ? join(effectiveInstanceRoot(), 'config.json') : userConfigPath();
}

export interface GraphKnob { readonly mode: string | null; readonly version: string | null }

/** `release.graph.{mode,version}` straight from the file — nulls when unset or unreadable. */
export function readGraphKnob(path = releaseGraphConfigPath()): GraphKnob {
  try {
    const g = (JSON.parse(readFileSync(path, 'utf8')) as { release?: { graph?: { mode?: unknown; version?: unknown } } }).release?.graph;
    return { mode: typeof g?.mode === 'string' ? g.mode : null, version: typeof g?.version === 'string' ? g.version : null };
  } catch { return { mode: null, version: null }; }
}

export function knobLedgerPath(stateRoot: string): string { return join(stateRoot, 'release-graph', 'version-knob.jsonl'); }

/**
 * Set `release.graph.version` = `version` (raw JSON read-modify-write under the config lock — every other key kept). Same
 * value keeps the config and still repairs a pending publish schedule. Older than the current value = refused (the knob only moves forward). One ledger row per change.
 */
export function setGraphVersion(input: { stateRoot: string; version: string; by: string; cause: string; now: Date; path?: string; published?: string; ledgerRoot?: string; recovery?: boolean }): { from: string | null; to: string; changed: boolean } {
  if (!isBoardVersion(input.version)) throw new Error(`release.graph.version must be x.y.z: ${input.version}`);
  const path = input.path ?? releaseGraphConfigPath();
  mkdirSync(dirname(path), { recursive: true });
  const r = withFileLockSync(`${path}.lock`, () => {
    const original = existsSync(path) ? readFileSync(path, 'utf8') : '{}';
    const raw = JSON.parse(original) as Record<string, unknown>;
    const release = (raw.release && typeof raw.release === 'object' ? raw.release : (raw.release = {})) as Record<string, unknown>;
    const graph = (release.graph && typeof release.graph === 'object' ? release.graph : (release.graph = {})) as Record<string, unknown>;
    const from = typeof graph.version === 'string' ? graph.version : null;
    const changed = from !== input.version;
    if (!changed && !input.published) return { from, to: input.version, changed };
    // Recheck the delegation under the lock. A concurrent operator edit wins.
    if (input.published && (graph.mode !== 'live' || (changed && (input.recovery || from !== input.published)))) {
      throw new Error(`release approval changed while publishing ${input.published}`);
    }
    if (from && isBoardVersion(from) && compareBoardVersions(input.version, from) < 0) throw new Error(`release.graph.version ${from} → ${input.version} refused: the knob only moves forward`);
    graph.version = input.version;
    const tmp = `${path}.knob.tmp`;
    let renamed = false;
    const approve = () => {
      if (!changed) return;
      writeFileSync(tmp, `${JSON.stringify(raw, null, 2)}\n`, { mode: 0o600 });
      renameSync(tmp, path);
      renamed = true;
      try { chmodSync(path, 0o600); } catch { /* best effort, as saveUserConfig */ }
    };
    if (input.published) {
      const root = input.ledgerRoot ?? input.stateRoot;
      const schedule = nextBoardSchedule(input.version, root, input.stateRoot, input.now, true);
      try {
        writeSchedule(input.version, schedule, input.by, root, approve);
      } catch (error) {
        // SQLite COMMIT failed after rename. Restore while we still hold the config lock.
        if (renamed) {
          writeFileSync(tmp, original, { mode: 0o600 });
          renameSync(tmp, path);
        }
        throw error;
      }
    } else approve();
    return { from, to: input.version, changed };
  });
  if (r.changed) {
    const ledger = knobLedgerPath(input.stateRoot);
    mkdirSync(dirname(ledger), { recursive: true });
    appendFileSync(ledger, `${JSON.stringify({ at: input.now.toISOString(), key: 'release.graph.version', from: r.from, to: r.to, by: input.by, cause: input.cause })}\n`);
  }
  return r;
}

/** The cut-time owner's one step: knob → `version` ⊕ the quick-surgery run (idempotent: an existing run is kept). */
export function startCutRun(input: { stateRoot: string; version: string; clock: ReleaseClock; by: string; cause: string; now: Date; path?: string }): { from: string | null; to: string; knobChanged: boolean; created: boolean; createdBy: string | null } {
  const knob = setGraphVersion(input);
  const had = loadRun(input.stateRoot, input.version);
  const run = had ?? createRun(input.stateRoot, { version: input.version, quick: true, clock: input.clock, profile: 'quick-surgery', by: input.by }, input.now);
  return { from: knob.from, to: knob.to, knobChanged: knob.changed, created: !had, createdBy: run.createdBy ?? null };
}

// ── the cut-time owner's rules (the release manager's body routes them · RELEASE-CUT-TRIGGER-OWNER) ──────────────────
/** The version whose cut time has come while the knob or the run is not on it (RELEASE-CUT-TRIGGER-OWNER). */
export interface CutDue {
  readonly version: string;
  readonly clock: ReleaseClock;
  readonly graphVersion: string | null;
  readonly graphMode: string | null;
  readonly hasRun: boolean;
  /** A hand cut already in place (cut.sha, first 12) — the graph adopts it; null = none. */
  readonly handCut: string | null;
}


/** The trigger the cut wake runs once (graphs/triggers/idle-with-work-wake.yaml · its own ledger dedupes per seat). */
export const CUT_WAKE_TRIGGER = 'idle-with-work-wake';

const BARE = /^\d+\.\d+\.\d+$/u;
const cmpV = (a: string, b: string): number => { const x = a.split('.').map(Number); const y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!; return 0; };

function scheduleClock(
  r: { version: string; rehearsalAt?: string | null; cutAt: string; publishAt?: string | null },
  cadence: ReturnType<typeof loadReleaseCadencePolicy>,
): ReleaseClock | null {
  if (!BARE.test(r.version) || !r.publishAt) return null;
  const cut = Date.parse(r.cutAt); const pub = Date.parse(r.publishAt);
  const reh = r.rehearsalAt ? Date.parse(r.rehearsalAt) : pub - cadence.primary.rehearsalBeforePublishMin * 60_000; // 출처: 내부 문서 `YAML-SYSTEM` §3 #12
  if (![cut, pub, reh].every(Number.isFinite) || !(reh < cut && cut < pub)) return null;
  return { rehearsalAt: new Date(reh).toISOString(), cutAt: new Date(cut).toISOString(), publishAt: new Date(pub).toISOString() };
}

/**
 * The cut-due version — pure. The highest scheduled version whose cutAt has passed and which is not published; null when the
 * knob is already on it with a run, when it is older than the knob (the knob never moves back), or when nothing is due.
 */
export function cutDueOf(input: {
  now: Date;
  schedules: readonly { version: string; rehearsalAt?: string | null; cutAt: string; publishAt?: string | null }[];
  graph: { mode: string | null; version: string | null };
  hasRun(version: string): boolean;
  published(version: string): boolean;
  handCut?(version: string): string | null;
}): CutDue | null {
  const t = input.now.getTime();
  const cadence = loadReleaseCadencePolicy();
  let best: { version: string; clock: ReleaseClock } | null = null;
  for (const r of input.schedules) {
    const clock = scheduleClock(r, cadence);
    if (!clock || Date.parse(clock.cutAt) > t) continue;
    if (best && cmpV(r.version, best.version) <= 0) continue;
    if (input.published(r.version)) continue;
    best = { version: r.version, clock };
  }
  if (!best) return null;
  const gv = input.graph.version && BARE.test(input.graph.version) ? input.graph.version : null;
  if (gv && cmpV(best.version, gv) < 0) return null;
  const hasRun = input.hasRun(best.version);
  if (gv === best.version && hasRun) return null;
  return { version: best.version, clock: best.clock, graphVersion: input.graph.version, graphMode: input.graph.mode, hasRun, handCut: input.handCut?.(best.version) ?? null };
}

/** The scheduled release whose rehearsal window [rehearsalAt, cutAt) is open without a rehearsal run yet (REHEARSAL-STARTS-BY-ITSELF). */
export interface RehearsalDue {
  readonly version: string;
  readonly clock: ReleaseClock;
  /** Another version whose release run (cut/publish) is currently in flight — rehearsal waits. */
  readonly blockedByRun: string | null;
}

/**
 * The rehearsal-due version — pure. Highest scheduled version whose rehearsalAt has arrived (and cutAt has not),
 * which is not published and has neither a release run nor a rehearsal run yet.
 */
export function rehearsalDueOf(input: {
  now: Date;
  schedules: readonly { version: string; rehearsalAt?: string | null; cutAt: string; publishAt?: string | null }[];
  hasRun(version: string): boolean;
  hasRehearsal(version: string): boolean;
  published(version: string): boolean;
  otherRunning?(version: string): string | null;
}): RehearsalDue | null {
  const t = input.now.getTime();
  if (!Number.isFinite(t)) return null;
  const cadence = loadReleaseCadencePolicy();
  let best: { version: string; clock: ReleaseClock } | null = null;
  for (const r of input.schedules) {
    const clock = scheduleClock(r, cadence);
    if (!clock) continue;
    const reh = Date.parse(clock.rehearsalAt); const cut = Date.parse(clock.cutAt);
    if (reh > t || t >= cut) continue;
    if (best && cmpV(r.version, best.version) <= 0) continue;
    if (input.published(r.version) || input.hasRun(r.version) || input.hasRehearsal(r.version)) continue;
    best = { version: r.version, clock };
  }
  if (!best) return null;
  return { version: best.version, clock: best.clock, blockedByRun: input.otherRunning?.(best.version) ?? null };
}

/** The one-per-version marker of the cut wake (`<stateRoot>/release-graph/<v>/cut-wake.json` · written before the wake). */
export function cutWakeMarker(stateRoot: string, version: string): string { return join(stateRoot, 'release-graph', version, 'cut-wake.json'); }
