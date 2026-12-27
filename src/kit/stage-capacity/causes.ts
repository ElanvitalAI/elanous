// kit/stage-capacity/causes — STAGE-TABLE-REAL-CAUSE: why the waiting work of a stage waits, counted from what the ledgers say now.
//
// S: 12-20~22 the table's «why» only repeated its numbers. 39 council meetings then named causes that the ledgers did not show.
// C: a park row says «check queued» long after the check ended, so the row alone names the wrong owner.
// A: follow each waiting item to the record that decides it: the check's job file and last placement, the review's verdict on that head.
// Observe = the counts on the stage row · Judge = graphs/policies/stage-capacity.yaml wait_causes (reason → owner) · Recover = nothing here:
// the row tells every reader who can take the reason away. A sentence no rule knows is «other», a missing record is «no-record», and a ledger
// that was read only in part is named on the line. None of the three is ever turned into a reason.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentHome } from '../../loop-agent/memory.js';
import { liveGhTargetDeps, resolveGhTarget } from '../../steward/space/sources.js';
import { readOpenPrSnapshotFile } from '../gh-governor/open-pr-snapshot.js';
import { readRefusalCache } from '../judge-refusal-cache/index.js';
import { readReviewVerdictLive } from '../stage-ledger/review-live.js';
import { readSavedRounds } from '../review-loop/inter-round.js';
import { runGitCommand } from '../../git-fs/runner.js';
import { snapshotTargetOf } from '../work-pull/autopark-live.js';
import { LAUNCHER_WINDOW_MIN, launcherFacts } from '../pipeline-council/launcher.js';
import type { CauseCount, CauseCounts, StageCapacityPolicy } from './index.js';
import { outputRepo } from './output.js';
import { recoverStoppedHands } from '../../loop-agent/v3/stopped-hands-recovery.js';

type Row = Record<string, unknown>;
export interface Placement { readonly chosen: boolean; readonly skipped: readonly string[] }
export interface Job { readonly status: string; readonly rc: number | null }
export interface CauseIo {
  readonly job: (key: string) => Job | null;
  readonly placement: (key: string) => Placement | null;
  /** the verdict of the last finished review of that head · null = none */
  readonly review: (pr: number, head: string) => string | null;
  readonly sceneOnMain?: (scene: string) => boolean;
}

const WAITS = new Set(['train.parked', 'train.park-renew']);
const LEAVES = new Set(['train.unpark', 'train.unpark-drop', 'train.queue-drop', 'train.stale-evict', 'train.take', 'train.landed', 'individual.landed']);

export interface Parked { readonly why: string; readonly head: string | null; readonly at: number }
/** The open PRs as the shared list had them at `at` · a null head = open, head not known. */
export interface OpenList { readonly at: number; readonly heads: ReadonlyMap<number, string | null> }

/** The last park row of each PR that still waits. «shadow» = the hand line lands it, so the train does not wait for it. */
export function parkedNow(rows: readonly Row[], landed: Iterable<number>, open: OpenList | null = null): Map<number, Parked> {
  const waits = new Map<number, Parked>();
  for (const r of rows) {
    const prs = [r.pr, ...(Array.isArray(r.prs) ? r.prs : [])].filter((n): n is number => typeof n === 'number');
    for (const pr of prs) if (WAITS.has(String(r.event))) waits.set(pr, { why: String(r.why ?? ''), head: typeof r.head === 'string' ? r.head : null, at: Date.parse(String(r.at ?? '')) }); else if (LEAVES.has(String(r.event))) waits.delete(pr);
  }
  for (const pr of landed) waits.delete(pr);
  for (const [pr, w] of waits) if (w.why.startsWith('shadow:') || (open && open.at > w.at && !open.heads.has(pr))) waits.delete(pr);
  return waits;
}

/** main was not read, and the open list is missing or older than a row that waits: a landed PR may still be counted. */
export const mayHoldEnded = (waits: ReadonlyMap<number, Parked>, landed: unknown, open: OpenList | null): boolean =>
  !landed && [...waits.values()].some(w => !open || !(open.at > w.at));

