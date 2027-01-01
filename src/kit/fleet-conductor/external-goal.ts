// ELAN-CODE-BODY-PLACEMENT (P0 · 대표 12-06 20:3x «권하는 대로» — Booth Studio M2 12-07 발사 전) — a code Elan whose world host has no
// slot (the HQ: load ≫ cores · refuse_local_on_hq) hands its organ to the fleet conductor instead of being refused.
//
// S: an Elan's code organ spawns a child harness on its own host (src/loop-agent/v5/elan-life.ts · batchSlots). On the HQ that is
//    «no organ capacity on world host (cpu: 0 slots)» — the 12-06 dev-mission rehearsal never started. The fleet conductor already
//    places goals on minim5 · spot capsules (host-claim door #43002 · placement purpose ta-launch · the HQ ACP relay brain #42983
//    on preemptible hosts · harvest → PR → pregate queue · #43110 requeue of lost/unclassified batches).
// C: two placement doors would split the fleet; the Elan must reuse the conductor's, not grow its own ssh.
// Q: the smallest seam that lets an Elan organ ride the conductor?
// A: the conductor's own ledger row. `conductorOverflowFleet` is a WorkerFleet whose spawn writes one `verified` goal row (P0 ·
//    route goal · the Elan's goal text · its done-when) under the conductor's lock, and whose collect reads that row back:
//    done → ok with the PR · failed / card / carded → not ok with the conductor's own why. The conductor's next tick places it.
//
// 세 얼굴: 관측 = the goal row in <state>/loop-agents/fleet-conductor/ledger.json (id `elan-<elan>-<unit>`) ⊕ the conductor's events /
//          판단 근거 = the conductor's placement (host-claim · load · preemptible relay brain) — never decided here / 수복과 인계 = a
//          conductor lock held by a live run = the spawn answers busy (the Elan retries at its next tick) · stop marks the row failed.
import type { AskCommit, AskStop, AskTerms } from './ask-terms.js';
import { measuredElsewhere } from './measures.js';
import type { Park } from '../pr-aging/lead-verdict.js';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { contractDocumentBlock, contractFromDocument, parseGoalContract, type GoalContract } from '../goal-contract/index.js';
import { debug } from '../../debug/log.js';
import { dropConductorLock, takeConductorLock } from './conductor-lock.js';
import { dropGoalQueue, queuedGoalWrites, queueGoalWrite, waitingGoals } from './goal-queue.js';
import { endTurn, tryTurn, turnHolder } from './turn.js';
import { landRepairUnitOf } from '../elan-organ/form-source.js';
import type { WaysGiven } from './tries.js';
import type { LaunchWait } from './launch-wait.js';
import type { FleetCollect, FleetOpResult, FleetSpawnRequest, FleetSpawnResult, WorkerFleet, WorkerFleetPolicy } from '../../worker/fleet.js';
import { readLargeJson } from '../large-json.js';
import { openGoals, packGoals } from './goal-text-store.js';
import { mergeAcceptedGoalRows, readConductorLedger, writeConductorLedger } from './ledger-file.js';
import type { GoalRow } from './graph-nodes.js';

export interface ExternalGoal {
  readonly id: string;
  readonly title: string;
  readonly goal: string;
  readonly done: string;
  readonly priority: string;
  /** which world the capsule works in (the conductor's `world` column · ops = the main repo) */
  readonly world: string;
  readonly version: string;
}

export interface Row {
  missionAgent?: string;
  /** why nobody has launched it yet (launch-wait.ts) */
  wait?: LaunchWait;
  triage?: Park[]; batch?: string; progressAt?: string;
  unnamedRetry?: { batch: string; host: string }; triageAnsweredBatch?: string;
  /** RUN-DOCTOR's ways on for this goal, oldest first (doctor-triage.ts) */
  doctored?: { readonly at: string; readonly cause: string; readonly way: string }[];
  external?: true;
  id: string; version: string; kind: string; world: string; priority: string; title: string; done: string; route: 'goal'; why: string;
  status: string; attempts: number; at: string; goal?: string; brain?: 'llm'; repairHead?: string; ownPrRefused?: string; triedHosts: string[]; triedBrains?: string[]; repairBrain?: string; pr?: number | null; cls?: string;
  summary?: string; host?: string; base?: string; seat?: string; correlation?: string; askRunId?: string; askHost?: string; requestId?: string;
  repairCheck?: { pr: number; head: string };
  /** ASKED-GOAL-TERMS */ terms?: AskTerms; stopAsked?: AskStop; commit?: AskCommit;
  contract?: GoalContract;
  /** ELAN-REPAIR-GOAL-CONTRACT-MISSING: the Elans that joined this goal (another consumer's stop must not cancel it under them) */
  joiners?: string[];
  /** The other ways bodies were given for a cause that stays red: a new attempt goes on from them. */ sameCause?: WaysGiven;
  /** Terminal snapshots indexed by the repair attempt in its worker handle. */
  previousRepairs?: Pick<Row, 'at' | 'status' | 'why' | 'pr' | 'summary' | 'cls' | 'host' | 'wait'>[];
  /** the owner stopped while joiners still waited — the last joiner to leave cancels the goal (when it is not placed yet) */
  ownerLeft?: boolean;
}

