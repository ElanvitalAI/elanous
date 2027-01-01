// kit/fleet-conductor/goal-queue — goal writes that found the conductor's lock taken (FAILURE-GOAL-QUEUE).
// S: a repair goal enters the ledger under conductor.lock. C: a conductor run holds that lock from start to end, about three quarters of
//    the time, so the failure inbox lost most of its writes: 211 open failures carried «holds the ledger» on 12-22. Q: how does a write
//    get in without a second lock and without waiting? A: it is left here, one file per goal, and the conductor, which already holds the
//    lock, moves the files into its ledger at the start of its harvest, oldest first, a bounded number per run.
// 세 얼굴: 관측 = goalQueueState (how many wait · the oldest in minutes) ⊕ the conductor event `goal-queue` / 판단 근거 = the same rule
//          as a direct write (applyGoalWrite) / 수복과 인계 = a file goes away only after the ledger is saved · a refused write leaves
//          no goal, so its writer sees that and asks again · an unreadable file is renamed `.bad` and named in the event.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveRepairRowFor, takeRepair, type RepairWrite, type Row } from './external-goal.js';
import { UNNAMED } from './failure-causes.js';
import { applyQueuedStop, type AskTerms, type QueuedStop } from './ask-terms.js';
import { measuredElsewhere } from './measures.js';
import { retryableRepair } from '../../land-graph/train/main-red-state.js';
import { contractFromDocument, contractDocumentBlock } from '../goal-contract/index.js';

export type GoalWrite = RepairWrite | QueuedStop | { readonly at: string; readonly id: string } & (
  | { readonly op: 'launch'; readonly row: Row; readonly pr?: number; readonly head?: string; readonly retry: boolean; readonly retryMax?: number; readonly keepHosts: boolean }
  /** DSP: this goal waited longest behind a hold on the server's side, so it is placed first (seat-wait.ts) */
  | { readonly op: 'first' }
  /** RUN-DOCTOR's way on for a card the conductor gave up (doctor-triage.ts): one more try with what the last body said, or closed as done */
  | { readonly op: 'triage'; readonly batch: string; readonly way: string; readonly cause: string; readonly unknown?: true; readonly note: string; readonly by: string }
  /** close a goal of `why` that has not been placed yet */
  | { readonly op: 'retire'; readonly why: string; readonly summary: string });