export function checkCause(key: string, io: CauseIo): string {
  const job = io.job(key);
  if (!job) return 'no-record';
  if (job.status === 'done') return job.rc === 0 ? 'not-reboarded' : job.rc === null ? 'check-lost' : 'check-red';
  if (job.status === 'failed' || job.status === 'cancelled') return 'check-lost';
  if (job.status === 'running') return 'check-running';
  if (job.status !== 'queued') return 'no-record';
  const last = io.placement(key);
  return last && !last.chosen ? 'no-server' : 'check-queued';
}

const PARK: readonly (readonly [RegExp, string])[] = [
  [/held: |hold by |release-cut/i, 'held'], [/review pending/i, 'review-pending'], [/review fail/i, 'review-failed'], [/conflict/i, 'conflict'],
  [/guardian capacity|no eligible|no capable/i, 'no-server'], [/merge lock/i, 'merge-lock'],
  [/no answer in|infrastructure|unmeasured|timeout|LAND_CHECK|could not fetch/i, 'check-lost'], [/-red\b|classify-red|win-real/i, 'check-red'],
];
/** `now` = the PR's head today: a row about an older head says nothing about this one. */
export function parkCause(pr: number, w: Pick<Parked, 'why' | 'head'>, now: string | null, io: CauseIo): string {
  if (now && w.head && now !== w.head) return 'new-head';
  const key = /cheap-check-[0-9a-f]{16}/.exec(w.why)?.[0];
  if (key) return checkCause(key, io);
  const id = PARK.find(([re]) => re.test(w.why))?.[1] ?? 'other';
  if (id !== 'review-failed') return id;
  // the sentence is as old as the row: the review ledger says what that head's last review found (or the older head the sentence names)
  const named = /review fail by \S+ on ([0-9a-f]{12,40})/.exec(w.why)?.[1];
  const head = w.head ?? named ?? now;
  if (now && head && !now.startsWith(head)) return 'new-head';
  const verdict = (head ? io.review(pr, head) : null) ?? (named ? io.review(pr, named) : null);
  return !verdict || !['fail', 'pass', 'warn'].includes(verdict.toLowerCase()) ? 'no-record' : verdict.toLowerCase() === 'fail' ? 'review-failed' : 'review-passed';
}