/** Ledger statuses after which a goal id may be written again (a new attempt). */
const SETTLED = ['failed', 'card', 'carded', 'done'];

/** ELAN-REPAIR-GOAL-CONTRACT-MISSING: how an Elan's land repair unit becomes the PR's ONE repair goal (the conductor's repair kind) —
 *  the id prefix ⊕ kind (fleet-conductor.yaml board.kinds repairs_pr) · the contract ⊕ done-when of the repair cell
 *  (land-graph repair-cell.ts ⊕ repair-cell.yaml contract_claims). Absent = the unit is an implement goal as before. */
export interface OverflowRepair {
  readonly prefix: string;
  readonly kind: string;
  readonly progressMin?: number;
  contract(id: string, pr: number, cls: string): GoalContract;
  done(pr: number, cls: string): string;
}

type RepairRowLike = { id: string; status: string; goal?: string; contract?: unknown; why?: string; title?: string; repairHead?: string; at?: string; progressAt?: string };
const legacyRepairRows = (goals: Readonly<Record<string, RepairRowLike>>, pr: number): RepairRowLike[] =>
  Object.values(goals).filter(g => g.id.startsWith('ELAN-') && g.id.includes(`-PR-${pr}-`) && !SETTLED.includes(g.status));
/** The row carries a complete goal-contract@1 (keyed or in its text) — it can pass the verify node and the launch lint. */
const contracted = (g: RepairRowLike): boolean => {
  const r = g.contract !== undefined ? parseGoalContract(g.contract) : contractFromDocument(g.goal ?? '');
  return 'value' in r && !r.legacy && !r.incomplete?.length;
};

interface RepairProgressWindow { readonly now: Date; readonly windowMin?: number }

function stalledRepair(goal: RepairRowLike, progress?: RepairProgressWindow): boolean {
  if (!progress || progress.windowMin === undefined || !['routed', 'written', 'verified'].includes(goal.status)) return false;
  const at = Date.parse(goal.progressAt ?? goal.at ?? '');
  return progress.now.getTime() - at >= progress.windowMin * 60_000; // not-policy: unit conversion (min → ms)
}

/** The canonical repair or a contracted legacy Elan goal that can still run. */
export function liveRepairRowFor(
  goals: Readonly<Record<string, RepairRowLike>>, pr: number, prefix: string, progress?: RepairProgressWindow,
): RepairRowLike | undefined {
  const own = goals[`${prefix}${pr}`];
  if (own && !SETTLED.includes(own.status) && !stalledRepair(own, progress)) return own;
  return legacyRepairRows(goals, pr).find(g => !stalledRepair(g, progress) && contracted(g));
}

/** A live repair owns the PR while it is placed or has recent conductor progress. */
export function repairGoalForHead(
  goals: Readonly<Record<string, RepairRowLike>>, pr: number, head: string, prefix: string, progress?: RepairProgressWindow,
): RepairRowLike | undefined {
  const live = liveRepairRowFor(goals, pr, prefix, progress);
  const matches = (g: RepairRowLike) => {
    const unit = landRepairUnitOf(g.title ?? '') ?? landRepairUnitOf(g.goal ?? '');
    const legacyHead = g.id.match(/-PR-\d+-([0-9A-F]{7,40})-/u)?.[1]?.toLowerCase();
    const recordedHead = g.repairHead ?? (unit?.pr === pr ? unit.head : legacyHead);
    return !!recordedHead && (head.startsWith(recordedHead) || recordedHead.startsWith(head));
  };
  if (live) return matches(live) ? live : undefined;
  return legacyRepairRows(goals, pr).find(g => g.status === 'placed' && matches(g));
}

