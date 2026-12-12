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
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { contractDocumentBlock, contractFromDocument, parseGoalContract, type GoalContract } from '../goal-contract/index.js';
import { landRepairUnitOf } from '../elan-organ/form-source.js';
import type { FleetCollect, FleetOpResult, FleetSpawnRequest, FleetSpawnResult, WorkerFleet, WorkerFleetPolicy } from '../../worker/fleet.js';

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

interface Row {
  id: string; version: string; kind: string; world: string; priority: string; title: string; done: string; route: 'goal'; why: string;
  status: string; attempts: number; at: string; goal?: string; brain?: 'llm'; repairHead?: string; triedHosts: string[]; pr?: number | null; cls?: string;
  summary?: string; host?: string; base?: string; seat?: string; correlation?: string; askRunId?: string; askHost?: string;
  contract?: GoalContract;
  /** ELAN-REPAIR-GOAL-CONTRACT-MISSING: the Elans that joined this goal (another consumer's stop must not cancel it under them) */
  joiners?: string[];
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
  contract(id: string, pr: number, cls: string): GoalContract;
  done(pr: number, cls: string): string;
}

type RepairRowLike = { id: string; status: string; goal?: string; contract?: unknown; why?: string; title?: string; repairHead?: string };
const legacyRepairRows = (goals: Readonly<Record<string, RepairRowLike>>, pr: number): RepairRowLike[] =>
  Object.values(goals).filter(g => g.id.startsWith('ELAN-') && g.id.includes(`-PR-${pr}-`) && !SETTLED.includes(g.status));
/** The row carries a complete goal-contract@1 (keyed or in its text) — it can pass the verify node and the launch lint. */
const contracted = (g: RepairRowLike): boolean => {
  const r = g.contract !== undefined ? parseGoalContract(g.contract) : contractFromDocument(g.goal ?? '');
  return 'value' in r && !r.legacy && !r.incomplete?.length;
};

/** A live (not settled) goal row that already repairs `pr` and CAN run: the repair kind's own id, or an Elan unit row written for
 *  the PR before ELAN-REPAIR-GOAL-CONTRACT-MISSING (`ELAN-…-PR-<pr>-…`) that carries a complete contract · undefined = none. */
export function liveRepairRowFor(goals: Readonly<Record<string, RepairRowLike>>, pr: number, prefix: string): RepairRowLike | undefined {
  const own = goals[`${prefix}${pr}`];
  if (own && !SETTLED.includes(own.status)) return own;
  return legacyRepairRows(goals, pr).find(contracted);
}

/** A settled repair still owns the head it was formed for. Older rows may carry the head in their goal line. */
export function repairGoalForHead(goals: Readonly<Record<string, RepairRowLike>>, pr: number, head: string, prefix: string): RepairRowLike | undefined {
  const id = `${prefix}${pr}`;
  return liveRepairRowFor(goals, pr, prefix) ?? Object.values(goals).find(g => {
    if (g.id !== id && !(g.id.startsWith('ELAN-') && g.id.includes(`-PR-${pr}-`))) return false;
    if (!SETTLED.includes(g.status) && g.status !== 'placed') return false;
    const unit = landRepairUnitOf(g.title ?? '') ?? landRepairUnitOf(g.goal ?? '');
    const legacyHead = g.id.match(/-PR-\d+-([0-9A-F]{7,40})-/u)?.[1]?.toLowerCase();
    const recordedHead = g.repairHead ?? (unit?.pr === pr ? unit.head : legacyHead);
    return recordedHead !== undefined && (head.startsWith(recordedHead) || recordedHead.startsWith(head));
  });
}

/** The board owns its canonical repair cell even before the conductor routes it. */
export function existingLandRepair(boardIds: ReadonlySet<string>, goals: Readonly<Record<string, RepairRowLike>>, prefix: string, pr: number, head: string): string | undefined {
  const id = `${prefix}${pr}`;
  return boardIds.has(id) ? id : repairGoalForHead(goals, pr, head, prefix)?.id;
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

/** ELAN-REPAIR-GOAL-CONTRACT-MISSING: the goal-contract@1 an Elan goal rides with when its text has none (the conductor's verify node
 *  and the host's launch lint refuse a contractless goal — 12-11 16:38Z → 12-12 04:34Z every Elan goal was `goal-rejected`). Same
 *  shape as a repair cell's: core ⊕ edge ⊕ synthetic event all name the goal's planned proof scene (status new — the capsule writes it). */
export function elanGoalContract(id: string, done: string): GoalContract {
  const scene = { kind: 'sim' as const, ref: `supervisors/GOAL-${id}-PROOF`, status: 'new' as const };
  return {
    contract: 'goal-contract@1',
    core: [{ id: 'C1', claim: done, security4: 'none', proof: scene }],
    sim: { device: 'supervisors', status: 'exists' },
    edges: [{ id: 'E1', case: `${id} is placed again after its first capsule failed`, expect: 'pinned', proof: scene }],
    universe: [{ id: 'U1', universe: 'test', event: `The fleet conductor harvests ${id} with its PR open`, proof: scene }],
  };
}

const readJson = <T>(p: string, fb: T): T => { if (!existsSync(p)) return fb; try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return fb; } };
const writeJson = (p: string, v: unknown): void => { mkdirSync(dirname(p), { recursive: true }); const t = `${p}.${process.pid}.tmp`; writeFileSync(t, `${JSON.stringify(v, null, 1)}\n`); renameSync(t, p); };