const LAST_TRY = '\n\n## The last try failed\n';
/** One write into the ledger's goals. Throws when another live repair owns the PR; writing the same thing twice changes nothing. */
export function applyGoalWrite(goals: Record<string, Row>, w: GoalWrite, chunks?: Parameters<typeof measuredElsewhere>[0]['chunks']): void {
  const prior = goals[w.id];
  if (w.op === 'repair') {
    if (prior && prior.at === w.at && prior.repairHead === w.head) return;   // this very write, read once more after a round died
    const took = takeRepair(goals, w);
    if (took.at === 'busy') throw Error(took.why);
    return;
  }
  if (w.op === 'retire') {
    if (prior?.status === 'verified' && prior.why === w.why) Object.assign(prior, { status: 'done', summary: w.summary });
    return;
  }
  if (w.op === 'stop') { applyQueuedStop(goals as unknown as Parameters<typeof applyQueuedStop>[0], w); return; }
  if (w.op === 'first') {
    if (prior?.status === 'verified' && prior.wait) prior.wait = { ...prior.wait, first: true };
    return;
  }
  if (w.op === 'triage') {
    const waiting = prior?.status === 'autopsy' && prior.wait?.code === 'cause-unnamed';
    const held = prior?.status === 'verified' && prior.wait?.code === 'again-cause'; // it started too often: a named cause lets it go
    if (!prior || (prior.status !== 'carded' && !waiting && !held) || (prior.batch ?? '') !== w.batch ||
      (!held && prior.triageAnsweredBatch === w.batch) || (!waiting && prior.unnamedRetry?.batch === w.batch)) return; // moved on
    if (w.unknown && (!waiting || w.cause !== '' || w.way !== 'again' || !prior.host || !prior.batch || !prior.goal)) return;
    if (waiting && ((!w.unknown && (!w.cause.trim() || ['unnamed', 'unclassified'].includes(w.cause.trim().toLowerCase()))) ||
      !['again', 'prerequisite', 'split', 'partial', 'criteria', 'done'].includes(w.way) ||
      !Number.isFinite(Date.parse(w.at)) || !Number.isFinite(Date.parse(prior.wait!.since)) || Date.parse(w.at) < Date.parse(prior.wait!.since))) return;
    if (waiting) prior.triageAnsweredBatch = w.batch;
    if (waiting && w.unknown) {
      if (prior.unnamedRetry) return;
      prior.unnamedRetry = { batch: prior.batch!, host: prior.host! };
      prior.triedHosts = [...new Set([...prior.triedHosts, prior.host!])];
      delete prior.wait;
      prior.status = 'verified'; prior.progressAt = w.at; prior.why = 'doctor answered unknown: retry on another server';
      return;
    }
    if (held && (!w.cause.trim() || w.cause === UNNAMED)) return;
    if (held) delete prior.wait;
    if (waiting) { delete prior.wait; prior.cls = w.cause; }
    const ended = w.way === 'done';
    if (!ended && prior.goal) prior.goal = `${prior.goal.split(LAST_TRY)[0]}${LAST_TRY}${w.note}`;
    if (!ended && prior.host) prior.triedHosts = [...new Set([...prior.triedHosts, prior.host])];
    Object.assign(prior, { status: ended ? 'failed' : prior.goal ? 'verified' : 'routed', progressAt: w.at, why: `${w.by}: ${w.cause} → ${w.way}`,
      ...(w.way === 'partial' && !ended ? { goesOn: true } : {}),
      doctored: [...(prior.doctored ?? []), { at: w.at, cause: w.cause, way: w.way }] });
    return;
  }
  // An existing goal need not be relaunched to receive this dispatch's contract.
  const refreshContract = () => {
    if (prior && (prior.kind !== 'main-red' || ['done', 'failed'].includes(prior.status)) && w.row.contract) {
      prior.contract = w.row.contract;
      if (prior.goal) prior.goal = prior.goal.replace(/^## CONTRACT\s*\n\s*```ya?ml[^\n]*\n[\s\S]*?^```[ \t]*\r?$/mu, () => contractDocumentBlock(w.row.contract!));
    }
  };
  if (w.pr) {
    if (prior && w.head && prior.repairHead === w.head && !w.retry) { refreshContract(); return; }
    const live = liveRepairRowFor(goals, w.pr, w.id.slice(0, -String(w.pr).length));
    if (live && !w.head && live.id === w.id) { refreshContract(); return; }
    if (live) throw Error('Active repair ' + live.id);
  } else if (prior && !(w.retry && retryableRepair(prior.status) && !prior.pr)) {
    refreshContract();
    return;
  }
  // Somebody else took the cell while this goal waited in the line: its asker reads who, under the number it was given.
  const terms = (w.row as { terms?: AskTerms }).terms, twice = prior ? null : measuredElsewhere({ goals, chunks }, terms?.measures);
  if (twice) { goals[w.id] = { ...w.row, status: 'failed', why: twice }; return; }
  // A capsule that already failed is placed again once per spent attempt (placement.retry_max).
  const spent = (prior?.attempts ?? 0) + (prior && ['failed', 'carded'].includes(prior.status) ? 1 : 0);
  if (w.retryMax !== undefined && prior && !prior.pr && spent > w.retryMax) throw Error('Repair attempts spent (' + spent + ')');
  const launched = prior && 'mainRedLaunchedAt' in prior ? { mainRedLaunchedAt: prior.mainRedLaunchedAt } : {};
  // FU-RECOVERY pinned preservation: a re-placed goal keeps its pinned target files — the DSP supply-refill
  // writes `files` on the first placement and a retry rewrite must not drop them.
  const pinned = !('files' in w.row && w.row.files) && prior && 'files' in prior && prior.files ? { files: prior.files } : {};
  // Only an open repair of main keeps its first contract; an ended repair can start with a new one.
  const holder = prior?.kind === 'main-red' && !['done', 'failed'].includes(prior.status) ? prior : undefined;
  const embedded = holder?.goal ? contractFromDocument(holder.goal) : null;
  const kept = holder?.contract ?? (embedded && 'value' in embedded ? embedded.value : undefined);
  const oldBlock = holder?.goal?.match(/^## CONTRACT\s*\n\s*```ya?ml[^\n]*\n[\s\S]*?^```[ \t]*\r?$/mu)?.[0];
  const goal = kept && w.row.goal ? w.row.goal.replace(/^## CONTRACT\s*\n\s*```ya?ml[^\n]*\n[\s\S]*?^```[ \t]*\r?$/mu, () => oldBlock ?? contractDocumentBlock(kept)) : w.row.goal;
  goals[w.id] = { ...launched, ...pinned, ...w.row, ...(kept ? { contract: kept, goal } : {}), attempts: spent, triedHosts: w.keepHosts ? [...new Set([...(prior?.triedHosts ?? []), ...(prior?.host ? [prior.host] : [])])] : [],
    previousRepairs: prior ? [...(prior.previousRepairs ?? []),
      { at: prior.at, status: prior.status, why: prior.why, pr: prior.pr, summary: prior.summary, cls: prior.cls, host: prior.host }] : [] };
}

const queueDir = (dir: string): string => join(dir, 'goal-queue');
/** One file per write, under a name nobody writes twice (goal~time-counter-process): a write is never replaced, so removing the ones that
 *  were read can never remove a newer one. Names sort by the time of the write. */
let written = 0;
const nameOf = (id: string): string => {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(id)) throw Error('Invalid goal id');
  return `${id}~${String(Date.now()).padStart(15, '0')}-${String(++written).padStart(9, '0')}-${process.pid}.json`;
};
const stampOf = (file: string): string => file.slice(file.lastIndexOf('~'));
const read = (file: string): GoalWrite => {
  const w = JSON.parse(readFileSync(file, 'utf8')) as GoalWrite;
  if (!w || typeof w.id !== 'string' || !Number.isFinite(Date.parse(w.at)) || !(w.op === 'launch' || w.op === 'repair' ? w.row?.id === w.id : w.op === 'retire' || w.op === 'triage' || w.op === 'first' || (w.op === 'stop' && !!w.stop?.by && !!w.run))) throw Error('not a goal write');
  return w;
};
const files = (dir: string): string[] => existsSync(queueDir(dir)) ? readdirSync(queueDir(dir)).filter(f => f.endsWith('.json')).map(f => join(queueDir(dir), f)) : [];
/** Anything to do, an unreadable file included. */
export const goalQueueFiles = (dir: string): number => files(dir).length;

/** Read-only peek of valid queued goal writes, for pre-turn fact gathering. */
export function queuedGoalWrites(dir: string): GoalWrite[] {
  return files(dir).flatMap(f => { try { return [read(f)]; } catch { return []; } });
}

/** Leave a write for the conductor. The newest write of a goal counts; the goal keeps the place of its first one. */
export function queueGoalWrite(dir: string, w: GoalWrite): void {
  const file = join(queueDir(dir), nameOf(w.id));
  mkdirSync(queueDir(dir), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(w));
  renameSync(tmp, file);
}
/** The goals that still wait. */
export const waitingGoals = (dir: string): Set<string> =>
  new Set(files(dir).map(f => { const name = f.slice(f.lastIndexOf('/') + 1); return name.slice(0, name.lastIndexOf('~')); }));

/** Remove any queued writes for `id` (used when a queued goal is stopped before the conductor harvests it). */
export function dropGoalQueue(dir: string, id: string): number {
  let removed = 0;
  for (const file of files(dir)) {
    const name = file.slice(file.lastIndexOf('/') + 1);
    if (name.slice(0, name.lastIndexOf('~')) !== id) continue;
    try { rmSync(file, { force: true }); removed += 1; } catch { /* another process took it */ }
  }
  return removed;
}

/** How many goals wait, and for how many minutes the oldest has. */
export function goalQueueState(dir: string, now: number): { waiting: number; oldestMin: number } {
  const ats = files(dir).flatMap(f => { try { const w = read(f); return [[w.id, Date.parse(w.at)] as const]; } catch { return []; } });
  return { waiting: new Set(ats.map(([id]) => id)).size, oldestMin: ats.length ? Math.max(0, Math.round((now - Math.min(...ats.map(([, at]) => at))) / 60_000)) : 0 };   // 출처: ms → minutes
}

/** Under the conductor's lock: the oldest `max` goals go into `goals`, each with its newest write. The caller saves the ledger, then calls
 *  `settle`, which removes the files that were read; a run that dies in between applies the same writes again. */
export function takeGoalQueue(dir: string, goals: Record<string, Row>, max: number, chunks?: Parameters<typeof applyGoalWrite>[2]):
  { taken: string[]; refused: { id: string; why: string }[]; bad: string[]; /** goals whose body started while their stop waited: their servers have not been told */ tell: { host: string; w: QueuedStop }[]; settle(): void } {
  const bad: string[] = [], due = new Map<string, { at: string; w: GoalWrite; files: string[] }>();
  for (const file of files(dir).sort((a, b) => stampOf(a).localeCompare(stampOf(b)))) {
    try {
      const w = read(file), had = due.get(w.id);
      // An old batch's late answer must not replace the current batch's answer in the same drain.
      const current = goals[w.id]?.batch ?? '';
      // A stop is not lost to a later note on the same goal; only a new launch replaces it.
      const chosen = had?.w.op === 'stop' && w.op !== 'launch' ? had.w : had && w.op === 'triage' && had.w.op === 'triage' && w.batch !== current && had.w.batch === current ? had.w : w;
      due.set(w.id, { at: had && had.at < w.at ? had.at : w.at, w: chosen, files: [...had?.files ?? [], file] });
    } catch { try { renameSync(file, file + '.bad'); bad.push(file); } catch { /* another process took it */ } }
  }
  const batch = [...due.values()].sort((a, b) => a.at.localeCompare(b.at) || a.w.id.localeCompare(b.w.id)).slice(0, max);
  const taken: string[] = [], refused: { id: string; why: string }[] = [];
  const tell: { host: string; w: QueuedStop }[] = [];
  for (const { w } of batch) {
    if (w.op === 'stop') { const body = applyQueuedStop(goals as unknown as Parameters<typeof applyQueuedStop>[0], w); if (body) tell.push({ host: body.host, w }); taken.push(w.id); continue; }
    try { applyGoalWrite(goals, w, chunks); taken.push(w.id); } catch (error) { refused.push({ id: w.id, why: String(error).slice(0, 160) }); }
  }
  const settle = (): void => { for (const file of batch.flatMap(b => b.files)) rmSync(file, { force: true }); };
  return { taken, refused, bad, tell, settle };
}