/** A repair goal as its asker wrote it: into the ledger at once, or into the conductor's line while a round holds the ledger (goal-queue.ts). */
export interface RepairWrite {
  readonly op: 'repair'; readonly at: string; readonly id: string; /** who asks */ readonly by: string; readonly pr: number; readonly head: string;
  readonly prefix: string; readonly progressMin?: number; readonly row: Row;
}
/** What the asker said was refused, whole. Of a very long text (a log) the start and the end stay: the finding stands at one of them. */
export function askedFor(text: string): string | undefined {
  const at = text.indexOf('refused '), said = at < 0 ? '' : text.slice(at).trim();
  return !said ? undefined : said.length <= 8000 ? said : `${said.slice(0, 4000)}\n…\n${said.slice(-4000)}`;   // not-policy: the size of one text
}
/** One repair per pull request and head: join the one that runs · wait for another live owner · else write it. The same rule on both ways. */
export function takeRepair(goals: Record<string, Row>, w: RepairWrite): { at: 'joined' | 'written'; id: string; attempt?: number } | { at: 'busy'; why: string } {
  const progress = { now: new Date(w.at), windowMin: w.progressMin };
  // An unplaced goal has no body to fence. Retarget it, even when its old head has stalled;
  // a written/verified goal must go through writing again rather than place stale text.
  const waiting = liveRepairRowFor(goals, w.pr, w.prefix);
  if (waiting && ['routed', 'written', 'verified'].includes(waiting.status)
      && !repairGoalForHead(goals, w.pr, w.head, w.prefix)) {
    const row = goals[waiting.id]!;
    Object.assign(row, { title: w.row.title, done: w.row.done, why: w.row.why, contract: w.row.contract,
      repairHead: w.head, ownPrRefused: w.row.ownPrRefused, at: w.at, status: 'routed', goal: undefined, progressAt: undefined });
    row.joiners = [...new Set([...(row.joiners ?? []), w.by])];
    return { at: 'joined', id: row.id, attempt: row.previousRepairs?.length };
  }
  const twin = repairGoalForHead(goals, w.pr, w.head, w.prefix, progress);
  if (twin) {
    const row = goals[twin.id]!;
    row.joiners = [...new Set([...(row.joiners ?? []), w.by])];
    return { at: 'joined', id: twin.id, attempt: row.previousRepairs?.length };
  }
  // Keep the current owner intact. The desk retries after it settles or stalls.
  const owner = liveRepairRowFor(goals, w.pr, w.prefix, progress);
  if (owner) return { at: 'busy', why: `busy: ${owner.id} does not cover head ${w.head}` };
  const superseded = `superseded by a new attempt for ${w.id} — no conductor progress within the repair window`;
  for (const row of legacyRepairRows(goals, w.pr)) {
    if (stalledRepair(row, progress)) { row.status = 'failed'; row.why = superseded; }
  }
  retireContractlessRepairRows(goals, w.pr, w.id);
  const prior = goals[w.id], wasStalled = prior && stalledRepair(prior, progress);
  const previousRepairs = prior ? [...(prior.previousRepairs ?? []), {
    at: prior.at, status: wasStalled ? 'failed' : prior.status, why: wasStalled ? superseded : prior.why,
    pr: prior.pr, summary: prior.summary, cls: prior.cls, host: prior.host,
  }] : [];
  // Only the same named refusal is evidence that the last repair did not fix it. A new
  // finding, missing evidence, or an unfinished/stalled body must not blame a brain.
  const sameRefusal = prior?.status === 'done' && !!prior.ownPrRefused?.trim()
    && prior.ownPrRefused.trim() === w.row.ownPrRefused?.trim();
  const triedBrains = sameRefusal && prior.repairBrain
    ? [...new Set([...(prior.triedBrains ?? []), prior.repairBrain])]
    : undefined;
  goals[w.id] = { ...w.row, attempts: prior?.attempts ?? 0, previousRepairs, ...(triedBrains?.length ? { triedBrains } : {}), ...(prior?.sameCause ? { sameCause: prior.sameCause } : {}) };
  return { at: 'written', id: w.id, attempt: previousRepairs.length };
}

/** Board claim and progress facts from the current checklist snapshot. */
export interface RepairCellActivity {
  readonly claimedAt?: string;
  readonly evidenceAt?: string;
}

/** A board cell owns a repair while its current claim has recent evidence or a recent commit on the refused head. */
export function existingLandRepair(
  cells: ReadonlyMap<string, RepairCellActivity>, goals: Readonly<Record<string, RepairRowLike>>,
  prefix: string, pr: number, head: string, progress: { readonly now: Date; readonly windowMin?: number; readonly headCommittedAt?: string },
): string | undefined {
  const id = `${prefix}${pr}`;
  const cell = cells.get(id);
  if (cell?.claimedAt && progress.windowMin !== undefined) {
    const claimed = Date.parse(cell.claimedAt);
    const now = progress.now.getTime();
    const since = now - progress.windowMin * 60_000; // not-policy: unit conversion (min → ms)
    if ([cell.evidenceAt, progress.headCommittedAt].some(at => {
      const time = Date.parse(at ?? '');
      return time >= claimed && time >= since && time <= now;
    })) return id;
  }
  // Formation respects PR ownership even for older rows without a recorded head.
  return (liveRepairRowFor(goals, pr, prefix, progress) ?? repairGoalForHead(goals, pr, head, prefix, progress))?.id;
}