/** One write under the conductor's lock (graph-nodes.ts takeLock semantics: another run's lock younger than staleMin = busy). */
export function withConductorLock<T>(dir: string, runId: string, now: Date, staleMin: number, fn: (ledger: { goals: Record<string, Row> } & Record<string, unknown>) => T):
  { ok: true; value: T } | { ok: false; busy: string } {
  const lock = join(dir, 'conductor.lock');
  mkdirSync(dir, { recursive: true });
  const held = readJson<{ run?: string; at?: string } | null>(lock, null);
  if (held?.run && held.run !== runId && held.at && (now.getTime() - Date.parse(held.at)) / 60_000 < staleMin) return { ok: false, busy: `conductor run ${held.run} holds the ledger` };
  writeJson(lock, { run: runId, at: now.toISOString() });
  try {
    const path = join(dir, 'ledger.json');
    const l = readJson<{ goals?: Record<string, Row> } & Record<string, unknown>>(path, {});
    const ledger = { ...l, goals: l.goals ?? {} };
    const value = fn(ledger);
    writeJson(path, ledger);
    return { ok: true, value };
  } finally {
    if (readJson<{ run?: string } | null>(lock, null)?.run === runId) rmSync(lock, { force: true });
  }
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
export function conductorOverflowFleet(o: { dir: string; staleMin: number; policy: WorkerFleetPolicy; world: string; version: string; now?: () => Date; runId?: string; repair?: OverflowRepair }): WorkerFleet {
  const now = o.now ?? (() => new Date());
  const runId = o.runId ?? `elan-overflow-${process.pid}`;
  const mine = new Map<string, string>(); // workerId → goal id
  const joined = new Map<string, string>(); // workerId → Elan, for workers that joined another owner's goal
  const unsupported = (what: string): FleetOpResult => ({ ok: false, refused: `${what}: the capsule runs on a conductor host` });
  return {
    policy: o.policy,
    async spawn(req: FleetSpawnRequest): Promise<FleetSpawnResult> {
      const elan = String((req.params as Record<string, unknown> | undefined)?.elan ?? req.owner ?? 'elan');
      const text = req.goal ?? '';
      const unit = text.split('\n')[0]!.slice(0, 40);
      const params = req.params as Record<string, unknown> | undefined;
      const askRunId = typeof params?.askRunId === 'string' && params.askRunId ? params.askRunId : undefined;
      // ELAN-REPAIR-GOAL-CONTRACT-MISSING: a land repair unit is the PR's one repair goal (the repair kind · its id · its contract) —
      // written `routed`, so the conductor's write node gives it the repair template (the capsule starts on the PR head)
      const repairUnit = o.repair && !askRunId ? landRepairUnitOf(text) : null;
      const id = askRunId ? elanGoalId('ask', askRunId) : repairUnit ? `${o.repair!.prefix}${repairUnit.pr}` : elanGoalId(elan, unit);
      const done = repairUnit ? o.repair!.done(repairUnit.pr, repairUnit.cls) : 'the PR is open, its pregate is green and the train can take it';
      const goal: ExternalGoal = { id, title: text.split('\n')[0]!.slice(0, 160), goal: text, done, priority: 'P0', world: o.world, version: o.version };
      const why = `elan overflow — ${elan}: the world host has no organ slot (ELAN-CODE-BODY-PLACEMENT)`;
      const w = withConductorLock(o.dir, runId, now(), o.staleMin, (l): { state: string; id: string; joined: boolean } => {
        const prior = l.goals[id];
        const join = (g: Row): void => { g.joiners = [...new Set([...(g.joiners ?? []), elan])]; };
        if (prior && !SETTLED.includes(prior.status)) { join(prior); return { state: 'kept', id, joined: true }; }
        if (repairUnit) {
          // one repair goal per PR: a live one that can run (the board's LAND-REPAIR cell · an earlier contracted row) is joined,
          // never doubled · a contractless legacy row is ended, the new contracted goal replaces it
          const twin = repairGoalForHead(l.goals, repairUnit.pr, repairUnit.head, o.repair!.prefix);
          if (twin) { join(l.goals[twin.id]!); return { state: `kept (${twin.id} repairs #${repairUnit.pr})`, id: twin.id, joined: true }; }
          retireContractlessRepairRows(l.goals, repairUnit.pr, id);
          l.goals[id] = { id, version: goal.version, kind: o.repair!.kind, world: goal.world, priority: goal.priority, title: goal.title, done, route: 'goal',
            why: `${why} · repair of #${repairUnit.pr} (${repairUnit.cls})`, status: 'routed', attempts: prior?.attempts ?? 0, at: now().toISOString(), triedHosts: [],
            repairHead: repairUnit.head,
            contract: o.repair!.contract(id, repairUnit.pr, repairUnit.cls) };
          return { state: 'queued', id, joined: false };
        }
        // a conductor goal without its ## CONTRACT is refused at verify — an Elan goal brings the planned-scene contract (an ask
        // brings its own goal text and contract: refused by the conductor when it has none, as before)
        const contract = !askRunId && 'error' in contractFromDocument(text) ? elanGoalContract(id, done) : undefined;
        l.goals[id] = { id, version: goal.version, kind: 'implement', world: goal.world, priority: goal.priority, title: goal.title, done: goal.done, route: 'goal',
          why, status: 'verified', attempts: prior?.attempts ?? 0, at: now().toISOString(),
          goal: contract ? `${goal.goal.trimEnd()}\n\n${contractDocumentBlock(contract)}\n` : goal.goal, brain: 'llm', triedHosts: [],
          ...(contract ? { contract } : {}),
          ...(askRunId ? { askRunId } : {}),
          ...(askRunId && typeof params?.askHost === 'string' ? { askHost: params.askHost } : {}),
          ...(typeof params?.base === 'string' ? { base: params.base } : {}),
          ...(typeof params?.seat === 'string' ? { seat: params.seat } : {}),
          ...(typeof params?.correlation === 'string' ? { correlation: params.correlation } : {}) };
        return { state: 'queued', id, joined: false };
      });
      if (!w.ok) return { ok: false, refused: `busy: ${w.busy}`, selection: null };
      // a joined goal has another owner: this Elan's worker id is its own (stop must not cancel the owner's goal)
      const workerId = w.value.joined ? `conductor:${w.value.id}#${elan}` : `conductor:${w.value.id}`;
      mine.set(workerId, w.value.id);
      if (w.value.joined) joined.set(workerId, elan);
      return { ok: true, workerId, driver: 'conductor', selection: { target: 'conductor', reason: `the world host has no slot — the fleet conductor places ${w.value.id} (${w.value.state})` } };
    },
    observe(workerId) { return mine.has(workerId) ? { workerId, driver: 'conductor', state: 'working', events: [], lastSeq: 0 } : { refused: 'unknown worker' }; },
    async send() { return unsupported('send'); },
    async steer() { return unsupported('steer'); },
    async collect(workerId): Promise<FleetCollect | { readonly refused: string }> {
      const id = mine.get(workerId) ?? workerId.replace(/^conductor:/u, '').replace(/#.*$/u, '');
      const row = readJson<{ goals?: Record<string, Row> }>(join(o.dir, 'ledger.json'), {}).goals?.[id];
      const out = goalOutcome(row);
      if (!out.final) return { workerId, state: 'working', final: false, result: null, tail: `conductor ${row?.status ?? '?'}${row?.host ? ` on ${row.host}` : ''}`, cleanup: null };
      return { workerId, state: out.ok ? 'done' : 'failed', final: true, result: { ok: out.ok, summary: out.summary, ...(out.outputPr ? { outputPr: out.outputPr } : {}) }, tail: null, cleanup: null };
    },
    async stop(workerId, reason): Promise<FleetOpResult> {
      const id = mine.get(workerId) ?? workerId.replace(/^conductor:/u, '').replace(/#.*$/u, '');
      const joiner = joined.get(workerId);
      const w = withConductorLock(o.dir, runId, now(), o.staleMin, (l) => {
        const g = l.goals[id];
        // a joiner leaves (its name off the row) · the owner never cancels a goal others still wait on · the LAST one to leave
        // (owner gone, no joiner left) cancels it like the owner would
        if (joiner) {
          if (!g) return 'no row';
          g.joiners = (g.joiners ?? []).filter(x => x !== joiner);
          if (g.joiners.length || !g.ownerLeft) return `left ${id} to its owner (joined)`;
        } else if (g?.joiners?.length) { g.ownerLeft = true; return `left ${id} to its joiners (${g.joiners.join(', ')})`; }
        // not placed yet (routed · written · verified) = cancelled; placed = the conductor harvests it
        if (g && ['routed', 'written', 'verified'].includes(g.status)) { g.status = 'failed'; g.why = `stopped by its Elan: ${reason}`.slice(0, 300); return 'stopped'; }
        return g ? `left ${g.status} (already placed — the conductor harvests it)` : 'no row';
      });
      return w.ok ? { ok: true, detail: w.value } : { ok: false, refused: w.busy };
    },
    list() { return [...mine.keys()].map(workerId => ({ workerId, driver: 'conductor', state: 'working' as const })); },
    ledgerErrors: 0,
    kpi() { return { capsulesEnded: 0, worktreesLeft: 0, idleRssBytes: 0, gbHours: 0, gbHoursPerLanding: null, unmeasured: 0 } as ReturnType<WorkerFleet['kpi']>; },
  };
}