export function judgeCause(why: string, io: CauseIo): string {
  if (why.includes('scene-red')) return 'proof-red';
  const missing = /계약 장면 미등록\s+(.+?)\s*\(착지 PR 이 장면을 쓰지 않음/.exec(why)?.[1];
  if (missing && missing.split(' · ').some(scene => io.sceneOnMain?.(scene.trim()))) return 'proof-not-accepted';
  if (!why.includes('Complete review_core')) return /^시뮬 영수 미충족|^Complete |^합성 통과|시뮬\/합성 사건 꼴/.test(why) ? 'no-proof' : 'other';
  if (why.includes('장면 부재')) return 'no-proof';
  // one head without a review holds the cell
  const verdicts = [...why.matchAll(/#(\d+)@([0-9a-f]{7,40})/g)].map(m => io.review(Number(m[1]), m[2]!));
  return verdicts.some(v => v?.toLowerCase() === 'fail') ? 'review-failed'
    : verdicts.some(v => v !== null && !['pass', 'warn'].includes(v.toLowerCase())) ? 'review-unclear'
      : !verdicts.length || verdicts.includes(null) ? 'review-pending' : 'review-unclear';
}

function count(ids: readonly string[], servers: readonly Placement[] = []): CauseCount[] {
  const tally = (xs: readonly string[]) => [...xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]);
  // the newest refusal shows the fleet as it is now
  const detail = tally(servers.at(-1)?.skipped ?? []).slice(0, 3).map(([w, n]) => `${w} ${n}`).join(' · ');
  return tally(ids).map(([id, n]) => ({ id, n, ...(id === 'no-server' && detail ? { detail } : {}) }));
}

/** Real recovery entry point paired with the hands-stalled cause. It delegates to the shipped hand-tab-health ladder. */
export async function recoverHandsForCause(root: string, nowMs: number, refused: string | null = null, input?: { available: boolean; reason: string }) {
  return recoverStoppedHands(root, nowMs, { refused, ...(input ? { input } : {}) });
}

function handCauses(root: string, nowMs: number, p: StageCapacityPolicy): { counts: CauseCount[]; gap?: string } {
  const maxAgeMs = p.sources.maxSnapshotAgeMin * 60_000;
  const fresh = (at: unknown) => typeof at === 'string' && Number.isFinite(Date.parse(at)) && nowMs - Date.parse(at) <= maxAgeMs && Date.parse(at) <= nowMs + 60_000;
  const readJson = (path: string): Record<string, any> | null => { try { return JSON.parse(readFileSync(path, 'utf8')) as Record<string, any>; } catch { return null; } };
  const nn = (v: unknown): number | null => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;

  const dsp = readJson(join(agentHome(root, 'dsp'), 'working-hands.json'));
  const fed = readJson(join(root, 'fed-state', 'snapshots', 'latest.json'));
  const sit = readJson(join(root, 'fed-state', 'snapshots', 'situation.json'));
  const scan = dsp && fresh(dsp.at) ? dsp : null;
  const facet = scan?.facet as Record<string, unknown> | undefined;
  const fedHands = fed && fresh(fed.at) ? (fed.totals as Record<string, unknown> | undefined)?.hands as Record<string, unknown> | undefined : undefined;
  const scanned = nn(facet?.working) !== null;
  const countsSource = scanned ? facet : fedHands;
  const stalled = nn(countsSource?.stalled ?? countsSource?.holding);
  const idle = nn(countsSource?.idle);
  const noPane = nn(fedHands?.noPane);
  const claimable = scan && 'rosterReady' in scan ? nn(scan.rosterReady) : nn(facet?.ready) ?? (sit && fresh(sit.at) ? nn(sit.readyCells) : null);

  const counts: CauseCount[] = [];
  if (stalled !== null && stalled > 0) counts.push({ id: 'hands-stalled', n: stalled });
  if (idle !== null && idle > 0 && (claimable === null || claimable > 0)) counts.push({ id: 'hands-idle', n: claimable !== null ? Math.min(idle, claimable) : idle });
  if (noPane !== null && noPane > 0) counts.push({ id: 'hands-no-pane', n: noPane });

  const pool = readJson(join(agentHome(root, 'guardian'), 'hand-pool.json'));
  if (pool && fresh(pool.at) && typeof pool.plan?.blocked === 'string' && pool.plan.blocked) {
    counts.push({ id: 'hands-pool-blocked', n: 1, detail: pool.plan.blocked });
  }
  const idleHands = readJson(join(agentHome(root, 'dsp'), 'idle-hands.json'));
  if (idleHands && fresh(idleHands.at) && idleHands['dsp-silent'] === true) {
    counts.push({ id: 'dsp-silent', n: 1, ...(typeof idleHands.cause === 'string' && idleHands.cause && idleHands.cause !== 'unknown' ? { detail: idleHands.cause } : {}) });
  }
  const lf = launcherFacts(root, nowMs);
  if (lf && lf.busyMin >= 20 && lf.left > lf.placed && lf.placed < 10) {
    counts.push({ id: 'launcher-jam', n: 1, detail: `${lf.placed}/${LAUNCHER_WINDOW_MIN}m · wait ${lf.left}` });
  }
  counts.sort((a, b) => b.n - a.n);
  return { counts };
}

export function gatherCauses(root: string, nowMs: number, p: StageCapacityPolicy, seen: { pregate: readonly string[]; pregateWhole: boolean; landed: Iterable<number> | null; tailSince: (path: string, bytes: number, since: number, keep?: (line: string) => boolean) => { rows: Row[]; covers: boolean } | null }): CauseCounts {
  const since = nowMs - p.rates.windowH * 3_600_000; // not-policy: unit conversion
  const inside = (r: Row) => { const at = Date.parse(String(r.at ?? '')); return at >= since && at <= nowMs; };
  // a queued job is placed again on every dispatch, so the short tail holds the newest answer for each one that still waits
  const placements = new Map<string, Placement>();
  for (const r of seen.tailSince(join(root, 'gate-desk', 'events.jsonl'), Math.min(p.sources.deskTailBytes, 8_000_000), nowMs, l => l.includes('"ev":"placement"'))?.rows ?? []) // not-policy: about 40 minutes of dispatches
    if (typeof r.key === 'string' && inside(r)) {
      placements.delete(r.key);
      // An incomplete latest decision supersedes an older refusal, but is not itself a refusal.
      if (r.chosen === null || typeof r.chosen === 'string') placements.set(r.key, { chosen: r.chosen !== null, skipped: r.skipped && typeof r.skipped === 'object' && !Array.isArray(r.skipped) ? Object.values(r.skipped as Record<string, unknown>).map(String) : [] });
    }
  // A table can name the same head in many cells. Read each PR's saved files only once per table.
  const saved = new Map<number, ReturnType<typeof readSavedRounds>>();
  let scenes: Set<string> | undefined;
  const io: CauseIo = {
    sceneOnMain: scene => {
      if (!scenes) {
        const r = runGitCommand(outputRepo(), ['grep', '-E', String.raw`^ *- *(\{ *)?id: `, 'origin/main', '--', 'src/ux-sim/worlds/packs'], { timeout: 10_000 });
        scenes = new Set(r.status === 0 ? [...r.stdout.matchAll(/:src\/ux-sim\/worlds\/packs\/([^/\n]+)\/[^:\n]+:.*?\bid:\s*['"]?([^\s'",}]+)/gmu)].map(m => `${m[1]}/${m[2]}`.toLowerCase()) : []);
      }
      return scenes.has(scene.toLowerCase());
    },
    placement: key => placements.get(key) ?? null,
    job: key => {
      try { const j = JSON.parse(readFileSync(join(root, 'gate-desk', 'jobs', `${key}.json`), 'utf8')) as { status?: string; result?: { rc?: unknown } }; return { status: String(j.status), rc: typeof j.result?.rc === 'number' ? j.result.rc : null }; }
      catch { return null; }
    },
    review: (pr, head) => {
      const live = readReviewVerdictLive(root, pr, head);
      if (live !== null) return live;
      let history = saved.get(pr);
      if (!history) { history = readSavedRounds(pr, root); saved.set(pr, history); }
      const match = (name: string) => name === '*' || name.startsWith(`pr-${pr}-${head.slice(0, 12)}`);
      if (history.unreadableFiles.some(match)) return 'unreadable';
      const round = history.rounds.find(r => r.head.startsWith(head));
      return round?.verdict || (history.files.some(match) ? 'unreadable' : null);
    },
  };
  const refused = [...placements.values()].filter(x => !x.chosen);
  const train = seen.tailSince(join(root, 'land-graph', 'train.jsonl'), p.sources.trainTailBytes, since);
  const list = readOpenPrSnapshotFile(root, snapshotTargetOf(resolveGhTarget(outputRepo(), liveGhTargetDeps())));
  const open: OpenList | null = list && nowMs - list.fetchedAt <= p.sources.maxSnapshotAgeMin * 60_000 // not-policy: unit conversion
    ? { at: list.fetchedAt, heads: new Map([...list.prs.map(x => [x.number, x.headRefOid] as const), ...(list.skipped ?? []).map(x => [x.number, null] as const)]) } : null;
  const waits = parkedNow(train?.rows.filter(inside) ?? [], seen.landed ?? [], open);
  const parked = count([...waits].map(([pr, w]) => parkCause(pr, w, open?.heads.get(pr) ?? null, io)), refused);
  const gaps = [...(train && !train.covers ? ['열차 원장 일부만 읽음'] : []), ...(mayHoldEnded(waits, seen.landed, open) ? ['끝난 PR 이 섞였을 수 있음'] : [])];
  const land = { counts: parked, ...(gaps.length ? { gap: gaps.join(', ') } : {}) };
  const judge = [...readRefusalCache(agentHome(root, 'judge-butler')).values()].filter(r => inside({ at: r.at })).map(r => judgeCause(r.why, io));
  return { hands: handCauses(root, nowMs, p), pregate: { counts: count(seen.pregate.map(k => checkCause(k, io)), refused), ...(seen.pregateWhole ? {} : { gap: '검사 원장 일부만 읽음' }) }, judge: { counts: count(judge) }, train: land, land };
}