/** ELAN-REPAIR-GOAL-CONTRACT-MISSING (terra r1): a live legacy Elan row for `pr` WITHOUT a contract would be rewritten and refused
 *  again — it is ended `failed` naming the goal that replaces it (never joined). Returns the ids it ended. */
export function retireContractlessRepairRows(goals: Readonly<Record<string, RepairRowLike>>, pr: number, by: string): string[] {
  const out: string[] = [];
  for (const g of legacyRepairRows(goals, pr)) {
    // only rows not placed yet (a placed capsule is harvested by the conductor as it is)
    if (contracted(g) || !['routed', 'written', 'verified', 'card'].includes(g.status)) continue;
    g.status = 'failed'; g.why = `superseded by ${by} — written without a goal contract (ELAN-REPAIR-GOAL-CONTRACT-MISSING)`;
    out.push(g.id);
  }
  return out;
}

/** What only this cell can answer: the case at its edge, and the event that shows it on the shipped path. Its caller knows both. */
/** A goal that ends no recorded red owes no «red without the change»; its writer names a real boundary, or none. */
export const NO_RED_NAMED = 'The request names no boundary and no recorded red that this change ends';
export interface OwnRows { readonly edge?: string; readonly event: string; /** why there is no edge */ readonly noEdge?: string; /** the recorded red this goal ends */ readonly red?: string }
const oneLine = (s: string): string => s.replace(/\s+/gu, ' ').trim().slice(0, 400); // not-policy: length of one contract row

/** What a goal is about, from its own words: the PRs of a triage batch, the evidence after «(data only)», or the lines that are more
 *  than a name (`clear-51234-0a1b2c3d4e5f` says nothing). Empty = the goal does not say. */
export function goalSubject(text: string, triage?: readonly Pick<Park, 'pr' | 'head'>[]): string {
  if (triage?.length) return oneLine(triage.map(p => `PR #${p.pr} at ${p.head.slice(0, 12)}`).join(', '));
  const evidence = /\(data only\):?\s*([\s\S]+)/u.exec(text)?.[1];
  const said = evidence ?? text.split('\n').filter(line => /\S\s+\S/u.test(line)).join(' ');
  return /[\p{L}\p{N}]/u.test(said) ? oneLine(said) : '';
}

/** ELAN-REPAIR-GOAL-CONTRACT-MISSING: the goal-contract@1 an Elan goal rides with when its text has none (the conductor's verify node
 *  and the host's launch lint refuse a contractless goal — 12-11 16:38Z → 12-12 04:34Z every Elan goal was `goal-rejected`). Same
 *  shape as a repair cell's: core ⊕ edge ⊕ synthetic event all name the goal's planned proof scene (status new — the capsule writes it). */
export function elanGoalContract(id: string, done: string, own: OwnRows): GoalContract {
  // CONTRACT-ROWS-OF-ITS-OWN: until 12-23 every cell got the same two sentences about the conductor, so no scene of its change could prove them.
  if (!own.edge?.trim() && !own.noEdge?.trim() || !own.event.trim()) throw new Error(`${id} has no edge and event of its own; the writer of this cell adds them, then it is asked again`);
  // Scene ids are upper case. A union names its units `make-1`, and the launch lint refused every one of them.
  const name = id.toUpperCase().replace(/[^A-Z0-9]+/gu, '-').replace(/^-+|-+$/gu, '') || 'UNIT';
  const scene = { kind: 'sim' as const, ref: `supervisors/GOAL-${name}-PROOF`, status: 'new' as const };
  return {
    contract: 'goal-contract@1',
    core: [{ id: 'C1', claim: done, security4: 'none', proof: scene }],
    sim: { device: 'supervisors', status: 'exists' },
    ...(own.red?.trim() ? { repairs_red: oneLine(own.red) } : {}),
    ...(own.edge?.trim() ? { edges: [{ id: 'E1', case: oneLine(own.edge), expect: 'pinned' as const, proof: scene }] } : { edges: [], fault_without_edge: oneLine(own.noEdge!) }),
    universe: [{ id: 'U1', universe: 'test', event: oneLine(own.event), proof: scene }],
  };
}

/** The failing case is measured by the same check on main and on the repair head. */
export function mainRedGoalContract(id: string, done: string, own: OwnRows, test: string, file: string): GoalContract {
  const contract = elanGoalContract(id, done, own);
  const proof = { kind: 'synthetic' as const, ref: `bun test ${file}`, status: 'exists' as const };
  // A failing test names no boundary, and its edge said the same as its event: the reason stands in place of a second copy.
  return { ...contract, red_test: test, core: contract.core.map(row => ({ ...row, proof })),
    edges: [], fault_without_edge: 'The record is one failing test and names no boundary', universe: contract.universe?.map(row => ({ ...row, proof })) };
}

const readJson = <T>(p: string, fb: T): T => { if (!existsSync(p)) return fb; try { return readLargeJson<T>(p); } catch { return fb; } };
const writeJson = (p: string, v: unknown): void => { mkdirSync(dirname(p), { recursive: true }); const t = `${p}.${process.pid}.tmp`; writeFileSync(t, `${JSON.stringify(v, null, 1)}\n`); renameSync(t, p); };

/** One write under the conductor's lock (graph-nodes.ts takeLock semantics: another run's lock younger than staleMin = busy). */
export function withConductorLock<T>(dir: string, runId: string, now: Date, staleMin: number, fn: (ledger: { goals: Record<string, Row> } & Record<string, unknown>) => T):
  { ok: true; value: T } | { ok: false; busy: string } {
  const lock = takeConductorLock({ dir, runId, now, staleMin, pid: process.pid,
    onTakeover: (from, ageMin, ended) => debug.log('fleet-conductor', 'lock-takeover', { from, by: runId, ageMin, ended }, { level: 'warn' }) });
  if (!lock.ok) return { ok: false, busy: `conductor run ${lock.holder} holds the ledger` };
  try {
    const turn = { dir, runId };
    if (!tryTurn(turn)) return { ok: false, busy: `fleet turn ${turnHolder(turn)?.run ?? 'unknown'} holds the ledger` };
    try {
      const path = join(dir, 'ledger.json');
      const l = readConductorLedger(path);
      const ledger = { ...l, goals: (l.goals ?? {}) as unknown as Record<string, Row> };
      openGoals(dir, ledger.goals as unknown as Record<string, GoalRow>);
      const value = fn(ledger);
      const goals = mergeAcceptedGoalRows(path, ledger.goals as unknown as Record<string, GoalRow>);
      writeConductorLedger(path, { ...ledger, goals: packGoals(dir, goals) });
      return { ok: true, value };
    } finally { endTurn(turn); }
  } finally { dropConductorLock(dir, runId); }
}

/** Pure: the conductor goal id of one Elan unit (ids are the ledger's keys and its batch goal ids). */
export const elanGoalId = (elan: string, unit: string): string =>
  `ELAN-${elan}-${unit}`.toUpperCase().replace(/[^A-Z0-9-]+/gu, '-').replace(/-+/gu, '-').slice(0, 80);

/** The row's outcome for an Elan collect: running (null) · done with its PR · failed with the conductor's why. */
export function goalOutcome(row: { status: string; pr?: number | null; why?: string; summary?: string; cls?: string; host?: string } | undefined):
  { final: false } | { final: true; ok: boolean; summary: string; outputPr?: string } {
  if (!row) return { final: true, ok: false, summary: 'conductor goal row is gone' };
  if (row.status === 'done') return { final: true, ok: true, summary: `conductor done on ${row.host ?? '?'} · PR #${row.pr ?? '?'} · elan-artifact@1 n/a (code)`, ...(row.pr ? { outputPr: String(row.pr) } : {}) };
  if (row.status === 'failed' || row.status === 'card' || row.status === 'carded')
    return { final: true, ok: false, summary: `conductor ${row.status}${row.cls ? ` (${row.cls})` : ''}: ${(row.why ?? row.summary ?? '').slice(0, 300)}` };
  return { final: false };
}

/** A WorkerFleet over the conductor ledger — only spawn · collect · stop · steer are meaningful (the capsule lives on another host). */
export function conductorOverflowFleet(o: { dir: string; staleMin: number; policy: WorkerFleetPolicy; world: string; version: string; now?: () => Date; runId?: string; repair?: OverflowRepair }): WorkerFleet & { goalIdFor(req: FleetSpawnRequest): string; enqueue(req: FleetSpawnRequest, triage?: Park[]): FleetSpawnResult } {
  const now = o.now ?? (() => new Date());
  const runId = o.runId ?? `elan-overflow-${process.pid}`;
  const mine = new Set<string>();
  const workerRef = (workerId: string) => {
    const [, handle, joiner] = /^([^#]+)(?:#(.*))?$/u.exec(workerId.replace(/^conductor:/u, '')) ?? [];
    const [id, attempt] = (handle ?? '').split('@', 2);
    return { id: id!, attempt: Number(attempt ?? 0), joiner };
  };
  const unsupported = (what: string): FleetOpResult => ({ ok: false, refused: `${what}: the capsule runs on a conductor host` });
  return {
    policy: o.policy,
    goalIdFor(req) {
      const params = req.params as Record<string, unknown> | undefined;
      const askRunId = typeof params?.askRunId === 'string' && params.askRunId ? params.askRunId : undefined;
      const unit = o.repair && !askRunId ? landRepairUnitOf(req.goal ?? '') : null;
      return askRunId ? elanGoalId('ask', askRunId) : unit ? `${o.repair!.prefix}${unit.pr}` : elanGoalId(String(params?.elan ?? req.owner ?? 'elan'), (req.goal ?? '').split('\n')[0]!.slice(0, 40));
    },
    async spawn(req) { return this.enqueue(req); },
    enqueue(req: FleetSpawnRequest, triage?: Park[]): FleetSpawnResult {
      const elan = String((req.params as Record<string, unknown> | undefined)?.elan ?? req.owner ?? 'elan');
      const text = req.goal ?? '';
      const unit = text.split('\n')[0]!.slice(0, 40);
      const params = req.params as Record<string, unknown> | undefined;
      const askRunId = typeof params?.askRunId === 'string' && params.askRunId ? params.askRunId : undefined;
      if (askRunId) {
        const parsed = contractFromDocument(text);
        if ('error' in parsed && !parsed.missing) return { ok: false, refused: `Invalid goal contract: ${parsed.error}`, selection: null };
      }
      // ELAN-REPAIR-GOAL-CONTRACT-MISSING: a land repair unit is the PR's one repair goal (the repair kind · its id · its contract) —
      // written `routed`, so the conductor's write node gives it the repair template (the capsule starts on the PR head)
      const repairUnit = o.repair && !askRunId ? landRepairUnitOf(text) : null;
      const id = this.goalIdFor(req);
      const done = triage ? 'Classify every assigned PR at its exact head and return evidence to PR-LEAD' : repairUnit ? o.repair!.done(repairUnit.pr, repairUnit.cls) : typeof params?.done === 'string' && params.done.trim() ? params.done : 'the PR is open, its pregate is green and the train can take it';
      const goal: ExternalGoal = { id, title: text.split('\n')[0]!.slice(0, 160), goal: text, done, priority: 'P0', world: o.world, version: o.version };
      const delegated = typeof params?.delegatedByRecipe === 'string' ? params.delegatedByRecipe : null;
      const why = delegated ? `elan ${elan} delegated by recipe ${delegated}` : `elan overflow — ${elan}: the world host has no organ slot (ELAN-CODE-BODY-PLACEMENT)`;
      const current = now();
      const buildPlainRow = (priorAttempts: number): { row?: Row; refused?: string } => {
        // a conductor goal without its ## CONTRACT is refused at verify — an Elan goal brings the planned-scene contract (an ask
        // brings its own goal text and contract: refused by the conductor when it has none, as before)
        const needs = !askRunId && 'error' in contractFromDocument(text), subject = needs ? goalSubject(text, triage) : '';
        if (needs && !subject) return { refused: `«${unit}» is only a name; ${elan} sends it again with the finding or the target in the goal text` };
        const contract = needs ? elanGoalContract(id, done, {
          noEdge: NO_RED_NAMED, event: `The shipped path is used after the change: ${subject}` }) : undefined;
        return {
          row: { id, version: goal.version, kind: triage ? 'pr-triage' : 'implement', external: true, world: goal.world, priority: goal.priority, title: goal.title, done: goal.done, route: 'goal',
            why, status: 'verified', attempts: priorAttempts, at: current.toISOString(),
            goal: contract ? `${goal.goal.trimEnd()}\n\n${contractDocumentBlock(contract)}\n` : goal.goal, brain: 'llm', triedHosts: [],
            ...(contract ? { contract } : {}), ...(triage ? { triage } : {}),
            ...(askRunId ? { askRunId } : {}),
            ...(askRunId && typeof params?.requestId === 'string' ? { requestId: params.requestId } : {}),
            ...(askRunId && typeof params?.askHost === 'string' ? { askHost: params.askHost } : {}),
            ...(askRunId && params?.terms ? { terms: params.terms as AskTerms } : {}),
            ...(typeof params?.base === 'string' ? { base: params.base } : {}),
            ...(typeof params?.seat === 'string' ? { seat: params.seat } : {}),
            ...(typeof params?.correlation === 'string' ? { correlation: params.correlation } : {}) },
        };
      };
      const repairWrite = (unit: NonNullable<typeof repairUnit>): RepairWrite => ({ op: 'repair', at: current.toISOString(), id, by: elan, pr: unit.pr, head: unit.head, prefix: o.repair!.prefix,
        ...(o.repair!.progressMin === undefined ? {} : { progressMin: o.repair!.progressMin }),
        row: { id, version: goal.version, kind: o.repair!.kind, external: true, world: goal.world, priority: goal.priority, title: goal.title, done, route: 'goal',
          why: `${why} · repair of #${unit.pr} (${unit.cls})`, status: 'routed', attempts: 0, at: current.toISOString(), triedHosts: [],
          ...(typeof params?.deskHost === 'string' ? { deskHost: params.deskHost } : {}),
          ...(typeof params?.missionAgent === 'string' && /^[a-z][a-z0-9-]*$/u.test(params.missionAgent) ? { missionAgent: params.missionAgent } : {}),
          // WALK-REPAIR-STARTS-LIGHT: no board says why; the asker does, whole, and somebody waits for this repair.
          ownPrRefused: askedFor(text), repairHead: unit.head, contract: o.repair!.contract(id, unit.pr, unit.cls) } });
      const w = withConductorLock(o.dir, runId, current, o.staleMin, (l): { state: string; id: string; joined: boolean; attempt?: number; refused?: string } => {
        const prior = l.goals[id];
        const join = (g: Row): void => { g.joiners = [...new Set([...(g.joiners ?? []), elan])]; };
        if (!repairUnit && prior && !SETTLED.includes(prior.status)) { join(prior); return { state: 'kept', id, joined: true }; }
        // A failed capsule that already opened a PR is settled as a worker, but its PR is still live work.
        // Keep the failure row pinned so a retry cannot erase the PR reference or launch a duplicate capsule.
        if (!repairUnit && prior?.status === 'failed' && typeof prior.pr === 'number') return { state: 'kept-failed-pr', id, joined: false };
        if (repairUnit) {
          const took = takeRepair(l.goals, repairWrite(repairUnit));
          return took.at === 'busy' ? { state: 'busy', id, joined: false, refused: took.why }
            : took.at === 'joined' ? { state: `kept (${took.id} repairs #${repairUnit.pr})`, id: took.id, joined: true, attempt: took.attempt }
              : { state: 'queued', id, joined: false, attempt: took.attempt };
        }
        const twice = measuredElsewhere(l, (params?.terms as AskTerms | undefined)?.measures);
        if (twice) return { state: 'measured', id, joined: false, refused: twice };
        const built = buildPlainRow(prior?.attempts ?? 0);
        if (built.refused) return { state: 'needs-subject', id, joined: false, refused: built.refused };
        l.goals[id] = built.row!;
        return { state: 'queued', id, joined: false };
      });
      if (!w.ok) {
        if (!repairUnit && !triage?.length) {
          const l = readJson<{ goals?: Record<string, Row> } & Record<string, unknown>>(join(o.dir, 'ledger.json'), {}), prior = l.goals?.[id];
          // Who measures a cell: the ledger as it is now and the goals that wait in the line. The conductor asks once more when it takes this one in.
          const waiting = Object.fromEntries(queuedGoalWrites(o.dir).flatMap(x => x.op === 'launch' && x.id !== id ? [[x.id, x.row]] : []));
          const twice = measuredElsewhere({ ...l, goals: { ...l.goals, ...waiting } }, (params?.terms as AskTerms | undefined)?.measures);
          if (twice) return { ok: false, refused: twice, selection: null };
          // an ended row is started again only by the ledger's own rule, so that asker waits for the lock as before
          if (prior && SETTLED.includes(prior.status)) return { ok: false, refused: `busy: ${w.busy}`, selection: null };
          const built = buildPlainRow(0);
          if (built.refused) return { ok: false, refused: built.refused, selection: null };
          if (!prior && !waitingGoals(o.dir).has(id)) {
            queueGoalWrite(o.dir, { at: current.toISOString(), id, op: 'launch', row: built.row!, retry: false, keepHosts: false });
          }
          const workerId = `conductor:${id}`;
          mine.add(workerId);
          return { ok: true, workerId, driver: 'conductor', selection: { target: 'conductor', reason: `${delegated ? `recipe ${delegated}` : 'the world host has no slot'} — the fleet conductor places ${id} (queued)` } };
        }
        if (repairUnit) {
          // A repair waits in the same line (12-24: from 04:10 on, 16 of them came back every two minutes, because a round holds the ledger most of
          // the time). The rules are read again when the conductor takes it. What they say now on a copy is told at once, so nobody waits for a «busy».
          const goals = readJson<{ goals?: Record<string, Row> }>(join(o.dir, 'ledger.json'), {}).goals ?? {}, write = repairWrite(repairUnit), copy = takeRepair(goals, write);
          if (copy.at === 'busy') return { ok: false, refused: copy.why, selection: null };
          const waits = queuedGoalWrites(o.dir).some(x => x.op === 'repair' && x.id === id && x.head === repairUnit.head);   // asked for already: one goal
          if (!waits) queueGoalWrite(o.dir, write);
          const workerId = `conductor:${copy.id}${copy.attempt ? `@${copy.attempt}` : ''}${waits || copy.at === 'joined' ? `#${elan}` : ''}`;
          mine.add(workerId);
          return { ok: true, workerId, driver: 'conductor', selection: { target: 'conductor', reason: `the fleet conductor takes the repair of #${repairUnit.pr} in its next round (queued)` } };
        }
        return { ok: false, refused: `busy: ${w.busy}`, selection: null };
      }
      if (w.value.refused) return { ok: false, refused: w.value.refused, selection: null };
      // a joined goal has another owner: this Elan's worker id is its own (stop must not cancel the owner's goal)
      const handle = `conductor:${w.value.id}${w.value.attempt ? `@${w.value.attempt}` : ''}`;
      const workerId = w.value.joined ? `${handle}#${elan}` : handle;
      mine.add(workerId);
      return { ok: true, workerId, driver: 'conductor', selection: { target: 'conductor', reason: `${delegated ? `recipe ${delegated}` : 'the world host has no slot'} — the fleet conductor places ${w.value.id} (${w.value.state})` } };
    },
    observe(workerId) { return mine.has(workerId) ? { workerId, driver: 'conductor', state: 'working', events: [], lastSeq: 0 } : { refused: 'unknown worker' }; },
    async send() { return unsupported('send'); },
    async steer() { return unsupported('steer'); },
    async collect(workerId): Promise<FleetCollect | { readonly refused: string }> {
      const { id, attempt } = workerRef(workerId);
      const active = readJson<{ goals?: Record<string, Row> }>(join(o.dir, 'ledger.json'), {}).goals?.[id];
      const row = attempt === (active?.previousRepairs?.length ?? 0) ? active : active?.previousRepairs?.[attempt];
      if (!row && waitingGoals(o.dir).has(id)) {
        return { workerId, state: 'working', final: false, result: null, tail: 'conductor queued (waiting for conductor lock)', cleanup: null };
      }
      const out = goalOutcome(row);
      if (!out.final) return { workerId, state: 'working', final: false, result: null, tail: `conductor ${row?.status ?? '?'}${row?.host ? ` on ${row.host}` : ''}${row?.wait ? ` · not launched since ${row.wait.since}: ${row.wait.code} (${row.wait.why})` : ''}`, cleanup: null };
      return { workerId, state: out.ok ? 'done' : 'failed', final: true, result: { ok: out.ok, summary: out.summary, ...(out.outputPr ? { outputPr: out.outputPr } : {}) }, tail: null, cleanup: null };
    },
    async stop(workerId, reason): Promise<FleetOpResult> {
      const { id, attempt, joiner } = workerRef(workerId);
      const known = readJson<{ goals?: Record<string, Row> }>(join(o.dir, 'ledger.json'), {}).goals?.[id];
      const dropped = !joiner && (attempt === 0 || attempt > (known?.previousRepairs?.length ?? 0)) ? dropGoalQueue(o.dir, id) : 0;
      const w = withConductorLock(o.dir, runId, now(), o.staleMin, (l) => {
        const g = l.goals[id];
        if (attempt !== (g?.previousRepairs?.length ?? 0)) return dropped > 0 ? 'stopped (removed from goal queue)' : 'repair attempt already ended';
        // a joiner leaves (its name off the row) · the owner never cancels a goal others still wait on · the LAST one to leave
        // (owner gone, no joiner left) cancels it like the owner would
        if (joiner) {
          if (!g) return 'no row';
          g.joiners = (g.joiners ?? []).filter(x => x !== joiner);
          if (g.joiners.length || !g.ownerLeft) return `left ${id} to its owner (joined)`;
        } else if (g?.joiners?.length) { g.ownerLeft = true; return `left ${id} to its joiners (${g.joiners.join(', ')})`; }
        // not placed yet (routed · written · verified) = cancelled; placed = the conductor harvests it
        if (g && ['routed', 'written', 'verified'].includes(g.status)) { g.status = 'failed'; g.why = `stopped by its Elan: ${reason}`.slice(0, 300); return 'stopped'; }
        return g ? `left ${g.status} (already placed — the conductor harvests it)` : dropped > 0 ? 'stopped (removed from goal queue)' : 'no row';
      });
      if (!w.ok && dropped > 0) return { ok: true, detail: 'stopped (removed from goal queue)' };
      return w.ok ? { ok: true, detail: w.value } : { ok: false, refused: w.busy };
    },
    list() { return [...mine.keys()].map(workerId => ({ workerId, driver: 'conductor', state: 'working' as const })); },
    ledgerErrors: 0,
    kpi() { return { capsulesEnded: 0, worktreesLeft: 0, idleRssBytes: 0, gbHours: 0, gbHoursPerLanding: null, unmeasured: 0 } as ReturnType<WorkerFleet['kpi']>; },
  };
}
