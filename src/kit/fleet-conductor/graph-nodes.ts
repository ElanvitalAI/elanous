// FLEET-CONDUCTOR-AS-ELAN (0.4.5 P0 · 대표 12-04 «지휘자를 엘란으로») — node bodies of the `fleet-conductor` graph
// (graphs/triggers/fleet-conductor.yaml · owner loop:dsp@1 · ticks under the trigger registry · live by default, no shadow).
// Every number: graphs/policies/fleet-conductor.yaml. Pure decisions: ./index.ts. State: {stateRoot}/loop-agents/fleet-conductor/.
//
//   read     (code)      conductor lock (one run at a time · stale taken over) ⊕ board cells per version → candidates.json   [plannext.py]
//   route    (decision)  small → goal · organ/live/umbrella → decompose card · needs-design → human card (policy route.rules)
//   write    (llm)       goal text = template ⊕ cell ⊕ the brain's 2–4 line brief (authoring door — never a raw CLI brain) ·
//                        brain away → the cell title as the brief (recorded `brain: template`)
//   verify   (verify)    goal contract (CHILD_RESULT line · branch · focused-test rule · no unfilled {{…}}) → verified | card
//   execution (decision) rolling yield by goal kind and host class → preferred path · the inspector limits silent hands
//   place    (code)      a hand mission or capsule batch per host · exploration within the eligible host class
//   harvest  (code)      batch.out → envelopes → CHILD_RESULT pr → pregate queue · slots 0 → goals placed again on the next
//                        host (≤ retry_max) · failed envelopes → autopsy                                       [relaunch.sh · parse.py · harvest.sh]
//   autopsy  (autopsy)   failed envelope → class (tool budget · isolation refusal · slots · done-without-artifact · blocked)
//                        → retry | organ evidence row | human card | next goal
//   cards    (human)     decompose / design / rejected / unclassified → one deduped card to the owner (a person decides)
//   pregate  (code)      finished light pregates → pass | red | timeout/transient → the next gate host (≤ requeue_max) ·
//                        queued ones start on a gate host by route purpose (per_host at once)                              [pgq.sh]
//   pass     (code)      LIGHT_PASS → PR still open ⊕ head unchanged → ready (if draft) ⊕ board evidence command · head moved
//                        → pregate again at the new head, never ready                                                   [onpass.sh · setproof.sh]
//   notify   (code)      one deduped mail per readied PR to the landing lane (mail door · not a seat turn)
//   report   (code)      last.json (the trigger goal) ⊕ lock release                                                         [c3mon.sh]
//
// 세 얼굴: 관측 = ledger.json (goals · batches · pregates) ⊕ events.jsonl ⊕ last.json / 판단 근거 = the policy ⊕ the board ⊕
//          the envelopes ⊕ the pregate receipts / 수복과 인계 = a held lock → busy (no second conductor) · host down → next host ·
//          an unknown failure → a card · a moved head → pregate again.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { dispatchPath, executionYield, preferredExecution, type ExecutionBatch, type ExecutionPath, type HostClass } from './execution-yield.js';
import { fleetBoards } from './release-line.js';
import {
  briefOf, capacityAskOf, featureWant, isRepairKind, kindOf, mergeCapacityAsk, mixBatch, roomWhy, childResultOf, graphOpenedPrOf, fleetCheckoutScript, goalsWanted, mergeBoards, shellQuote, classifyEnvelope, infraFailureOf, repairPrOf, remoteHomePath, salvageRepairOf, fleetYield, evidenceDone, nextPregateHost, parseBatchOut, parseFleetConductorPolicyText, pickCandidates,
  pregateVerdict, routeCandidate, shipBranchOf, shipGoalText, verifyGoal, writeGoal, type BoardItem, type Candidate, type ChildResult, type FleetConductorPolicy, type Route,
} from './index.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..', '..');
export const fleetConductorPolicyPath = (repo = REPO): string => join(repo, 'graphs', 'policies', 'fleet-conductor.yaml');
export const fleetConductorGraphPath = (repo = REPO): string => join(repo, 'graphs', 'triggers', 'fleet-conductor.yaml');
/** The board list is several MB (0.4.5 = 3.7 MB) — spawnSync's 1 MB default stdout cap killed it with ENOBUFS, so every read
 *  came back «board-unreadable» and the conductor placed nothing for hours (12-04 · 0.4.5-dev d0bce3f). */
/** What a batch that died before writing its output reads as: nothing ran on that host (slots 0) → placed again elsewhere. */
export const DEAD_BATCH_OUT = '{"plan":{"slots":{"slots":0}},"envelopes":[],"dead":true}';
export const loadFleetConductorPolicy = (path = fleetConductorPolicyPath()): FleetConductorPolicy => parseFleetConductorPolicyText(readFileSync(path, 'utf8'));

// ── ports (live = ssh · gh door · board CLI · authoring door · resource facts · msg store; sim = fakes) ─────────────
export interface BatchGoalRow { readonly id: string; readonly goal: string; readonly files: readonly string[]; readonly cellId: string;
  /** FLEET-DECOMPOSE-FLEET-FAILURES: the goal's spent attempts across the fleet → the host's goal-decompose size node */
  readonly pastFailures?: number;
  /** the open PR this goal repairs on its own branch (`eln fleet batch` goals file `pr`) */
  readonly pr?: number }
/** One board read: the cells, or why they could not be read. */
export type BoardRead = BoardItem[] | { readonly error: string };
const boardError = (r: BoardRead): string | null => (Array.isArray(r) ? null : r.error);
type MissionRead =
  | { status: 'running'; id?: string; lastReplyAt?: string }
  | { status: 'done' | 'failed'; summary: string }
  | { unreachable: string };

export interface ConductorPorts {
  missionAvailable?(host: string, hostClass: HostClass): boolean;
  launchMission?(host: string, batchId: string, goal: string, hostClass: HostClass, repairPr: number | null): { ok: true; id?: string } | { ok: false; detail: string };
  readMission?(host: string, batchId: string, missionId?: string): MissionRead;
  cancelMission?(host: string, batchId: string, missionId?: string): boolean;
  /** the boards to read: the working board, then the next `board.lookahead` scheduled boards (release line order) */
  boards(lookahead: number): string[] | { readonly error: string };
  /** lands in the last hour (git main first-parent «(#N)» · the throughput controller's row as fallback) and the hourly target ·
   *  null = unmeasured */
  throughput(): { lands: number | null; target: number | null };
  /** FLEET-YIELD-CAPACITY: the spot path's ask (kpi-capacity spot-ask.json) — the fresh ask on file, and the write · absent = no
   *  spot path in this world (the read node still logs the room line) */
  capacityAskRead?(): { extra: number } | null;
  capacityAskWrite?(ask: { extra: number; why: string; until: string }): boolean;
  /** board cells of a version · `{ error }` = the board could not be read (the reader's own words, logged as is) */
  boardList(version: string): BoardRead | Promise<BoardRead>;
  boardSet(cell: string, version: string, done: string): boolean;
  /** one brain turn through the authoring door · null = no answer (the template brief is used) */
  brain(prompt: string): Promise<string | null>;
  /** eligible hosts for a resource-facts route purpose, in route order */
  hosts(purpose: string): string[];
  /** FLEET-GATE-ROOM: a host's fresh 1-min load per core (resource facts) · null = unknown (never refused on a guess) */
  loadPerCpu?(host: string): number | null;
  /** the account the llm-accounts route picks for a placement on this host · null = no pin (with why) · `env` = the brain env to
   *  launch with instead of the account pin (SPOT-IMPLEMENT-ROLE: a preemptible host runs the `placement.account.preemptible`
   *  provider — never a copied codex login) */
  accountPin(host: string): { account: string | null; why: string; env?: Record<string, string>; brain?: CapsuleBrain };
  /** FLEET-CAPSULE-MIX: a capsule's result on a mix-drawn brain → the host's brain door (a host without the key is held there after
   *  its first auth failure · a success clears it) · absent = not reported. */
  brainReport?(host: string, brain: CapsuleBrain, result: { readonly ok: true } | { readonly ok: false; readonly error: string }): void;
  /** THE placement port — today `eln fleet batch` on the host (its fleet checkout made first when missing); the fleet pool later */
  launch(host: string, batchId: string, goals: readonly BatchGoalRow[], env: Readonly<Record<string, string>>): { ok: boolean; detail: string };
  /** the batch result text · null = not finished yet (or unreachable this tick) · `{ died }` = no batch process and no result,
   *  only an error (e.g. «setsid: command not found» on macOS 12-04) — nothing ran */
  /** batch.out text · null = still running · `died` = no batch process and no output (FLEET-BATCH-LIVENESS: an empty batch.err no
   *  longer reads as running) · `unreachable` = the host did not answer (ssh failed) */
  readBatch(host: string, batchId: string): string | null | { readonly died: string } | { readonly unreachable: string };
  pregateStart(pr: number, host: string): { ok: boolean; detail: string };
  /** a finished pregate's exit code ⊕ last output line · null = still running */
  pregatePoll(pr: number): { rc: number; lastLine: string } | null;
  prView(pr: number): { state: string; isDraft: boolean; head: string } | null;
  prReady(pr: number): boolean;
  /** one mail (deduped by key) · true = posted */
  mail(key: string, from: string, to: string, body: string): boolean;
  /** SPOT-SHIP-VIA-HQ: the resource fact `preemptible` of a host (the guardian's spot row) · absent = no preemptible host here */
  preemptible?(host: string): boolean;
  /** SPOT-SHIP-VIA-HQ: fetch `branch` from the host's fleet checkout into HQ, push it (never forced) and open its draft PR (or find the
   *  open one) with HQ's own git remote and gh · absent = this world cannot ship (the goal is carded) */
  shipToHq?(input: { readonly host: string; readonly branch: string; readonly goalId: string; readonly title: string; readonly body: string }):
    { readonly ok: true; readonly pr: number; readonly head: string } | { readonly ok: false; readonly detail: string };
  /** FLEET-SPOT-IDLE-LOST-BATCH: the graph run that holds the lock has ended (done · failed) — a node killed at its recipe bound never
   *  releases the lock · absent = only lock.stale_min frees it */
  runEnded?(runId: string): boolean;
  /** wall clock in ms (the ship budget) · absent = Date.now */
  clock?(): number;
}
export interface ConductorDeps {
  readonly now: Date;
  /** state home ({stateRoot}/loop-agents/fleet-conductor) */
  readonly dir: string;
  /** this graph run (the lock owner — each code node is its own process) */
  readonly runId: string;
  readonly policy: FleetConductorPolicy;
  readonly ports: ConductorPorts;
}

// ── ledger ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export type GoalStatus = 'routed' | 'written' | 'verified' | 'placed' | 'autopsy' | 'ship' | 'card' | 'carded' | 'done' | 'failed';
/** SPOT-SHIP-VIA-HQ: the branch a preemptible capsule left on its host, and what HQ made of it */
export interface ShipRow { host: string; branch: string; tries: number; pr?: number; head?: string; why?: string; at?: string }
export interface GoalRow {
  id: string; version: string; kind: string; world: string; priority: string; title: string; done: string;
  route: Route; why: string; status: GoalStatus; attempts: number; at: string;
  goal?: string; brain?: 'llm' | 'template'; batch?: string; host?: string; triedHosts: string[];
  pr?: number | null; cls?: string; summary?: string; ship?: ShipRow;
  /** FLEET-INFRA-FAILURE-NO-ATTEMPT: re-places after a host fault (never counted in `attempts`) · the revive's undo note */
  /** FLEET-DECOMPOSE-FLEET-FAILURES: the one extra placement a spent goal got to be split by the host's goal-decompose graph */
  splitTried?: string;
  infraRequeues?: number; revived?: { at: string; attempts: number; cls: string | null; host: string | null };
  failureHistory?: string[] | null; failureHistoryComplete?: boolean;
}
export type BatchState = 'placed' | 'refused' | 'harvested' | 'unreadable' | 'lost';
/** FLEET-CAPSULE-MIX: the brain a batch ran on (catalog route ⊕ usage payer) — harvest reports each capsule's result to the host's brain door. */
export interface CapsuleBrain { route: string; payer: string }
export interface BatchRow extends ExecutionBatch { id: string; host: string; goals: string[]; at: string; state: BatchState; account: string | null; ship?: boolean; brain?: CapsuleBrain;
  /** FLEET-BATCH-LIVENESS: consecutive harvest ticks the host did not answer (reset by any answer) */
  silentTicks?: number;
  missionId?: string; lastReplyAt?: string; repairHeads?: Record<string, string>;
}
export type PregateState = 'queued' | 'running' | 'pass' | 'merged' | 'red' | 'error' | 'handled' | 'closed';
export interface PregateRow {
  pr: number; cell: string | null; world: string | null; version: string | null; state: PregateState; tried: string[];
  host?: string; head?: string | null; startedAt?: string; requeues: number; why?: string; at: string;
}
/** FLEET-INFRA-FAILURE-NO-ATTEMPT: a host out of placement until `until` (a host fault seen on it · infra_failure.host_cooldown_min). */
export interface HostHold { until: string; why: string; at: string }
export interface Ledger { goals: Record<string, GoalRow>; batches: Record<string, BatchRow>; pregates: Record<string, PregateRow>; hostHolds?: Record<string, HostHold>; hostHoldCounts?: Record<string, number> }
type Out = Record<string, unknown> & { outcome: string };

function readJson<T>(p: string, fb: T): T { if (!existsSync(p)) return fb; try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return fb; } }
function writeJson(p: string, v: unknown): void { mkdirSync(dirname(p), { recursive: true }); const t = `${p}.${process.pid}.tmp`; writeFileSync(t, `${JSON.stringify(v, null, 1)}\n`); renameSync(t, p); }
export const ledgerPath = (d: Pick<ConductorDeps, 'dir'>): string => join(d.dir, 'ledger.json');
export function readLedger(d: Pick<ConductorDeps, 'dir'>): Ledger {
  const l = readJson<Partial<Ledger>>(ledgerPath(d), {});
  return { goals: l.goals ?? {}, batches: l.batches ?? {}, pregates: l.pregates ?? {}, hostHolds: l.hostHolds ?? {}, hostHoldCounts: l.hostHoldCounts ?? {} };
}
const saveLedger = (d: ConductorDeps, l: Ledger): void => writeJson(ledgerPath(d), l);
function event(d: ConductorDeps, row: Record<string, unknown>): void {
  mkdirSync(d.dir, { recursive: true });
  appendFileSync(join(d.dir, 'events.jsonl'), `${JSON.stringify({ ts: d.now.toISOString(), run: d.runId, ...row })}\n`);
}
const minutesSince = (now: Date, iso: string | undefined): number => (iso ? (now.getTime() - Date.parse(iso)) / 60_000 : Number.POSITIVE_INFINITY);

// ── infra failure (FLEET-INFRA-FAILURE-NO-ATTEMPT · fleet-conductor.yaml infra_failure) ─────────────────────────────────
/** Hold a host out of placement for infra_failure.host_cooldown_min (a later fault extends it). */
function holdHost(d: ConductorDeps, l: Ledger, host: string, why: string): void {
  const until = new Date(d.now.getTime() + d.policy.infraFailure.hostCooldownMin * 60_000).toISOString();   // 출처: minutes → ms (minutesSince 와 같은 환산)
  const holds = (l.hostHolds ??= {});
  const counts = (l.hostHoldCounts ??= {}); counts[why] = (counts[why] ?? 0) + 1;
  if (!holds[host] || holds[host]!.until < until) holds[host] = { until, why: why.slice(0, 160), at: d.now.toISOString() };
  event(d, { kind: 'host-held', host, until, why: why.slice(0, 160) });
}
/** Hosts still held now (expired holds are dropped from the ledger). */
export function heldHosts(d: Pick<ConductorDeps, 'now'>, l: Ledger): Set<string> {
  const out = new Set<string>();
  for (const [h, x] of Object.entries(l.hostHolds ?? {})) { if (Date.parse(x.until) > d.now.getTime()) out.add(h); else delete l.hostHolds![h]; }
  return out;
}
/** A goal that died of its host: no attempt spent · the host held · placed again (another host first) — or, past
 *  infra_failure.requeue_max such re-places, one card. Returns the goal's new status. */
function infraRequeue(d: ConductorDeps, l: Ledger, g: GoalRow, host: string | null, pattern: string): GoalStatus {
  if (host) { holdHost(d, l, host, `infra: ${pattern}`); g.triedHosts = [...new Set([...g.triedHosts, host])]; }
  g.infraRequeues = (g.infraRequeues ?? 0) + 1;
  g.cls = 'infra';
  if (g.infraRequeues <= d.policy.infraFailure.requeueMax) { g.status = 'verified'; g.why = `infra on ${host ?? '?'}: ${pattern} — placed again (attempt not counted)`; }
  else { g.status = 'card'; g.cls = 'infra-persistent'; g.why = `infra failures ${g.infraRequeues}× (last ${host ?? '?'}: ${pattern})`; }
  event(d, { kind: 'infra-requeue', cell: g.id, host, pattern, requeues: g.infraRequeues, status: g.status });
  return g.status;
}

/** Recover the legacy per-try reasons only when the entire summary parses. */
function legacyTryReasons(summary: string, segment: RegExp): string[] {
  const reasons: string[] = [];
  for (const part of summary.split(' · ')) {
    const reason = segment.exec(part.trim())?.groups?.reason;
    if (!reason) return [];
    reasons.push(reason);
  }
  return reasons;
}

/** One-shot revive (`graph-nodes.ts revive-infra`): carded goals with all-infra failure history go back to `routed`
 *  with attempts restored to 0 (their goal text is written again from the current template · the old attempts / class / host stay
 *  in `revived` as the undo note). Takes the conductor lock (a ticking conductor = busy, nothing changed). */
export function reviveInfraCarded(d: ConductorDeps): Out {
  const lock = takeLock(d);
  if (!lock.ok) return { outcome: 'busy', holder: lock.holder, ageMin: lock.ageMin };
  try {
    const l = readLedger(d);
    const count = (st: GoalStatus) => Object.values(l.goals).filter(g => g.status === st).length;
    const before = { carded: count('carded'), routed: count('routed') };
    const revived: string[] = [];
    for (const g of Object.values(l.goals)) {
      if (g.status !== 'carded' || g.route !== 'goal' || !g.summary) continue;
      const pattern = infraFailureOf(g.summary, d.policy);
      const history = g.failureHistory ?? legacyTryReasons(g.summary, d.policy.infraFailure.legacyTrySegment);
      if (g.failureHistory && !g.failureHistoryComplete) continue;
      if (!pattern || !history.length || history.some(reason => !infraFailureOf(reason, d.policy))) continue;
      g.revived = { at: d.now.toISOString(), attempts: g.attempts, cls: g.cls ?? null, host: g.host ?? null };
      if (g.host) g.triedHosts = [...new Set([...g.triedHosts, g.host])];
      g.attempts = 0; g.infraRequeues = 0; g.status = 'routed'; g.cls = 'infra'; g.why = `revived: infra (${pattern})`;
      delete g.goal; delete g.brain; delete g.batch;
      revived.push(g.id);
    }
    saveLedger(d, l);
    const after = { carded: count('carded'), routed: count('routed') };
    event(d, { kind: 'revive-infra', before, after, revived: revived.length });
    return { outcome: revived.length ? 'revived' : 'none', before, after, revived };
  } finally { releaseLock(d); }
}

// ── read ────────────────────────────────────────────────────────────────────────────────────────────────────────────
const lockPath = (d: ConductorDeps): string => join(d.dir, 'conductor.lock');
/** Drop the lock only when this run holds it. */
function releaseLock(d: ConductorDeps): void {
  const held = readJson<{ run?: string } | null>(lockPath(d), null);
  if (held?.run === d.runId) rmSync(lockPath(d), { force: true });
}
/** One conductor at a time: the lock names its graph run; another run's lock younger than lock.stale_min = busy. */
export function takeLock(d: ConductorDeps): { ok: true } | { ok: false; holder: string; ageMin: number } {
  mkdirSync(d.dir, { recursive: true });
  const held = readJson<{ run?: string; at?: string } | null>(lockPath(d), null);
  if (held && held.run && held.run !== d.runId) {
    const age = minutesSince(d.now, held.at);
    let ended = false;
    try { ended = d.ports.runEnded?.(held.run) === true; } catch { ended = false; }
    if (age < d.policy.lock.staleMin && !ended) return { ok: false, holder: held.run, ageMin: Math.round(age) };
    event(d, { kind: 'lock-takeover', from: held.run, ageMin: Math.round(age), ...(ended ? { ended: true } : {}) });
  }
  writeJson(lockPath(d), { run: d.runId, at: d.now.toISOString() });
  return { ok: true };
}

export async function nodeRead(d: ConductorDeps): Promise<Out> {
  const lock = takeLock(d);
  if (!lock.ok) return { outcome: 'busy', holder: lock.holder, ageMin: lock.ageMin };
  const l = readLedger(d);
  const taken = new Set(Object.keys(l.goals));
  // capacity follows the target: free hand hosts × batch size, cut to the hourly land deficit (throughput-targets.yaml)
  const placedBatches = Object.values(l.batches).filter(b => b.state === 'placed');
  const busy = new Set(placedBatches.map(b => b.host));
  const held = heldHosts(d, l);   // FLEET-INFRA-FAILURE-NO-ATTEMPT: a host held after a host fault has no room
  const hosts = d.ports.hosts(d.policy.placement.purpose).filter(h => !held.has(h));
  const freeHosts = hosts.filter(h => !busy.has(h)).length;
  const waiting = Object.values(l.goals).filter(g => ['routed', 'written', 'verified'].includes(g.status));
  const queued = waiting.length;
  let tp: { lands: number | null; target: number | null };
  try { tp = d.ports.throughput(); } catch { tp = { lands: null, target: null }; }
  const cap = goalsWanted({ freeHosts, queued, landsLastHour: tp.lands, landTarget: tp.target }, d.policy);
  // FLEET-YIELD-MIX: new board cells on top of the room while repairs fill the queue · FLEET-YIELD-CAPACITY: why the room is what it
  // is ⊕ one capacity ask on the spot path when no hand host is free under the land target
  const queuedFeatures = waiting.filter(g => !isRepairKind(g.kind, d.policy)).length;
  const fWant = featureWant({ deficit: cap.deficit, hostsTotal: hosts.length, queuedFeatures }, d.policy);
  const why = roomWhy({ hosts, busy: placedBatches.map(b => ({ host: b.host, batch: b.id, at: b.at })), queued, room: cap.room }, d.policy, d.now);
  let ask: { extra: number; why: string; until: string; written: boolean } | null = null;
  const mine = capacityAskOf({ deficit: cap.deficit, freeHosts, waiting: queued }, d.policy, d.now);
  if (mine && d.ports.capacityAskWrite) {
    let existing: { extra: number } | null = null;
    try { existing = d.ports.capacityAskRead?.() ?? null; } catch { existing = null; }
    const next = mergeCapacityAsk(existing, mine);
    let written = false;
    if (next) { try { written = d.ports.capacityAskWrite(next); } catch { written = false; } }
    ask = { ...mine, written };
    event(d, { kind: 'capacity-ask', extra: mine.extra, written, kept: next ? null : existing?.extra ?? null, why: mine.why });
  }
  const unreadable: string[] = [];
  const errors: Record<string, string> = {};
  let versions: string[];
  try { const b = d.ports.boards(d.policy.board.lookahead); if (Array.isArray(b)) versions = b; else { versions = []; errors.boards = b.error.slice(0, 300); } }
  catch (e) { versions = []; errors.boards = String(e).slice(0, 300); }
  const perBoard: Candidate[][] = [];
  const counts: Record<string, number> = {};
  const perBoardFeat: Candidate[][] = [];
  if (cap.want > 0 || fWant > 0) {
    for (const v of versions) {   // every board is read: a P0 on a future board comes before a P1 on the working board
      let items: BoardRead;
      try { items = await d.ports.boardList(v); } catch (e) { items = { error: e instanceof Error ? e.message : String(e) }; }
      const err = boardError(items);
      if (err !== null || !Array.isArray(items)) { unreadable.push(v); errors[v] = (err ?? 'no items').slice(0, 300); perBoard.push([]); perBoardFeat.push([]); continue; }
      const picked = pickCandidates(v, items, taken, d.policy, cap.want, d.now.getTime());
      const feats = pickCandidates(v, items.filter(x => !isRepairKind(kindOf(x.id, d.policy), d.policy)), taken, d.policy, fWant, d.now.getTime());
      counts[v] = picked.length;
      perBoard.push(picked); perBoardFeat.push(feats);
    }
  }
  const general = mergeBoards(perBoard, d.policy, cap.want);
  const featIn = general.filter(c => !isRepairKind(c.kind, d.policy)).length;
  const extraFeat = mergeBoards(perBoardFeat, d.policy, fWant).filter(c => !general.some(x => x.id === c.id)).slice(0, Math.max(0, fWant - featIn));
  const candidates = [...general, ...extraFeat].slice(0, d.policy.board.goalsPerTickMax);
  const from: Record<string, number> = {};
  for (const c of candidates) from[c.version] = (from[c.version] ?? 0) + 1;
  writeJson(join(d.dir, 'candidates.json'), { at: d.now.toISOString(), boards: versions, capacity: { ...cap, freeHosts, queued, queuedFeatures, featureWant: fWant, ...tp, why, ask }, eligible: counts, from, candidates, unreadable, errors });
  event(d, { kind: 'read', boards: versions, want: cap.want, room: cap.room, deficit: cap.deficit, lands: tp.lands, featureWant: fWant, why, from });
  if (unreadable.length || errors.boards) event(d, { kind: 'board-unreadable', versions: unreadable, errors });
  if (candidates.length) return { outcome: 'candidates', candidates: candidates.map(c => `${c.id}@${c.version}`) };
  return { outcome: versions.length === 0 || (unreadable.length > 0 && unreadable.length === versions.length) ? 'error' : 'none', unreadable, want: cap.want };
}

// ── route (decision) ────────────────────────────────────────────────────────────────────────────────────────────────
export function nodeRoute(d: ConductorDeps): Out {
  const c = readJson<{ candidates?: Candidate[] }>(join(d.dir, 'candidates.json'), {});
  const l = readLedger(d);
  const routed: Record<string, string> = {};
  for (const cand of c.candidates ?? []) {
    if (l.goals[cand.id]) continue;
    const r = routeCandidate(cand, d.policy);
    l.goals[cand.id] = { ...cand, route: r.route, why: r.why, status: r.route === 'goal' ? 'routed' : 'card', attempts: 0, at: d.now.toISOString(), triedHosts: [] };
    routed[cand.id] = r.route;
  }
  const recarded = recardFixed(d, l);
  saveLedger(d, l);
  const routes = Object.values(routed);
  const pending = Object.values(l.goals).some(g => g.status === 'routed');
  return { outcome: pending ? 'goals' : routes.length ? 'cards' : 'none', routed, ...(recarded.length ? { recarded } : {}) };
}

/** FLEET-AUTOPSY-RECARD (12-04 live: 51/52 failed envelopes carded `blocked` — the old `\bblocked\b` rule matched the envelope's
 *  own «incomplete blocked» status prefix, so the real causes (capsule gh refusal · Codex mirror missing on the host · PR-only
 *  files ungrounded against main) never reached a retry, and the fixes that landed later never reached those goals). A carded goal
 *  whose failure the CURRENT policy classifies differently, with a retry action and attempts left, is routed again — its goal is
 *  rewritten from the current template (never the text that was refused). At most placement.batch_goals_max per tick, P0 first. */
/** FLEET-DECOMPOSE-FLEET-FAILURES (12-06 23:5x: 163 goals carded · 47 goal-timeout ⊕ 20 graph-error ⊕ 9 no-commit ⊕ 8 aborted «retries
 *  spent» — a person's card nobody took). A class in autopsy.split_when_spent whose retries are spent gets ONE more placement: its
 *  attempts (≥ the host's big_at.past_failures) reach the host's goal-decompose graph, which splits it into sub-cells before launch.
 *  After that one try it is a card. */
function splitsWhenSpent(d: ConductorDeps, g: GoalRow, cls: string): boolean {
  if (g.splitTried || !(d.policy.autopsy.splitWhenSpent.includes(cls) || d.policy.autopsy.splitNow.includes(cls)) || repairPrOf(g.id, d.policy)) return false;
  g.splitTried = d.now.toISOString(); g.cls = cls; g.status = 'verified'; g.why = `${cls} · retries spent → split on the host`;
  event(d, { kind: 'split-placed', cell: g.id, cls, attempts: g.attempts });
  return true;
}

/** FLEET-SALVAGE-TO-REPAIR: the goal's work lives on an open PR now → a repair goal on that PR (routed · written and placed like any
 *  repair) and this goal ends `failed` naming it. A repair goal already in the ledger for that PR is left as it is (never a second
 *  one) · no repair kind in the policy → false (the caller cards it). */
function handToRepair(d: ConductorDeps, l: Ledger, g: GoalRow, pr: number, cls: string): boolean {
  const cand = salvageRepairOf(g, pr, cls, d.policy);
  if (!cand) return false;
  const fresh = !l.goals[cand.id];
  if (fresh) l.goals[cand.id] = { ...cand, route: 'goal', why: `${cls} of ${g.id}`, status: 'routed', attempts: 0, at: d.now.toISOString(), triedHosts: [] };
  g.cls = cls; g.status = 'failed'; g.pr = pr; g.why = `${cls} → ${cand.id}`;
  event(d, { kind: 'salvage-repair', cell: g.id, cls, pr, repair: cand.id, fresh });
  return true;
}

function recardFixed(d: ConductorDeps, l: Ledger): string[] {
  const rank = (p: string): number => { const i = d.policy.board.priorities.indexOf(p); return i < 0 ? d.policy.board.priorities.length : i; };
  const carded = Object.values(l.goals).filter(g => g.status === 'carded' && g.route === 'goal' && g.summary)
    .map(g => ({ g, c: classifyEnvelope(g.summary ?? '', d.policy) }));
  // FLEET-UNCLASSIFIED-RECLASSIFY: a class that says «nothing left to do» (`next` · the repair's PR already merged / closed) drops the
  // goal — it was never a person's decision. Not bounded per tick: no host work follows.
  for (const { g, c } of carded.filter(({ g, c }) => c.action === 'next' && c.cls !== g.cls)) {
    event(d, { kind: 'recarded', cell: g.id, from: g.cls ?? null, cls: c.cls, status: 'failed' });
    g.cls = c.cls; g.status = 'failed'; g.why = `${c.cls} — dropped (nothing left to do)`;
  }
  // FLEET-SALVAGE-TO-REPAIR: a card whose work sits on an open PR becomes that PR's repair goal (not bounded per tick — the write
  // node bounds the brain turns, the place node the hosts)
  for (const { g, c } of carded.filter(({ g, c }) => g.status === 'carded' && c.action === 'repair' && c.pr)) handToRepair(d, l, g, c.pr!, c.cls);
  // FLEET-DECOMPOSE-FLEET-FAILURES: spent cards of a split class get their one split placement (P0 first · ≤ recard_per_tick)
  const splits = carded.filter(({ g, c }) => g.status === 'carded' && !g.splitTried && g.goal && ((c.action === 'retry' && g.attempts >= d.policy.placement.retryMax) || d.policy.autopsy.splitNow.includes(c.cls)))
    .sort((a, b) => rank(a.g.priority) - rank(b.g.priority)).slice(0, d.policy.autopsy.recardPerTick)
    .filter(({ g, c }) => splitsWhenSpent(d, g, c.cls));
  const rows = carded
    .filter(({ g, c }) => g.status === 'carded' && c.action === 'retry' && c.cls !== g.cls && g.attempts < d.policy.placement.retryMax)
    .sort((a, b) => rank(a.g.priority) - rank(b.g.priority))
    .slice(0, d.policy.autopsy.recardPerTick);
  for (const { g, c } of rows) {
    event(d, { kind: 'recarded', cell: g.id, from: g.cls ?? null, cls: c.cls });
    g.cls = c.cls; g.attempts += 1; g.status = 'routed'; g.why = `recarded: ${c.cls}`;
    delete g.goal; delete g.brain;
  }
  // an «unclassified» card the current classes name (a person's class · or a retry class with no attempt left): the row says why now,
  // it stays a card (no second mail)
  for (const { g, c } of carded.filter(({ g, c }) => g.status === 'carded' && g.cls === 'unclassified' && c.cls !== 'unclassified')) {
    g.cls = c.cls; g.why = `${c.cls}${c.action === 'retry' ? ' · retries spent' : ''}`;
    event(d, { kind: 'reclassified', cell: g.id, cls: c.cls });
  }
  return [...rows.map(({ g }) => g.id), ...splits.map(({ g }) => g.id)];
}

// ── write (llm) ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** FLEET-WRITE-PER-TICK (12-06: 71 routed goals · one unbounded brain turn each, in series → every write node since 12-05 21:04Z died at
 *  its 600 s recipe timeout before the one ledger save, so nothing was written, verified or placed — the impl queue grew to 500+ while
 *  spot hand workers idled). Now: P0 first, at most write.per_tick goals per tick, at most write.concurrency brain turns in flight —
 *  a turn past write.brain_timeout_sec gives its goal the template brief but KEEPS its slot until it really settles (the authoring
 *  door has no cancel), and a slot that stays full past the timeout ends the tick (the rest waits) — and the ledger is saved after
 *  every goal, so a killed tick keeps what it wrote. */
export async function nodeWrite(d: ConductorDeps): Promise<Out> {
  const rank = (p: string): number => { const i = d.policy.board.priorities.indexOf(p); return i < 0 ? d.policy.board.priorities.length : i; };
  const all = Object.values(readLedger(d).goals).filter(g => g.status === 'routed').sort((a, b) => rank(a.priority) - rank(b.priority) || a.at.localeCompare(b.at));
  const pick = all.slice(0, d.policy.write.perTick);
  const width = Math.max(1, d.policy.write.concurrency);
  const timeoutMs = d.policy.write.brainTimeoutSec * 1000;
  const inflight = new Set<Promise<unknown>>();
  const sleep = (ms: number) => new Promise<void>(res => { const t = setTimeout(res, ms); (t as { unref?: () => void }).unref?.(); });
  const written: string[] = [];
  const save = (id: string, brain: string | null): void => {
    const l = readLedger(d); const g = l.goals[id];
    if (!g || g.status !== 'routed') return;
    const cand: Candidate = { id: g.id, version: g.version, priority: g.priority, title: g.title, done: g.done, kind: g.kind, world: g.world };
    g.goal = writeGoal(cand, briefOf(brain, cand, d.policy), d.policy);
    g.brain = brain && brain.trim() ? 'llm' : 'template';
    g.status = 'written';
    saveLedger(d, l);
    written.push(`${g.id}:${g.brain}`);
  };
  const results: Array<Promise<void>> = [];
  let stopped = false;
  for (const g0 of pick) {
    if (inflight.size >= width) {
      // a slot frees only when a turn really settles — wait at most one brain timeout, then leave the rest for the next tick
      await Promise.race([Promise.race(inflight), sleep(timeoutMs)]);
      if (inflight.size >= width) { stopped = true; break; }
    }
    let turn: Promise<string | null>;
    try { turn = Promise.resolve(d.ports.brain(`${d.policy.write.instruction}\n\nCell ${g0.id} (${g0.version} · ${g0.priority})\nTitle: ${g0.title || '(none)'}\nDone-when: ${g0.done || '(none)'}`)).catch(() => null); }
    catch { turn = Promise.resolve(null); }
    const held: Promise<unknown> = turn.finally(() => { inflight.delete(held); });
    inflight.add(held);
    results.push(Promise.race([turn, sleep(timeoutMs).then(() => null)]).then(brain => save(g0.id, brain)));
  }
  await Promise.all(results);
  const left = all.length - written.length;
  return written.length ? { outcome: 'ok', written, ...(left > 0 ? { left } : {}), ...(stopped ? { slotsHeld: inflight.size } : {}) } : { outcome: 'none', ...(stopped ? { slotsHeld: inflight.size } : {}) };
}

// ── verify ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export function nodeVerify(d: ConductorDeps): Out {
  const l = readLedger(d);
  const pass: string[] = []; const fail: string[] = [];
  for (const g of Object.values(l.goals).filter(x => x.status === 'written')) {
    const errors = verifyGoal(g.id, g.goal ?? '', d.policy);
    if (errors.length === 0) { g.status = 'verified'; pass.push(g.id); continue; }
    g.status = 'card'; g.why = `goal contract: ${errors.join(' · ')}`; fail.push(g.id);
    event(d, { kind: 'goal-rejected', id: g.id, errors });
  }
  saveLedger(d, l);
  return { outcome: pass.length ? 'pass' : 'fail', pass, fail };
}

type PinPick = { verdict: string; provider: string | null; account: string | null; model: string | null; why: string; runtimeProvider?: string | null; alias?: string | null };
/** FLEET-CAPSULE-MIX: the live draw for one host — payers in the order the mix.yaml row (base × pace rubric) drew them, and the brain
 *  door's answer for a picked non-codex brain on that host (null = it can think there · a reason = skip it on this host). */
export interface CapsuleDraw { readonly order: readonly string[]; readonly hostRefusal: (payer: string, pick: PinPick) => string | null }

/** SPOT-IMPLEMENT-ROLE ⊕ FLEET-CAPSULE-MIX (pure): the placement pin of one host — a preemptible host (resource fact) asks the
 *  llm-accounts route for the `preemptible.provider` and launches with its brain env, never the codex account pin. A permanent host
 *  walks the drawn payers (`draw.order` ∩ `mix.payers`): codex = the account pin · another payer = its brain env when the route picks
 *  it (window open) and the host's brain door lets it think there · every one refused = the codex pin (the reasons say why). */
export function accountPinFor(preemptible: boolean, acc: FleetConductorPolicy['placement']['account'],
  pick: (provider: string) => PinPick, draw?: CapsuleDraw, relay?: RelayPinFacts): { account: string | null; why: string; env?: Record<string, string>; brain?: CapsuleBrain } {
  if (preemptible && acc.preemptible.provider === ACP_HQ_RELAY) return relayPin(acc.preemptible, pick, relay);
  if (preemptible) return preemptiblePin(pick(acc.preemptible.provider), acc.preemptible);
  const codexPin = (): { account: string | null; why: string } => {
    const p = pick(acc.provider);
    return p.verdict !== 'refused' && p.account && SAFE.test(p.account) ? { account: p.account, why: p.why } : { account: null, why: p.why };
  };
  const mix = acc.mix;
  if (!mix || !draw) return codexPin();
  const skipped: string[] = [];
  for (const payer of draw.order) {
    if (!mix.payers.includes(payer)) continue;
    if (payer === acc.provider) {
      const pin = codexPin();
      if (pin.account) return { account: pin.account, why: `mix ${mix.use} → ${payer} · ${pin.why}` };
      skipped.push(`${payer}: ${pin.why}`); continue;
    }
    const p = pick(payer);
    const runtime = p.runtimeProvider ?? p.provider;
    if (p.verdict === 'refused' || !p.model || !runtime || !/^[A-Za-z0-9._:/-]+$/.test(p.model) || !SAFE.test(runtime)) { skipped.push(`${payer}: ${p.why}`); continue; }
    const held = draw.hostRefusal(payer, p);
    if (held) { skipped.push(`${payer}: ${held}`); continue; }
    return { account: null, why: `mix ${mix.use} → ${payer} ${p.model} · ${p.why}`, env: { [mix.providerEnv]: runtime, [mix.modelEnv]: p.model }, brain: { route: p.alias ?? runtime, payer } };
  }
  const pin = codexPin();
  return { ...pin, why: skipped.length ? `${skipped.join(' · ')} → ${pin.why}` : pin.why };
}

/** FLEET-CAPSULE-MIX (live): the mix.yaml row drawn for this host now (seeded by host ⊕ minute — two hosts in one tick may differ) →
 *  payers in order (mix.yaml payers · first appearance) · the brain door asked for the picked route on this host. Never throws:
 *  no mix.yaml / no row = the codex payer only. */
export function liveCapsuleDraw(acc: FleetConductorPolicy['placement']['account'], host: string): CapsuleDraw | undefined {
  const mixCfg = acc.mix;
  if (!mixCfg) return undefined;
  let order: string[] = [acc.provider];
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const m = require('../resource-facts/llm-mix.js') as typeof import('../resource-facts/llm-mix.js');
    const { policy } = m.loadMix();
    const weights = (m.MIX_USES as readonly string[]).includes(mixCfg.use) ? m.liveMixWeights(mixCfg.use as import('../resource-facts/llm-mix.js').MixUse) : null;
    if (policy && weights) {
      const members = Object.keys(weights);
      const drawn = m.mixedOrder(members, x => x, weights, `${host}:${new Date().toISOString().slice(0, 16)}`).order;
      order = [...new Set(drawn.filter(x => (weights[x] ?? 0) > 0).map(x => policy.payers[x] ?? x))];
    }
  } catch { order = [acc.provider]; }
  return {
    order,
    hostRefusal: (_payer, p) => {
      try {
        /* eslint-disable @typescript-eslint/no-require-imports */
        const live = require('../brain-door/live.js') as typeof import('../brain-door/live.js');
        /* eslint-enable @typescript-eslint/no-require-imports */
        const door = live.liveBrainDoor();
        const { policy } = door.policy();
        const c = policy && p.alias ? live.catalogCandidate(policy, p.alias) : null;
        if (!policy || !c) return null;   // no catalog route to ask about — the capsule's result reports back (brainReport)
        // the codex brain rides along as the door's fallback: a held GLM is a skip, never an «all out» card (codex is still there)
        const fallback = door.candidatesFor(mixCfg.brainRole).filter(x => x.id !== c.id);
        const choice = door.ask({ role: mixCfg.brainRole, host, candidates: [c, ...fallback] });
        if (choice.ok && choice.id === c.id) return null;
        return (choice.skipped.find(x => x.id === c.id)?.why ?? (choice.ok ? `${c.id} not chosen on ${host}` : choice.refused)).slice(0, 200);
      } catch { return null; }
    },
  };
}

/** SPOT-IMPLEMENT-ROLE (pure): the pin of a preemptible host — the provider/model the llm-accounts route picked, as the capsule's brain
 *  env · a refused pick (or a model id outside the safe charset) = no env and no codex pin (the launch still names why). */
export function preemptiblePin(pick: { verdict: string; provider: string | null; model: string | null; why: string },
  pe: { provider: string; providerEnv: string; modelEnv: string }): { account: null; why: string; env?: Record<string, string> } {
  if (pick.verdict === 'refused' || !pick.model || !/^[A-Za-z0-9._:/-]+$/.test(pick.model)) return { account: null, why: `preemptible host · ${pe.provider}: ${pick.why}` };
  return { account: null, why: `preemptible host · ${pe.provider} ${pick.model} · ${pick.why}`, env: { [pe.providerEnv]: pe.provider, [pe.modelEnv]: pick.model } };
}

/** HQ-ACP-RELAY: the `preemptible.provider` that means «brain = a session HQ holds, tools here» (WORKER-UNIFY §20). */
export const ACP_HQ_RELAY = 'acp-hq-relay';
/** What the live port knows about HQ's relay now: its URL (written by `eln brain relay serve`) and the first backend of hq_relay.order. */
export interface RelayPinFacts { readonly url: string | null; readonly backend: string | null; readonly why: string }

/** HQ-ACP-RELAY (pure): the pin of a preemptible host when the relay is the spot brain — model `hq:<backend>` ⊕ the relay URL ⊕ the
 *  fallback brain (the `fallback_provider` pick) for a refused / failed relayed turn. No relay up = the fallback pin alone (as before). */
export function relayPin(pe: FleetConductorPolicy['placement']['account']['preemptible'],
  pick: (provider: string) => { verdict: string; provider: string | null; model: string | null; why: string }, relay?: RelayPinFacts): { account: null; why: string; env?: Record<string, string> } {
  const fbProvider = pe.fallbackProvider ?? 'openrouter';
  const fb = preemptiblePin(pick(fbProvider), { ...pe, provider: fbProvider });
  if (!relay?.url || !relay.backend || !/^[a-z][a-z0-9-]{0,31}$/.test(relay.backend) || !/^https?:\/\/[A-Za-z0-9.:\[\]-]+\/?$/.test(relay.url))
    return { ...fb, why: `${fb.why} · HQ relay not used: ${relay?.why ?? 'no relay facts'}` };
  return {
    account: null,
    why: `preemptible host · brain hq:${relay.backend} via HQ relay · fallback ${fb.env ? `${fbProvider} ${fb.env[pe.modelEnv]}` : 'none'}`,
    env: {
      [pe.providerEnv]: fb.env?.[pe.providerEnv] ?? fbProvider,
      [pe.modelEnv]: `hq:${relay.backend}`,
      ELANOUS_BRAIN_RELAY_URL: relay.url,
      ...(fb.env?.[pe.modelEnv] ? { ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: fb.env[pe.modelEnv]! } : {}),
    },
  };
}

// ── place (the one placement port) ──────────────────────────────────────────────────────────────────────────────────
type ExecutionPlan = {
  run: string;
  paths: Record<HostClass, Record<string, ExecutionPath>>;
  limited: Record<HostClass, boolean>;
};

const executionPlanPath = (d: ConductorDeps): string => join(d.dir, 'execution.json');
const hostClassOf = (d: ConductorDeps, host: string): HostClass => d.ports.preemptible?.(host) ? 'spot' : 'local';
const yieldSince = (d: ConductorDeps): string => new Date(d.now.getTime() - d.policy.yield.windowMin * 60_000).toISOString();

export function nodeExecution(d: ConductorDeps): Out {
  const l = readLedger(d);
  const batches = Object.values(l.batches);
  const rates = executionYield(batches, yieldSince(d));
  const previous = readJson<ExecutionPlan | null>(executionPlanPath(d), null);
  const plan: ExecutionPlan = { run: d.runId, paths: { local: {}, spot: {} }, limited: { local: false, spot: false } };
  const kinds = new Set(Object.values(l.goals).filter(g => g.status === 'verified').map(g => g.kind));
  for (const hostClass of ['local', 'spot'] as const) {
    const silent = batches.filter(b => b.executionPath === 'mission' && b.hostClass === hostClass && b.state === 'placed'
      && minutesSince(d.now, b.lastReplyAt ?? b.at) >= d.policy.yield.noReplyMin);
    plan.limited[hostClass] = silent.length >= d.policy.yield.maxSilentMissions;
    if (plan.limited[hostClass] || previous?.limited[hostClass]) {
      event(d, { kind: 'execution-inspector', hostClass, limited: plan.limited[hostClass],
        why: 'missions past no-reply threshold', batches: silent.map(b => b.id) });
    }
    for (const kind of new Set([...kinds, ...Object.keys(rates[hostClass]), ...Object.keys(previous?.paths[hostClass] ?? {})])) {
      const prior = previous?.paths[hostClass][kind];
      const pick = preferredExecution(rates[hostClass][kind], prior, d.policy.yield);
      plan.paths[hostClass][kind] = pick.path;
      if (pick.path !== prior) event(d, { kind: 'execution-preference', hostClass, goalKind: kind, from: prior, ...pick });
    }
  }
  writeJson(executionPlanPath(d), plan);
  return { outcome: 'ok', ...plan };
}

export function nodePlace(d: ConductorDeps): Out {
  const l = readLedger(d);
  // priority first (P0 from any board before P1), then oldest, then the order the read node merged them in (ledger order)
  const prio = (g: GoalRow): number => { const i = d.policy.board.priorities.indexOf(g.priority); return i < 0 ? d.policy.board.priorities.length : i; };
  const queue = Object.values(l.goals).filter(g => g.status === 'verified').sort((a, b) => prio(a) - prio(b) || a.at.localeCompare(b.at));
  if (!queue.length) return { outcome: 'none', why: 'no verified goal' };
  const busy = new Set(Object.values(l.batches).filter(b => b.state === 'placed').map(b => b.host));
  const tried = new Set(queue.flatMap(g => g.triedHosts));
  const held = heldHosts(d, l);   // FLEET-INFRA-FAILURE-NO-ATTEMPT: never place on a host held after a host fault
  // FLEET-GATE-ROOM (12-06 msb1 load 37–42/32 cores · fleet batches starved pregate's ratchet → RED twice on #42935): a host whose
  // load per core is at/above placement.host_load_per_cpu_max takes no new batch — its room is the gates' (overflow goes to spot).
  const hot = (h: string): boolean => { const l = d.ports.loadPerCpu?.(h); return typeof l === 'number' && l >= d.policy.placement.hostLoadPerCpuMax; };
  const eligible = d.ports.hosts(d.policy.placement.purpose).filter(h => !busy.has(h) && !held.has(h));
  const free = eligible.filter(h => !hot(h));
  if (!free.length) return { outcome: 'none', why: eligible.length ? `every free host is hot (load/cpu ≥ ${d.policy.placement.hostLoadPerCpuMax}) — gate room kept` : `no free host for ${d.policy.placement.purpose}` };
  // hosts these goals were not refused on come first (a refused batch moves on). Every free host takes one batch while verified
  // goals are left (capacity follows the target — the read node already sized the queue); a launch that fails on one host moves
  // the same batch to the next free host in the same tick — one host down never ends the placement.
  const order = [...free.filter(h => !tried.has(h)), ...free.filter(h => tried.has(h))];
  let remaining = queue;
  const failed: Array<{ host: string; detail: string }> = [];
  const placed: Array<{ host: string; batch: string; goals: number }> = [];
  const plan = readJson<ExecutionPlan | null>(executionPlanPath(d), null);
  const ordinal = { local: new Map<string, number>(), spot: new Map<string, number>() };
  const count = (hostClass: HostClass, kind: string) => ordinal[hostClass].get(kind) ?? 0;
  const bump = (hostClass: HostClass, kind: string) => ordinal[hostClass].set(kind, count(hostClass, kind) + 1);
  for (const b of Object.values(l.batches)) {
    if (!b.hostClass) continue;
    for (const kind of b.explored ?? []) bump(b.hostClass, kind);
  }
  const started = Date.now();
  for (const host of order) {
    if (!remaining.length) break;
    if (Date.now() - started > d.policy.placement.placeBudgetSec * 1000) break;
    const hostClass = hostClassOf(d, host);
    const ship = hostClass === 'spot';
    const pool = ship ? remaining.filter(g => !isRepairKind(g.kind, d.policy)) : remaining;
    if (!pool.length) continue;
    const canChoose = plan?.run === d.runId && !plan.limited[hostClass] &&
      (!ship || d.policy.yield.spotMissionRelay) && d.ports.launchMission && d.ports.missionAvailable?.(host, hostClass);
    const mixed = mixBatch(pool, d.policy.placement.batchGoalsMax, g => !isRepairKind(g.kind, d.policy), d.policy);
    const goals: GoalRow[] = [];
    const explored: string[] = [];
    let executionPath: ExecutionPath = 'capsule';
    for (const g of mixed) {
      const preferred = plan?.paths[hostClass][g.kind] ?? 'capsule';
      const path = canChoose
        ? dispatchPath(preferred, count(hostClass, g.kind) + explored.filter(kind => kind === g.kind).length, d.policy.yield.explorationShare)
        : 'capsule';
      if (path === 'mission' && goals.length) break;
      goals.push(g);
      if (canChoose) explored.push(g.kind);
      executionPath = path;
      if (path === 'mission') break;
    }
    const batchId = `fc-${d.now.toISOString().replace(/[-:T]/g, '').slice(0, 12)}-${goals.length}${Object.keys(l.batches).length + failed.length}`;
    const repairHeads: Record<string, string> = {};
    for (const g of goals) {
      const pr = repairPrOf(g.id, d.policy);
      const baseline = pr && d.ports.prView?.(pr);
      if (baseline) repairHeads[g.id] = baseline.head;
    }
    const pin = executionPath === 'capsule' ? d.ports.accountPin(host) : { account: null, why: 'mission runtime' };
    const env: Record<string, string> = { ...(pin.env ?? (pin.account ? { [d.policy.placement.account.env]: pin.account } : {})), ...(ship ? d.policy.ship.env : {}) };
    const batch: BatchRow = {
      id: batchId, host, goals: goals.map(g => g.id), at: d.now.toISOString(), state: 'placed',
      account: pin.account, executionPath, hostClass, explored, goalKinds: Object.fromEntries(goals.map(g => [g.id, g.kind])),
      repairHeads, ...(ship ? { ship: true } : {}), ...(pin.brain && !ship ? { brain: pin.brain } : {}),
    };
    const reserve = () => {
      l.batches[batchId] = batch;
      for (const g of goals) { g.status = 'placed'; g.batch = batchId; g.host = host; }
    };
    let r: { ok: boolean; detail: string };
    try {
      if (executionPath === 'mission') {
        reserve();
        saveLedger(d, l); // A process loss after dispatch leaves a recoverable host and receipt locator.
        const g = goals[0]!;
        const text = ship ? shipGoalText(g.goal ?? '', d.policy) : g.goal ?? '';
        const pr = repairPrOf(g.id, d.policy);
        const hand = pr
          ? `Repair PR #${pr}. This worktree starts at its PR head. Push the changed head to the actual PR head branch yourself and verify it before reporting.

`
          : '';
        const launched = d.ports.launchMission!(host, batchId, `${hand}${text}

Submit the result line as your final mission reply.
`, hostClass, pr);
        if (launched.ok) { batch.missionId = launched.id; r = { ok: true, detail: 'mission launched' }; }
        else r = launched;
      } else {
        r = d.ports.launch(host, batchId, goals.map(g => {
          const pr = repairPrOf(g.id, d.policy);
          const text = g.goal ?? '';
          return { id: g.id, goal: ship ? shipGoalText(text, d.policy) : text, files: [], cellId: g.id, ...(pr ? { pr } : {}),
            ...(!pr && (g.attempts > 0 || g.splitTried) ? { pastFailures: g.splitTried ? Math.max(g.attempts, d.policy.placement.retryMax) : g.attempts } : {}) };
        }), env);
      }
    } catch (e) { r = { ok: false, detail: e instanceof Error ? e.message : String(e) }; }
    if (!r.ok) {
      if (executionPath === 'mission') {
        batch.state = 'refused';
        batch.finishedAt = d.now.toISOString();
        for (const kind of explored) bump(hostClass, kind);
        for (const g of goals) { g.status = 'verified'; delete g.batch; delete g.host; }
      }
      for (const g of goals) g.triedHosts = [...new Set([...g.triedHosts, host])];
      const infra = infraFailureOf(r.detail, d.policy);
      if (infra) holdHost(d, l, host, `launch: ${infra}`);
      failed.push({ host, detail: r.detail.slice(0, 300) });
      event(d, { kind: 'launch-failed', host, batch: batchId, detail: r.detail.slice(0, 300), next: order[order.indexOf(host) + 1] ?? null });
      continue;
    }
    reserve();
    for (const kind of explored) bump(hostClass, kind);
    remaining = remaining.filter(g => !goals.includes(g));
    placed.push({ host, batch: batchId, goals: goals.length });
    saveLedger(d, l);
    event(d, { kind: 'placed', host, batch: batchId, executionPath, hostClass, missionId: batch.missionId, goals: goals.map(g => g.id), boards: [...new Set(goals.map(g => g.version))], account: pin.account, pinWhy: pin.why, ...(pin.env ? { brainEnv: pin.env } : {}), ...(ship ? { ship: 'hq' } : {}),
      ...(failed.length ? { after: failed.map(f => f.host) } : {}) });
  }
  saveLedger(d, l);
  if (placed.length) return { outcome: 'placed', host: placed[0]!.host, batch: placed[0]!.batch, goals: placed.reduce((n, p) => n + p.goals, 0), batches: placed, left: remaining.length, ...(failed.length ? { failed } : {}) };
  return { outcome: 'refused', hosts: failed.map(f => f.host), why: failed.map(f => `${f.host}: ${f.detail}`).join(' · ').slice(0, 600) };
}

const isCellGoal = (d: ConductorDeps, g: GoalRow): boolean => !d.policy.board.kinds.some(k => k.kind === g.kind && k.repairsPr);

function recordOutput(l: Ledger, g: GoalRow, pr: number, head: string | null, repair: boolean): void {
  const batch = l.batches[g.batch ?? ''];
  if (!batch?.executionPath) return;
  if (repair) {
    const baseline = batch.repairHeads?.[g.id];
    if (!baseline || !head || head === baseline) return;
  }
  (batch.produced ??= {})[g.id] = repair ? `head:${pr}:${head}` : `pr:${pr}`;
}

function queuePregate(d: ConductorDeps, l: Ledger, g: GoalRow, cr: ChildResult, queued: number[]): void {
  const pr = cr.pr!;
  g.status = 'done'; g.pr = pr;
  if (l.pregates[String(pr)]) return;
  l.pregates[String(pr)] = { pr, cell: cr.cell, world: cr.world, version: g.version, state: 'queued', tried: [], requeues: 0, at: d.now.toISOString() };
  queued.push(pr);
}

// ── ship (SPOT-SHIP-VIA-HQ) ─────────────────────────────────────────────────────────────────────────────────────────
/** A goal whose capsule ran on a preemptible host (resource fact) and left a branch there (`ship.branch_lines`) → status `ship`. */
function markShip(d: ConductorDeps, g: GoalRow, host: string): boolean {
  if (d.ports.preemptible?.(host) !== true) return false;
  const branch = shipBranchOf(g.summary ?? '', d.policy);
  if (!branch) return false;
  g.status = 'ship'; g.ship = { host, branch, tries: 0 };
  return true;
}

/** Every goal waiting to be shipped: HQ fetches the branch, pushes it, opens (or finds) the draft PR → pregate queued like any capsule
 *  PR · a failure is tried again next tick, then carded (`ship.retry_max`). Returns goal → PR number or the failure. */
function shipPending(d: ConductorDeps, l: Ledger, queued: number[]): Record<string, string> {
  const out: Record<string, string> = {};
  const clock = d.ports.clock ?? Date.now;
  const start = clock();
  for (const g of Object.values(l.goals).filter(x => x.status === 'ship' && x.ship)) {
    // FLEET-SPOT-IDLE-LOST-BATCH: no new ship past ship.budget_sec (the rest ship next tick) · each ship is saved as it ends
    if ((clock() - start) / 1000 >= d.policy.ship.budgetSec) { event(d, { kind: 'ship-deferred', cell: g.id, budgetSec: d.policy.ship.budgetSec }); continue; }
    if (Object.keys(out).length) saveLedger(d, l);
    const s = g.ship!;
    const firstLine = (g.goal ?? g.title).trim().split('\n')[0]!.slice(0, 90);
    const r = d.ports.shipToHq ? d.ports.shipToHq({
      host: s.host, branch: s.branch, goalId: g.id,
      title: `${d.policy.ship.titlePrefix} ${firstLine}`,
      body: [`Shipped by the HQ fleet conductor (SPOT-SHIP-VIA-HQ): capsule goal \`${g.id}\` (${g.version} · ${g.priority}) ran on a preemptible host, which never pushes or opens a PR — HQ fetched its branch \`${s.branch}\` and opened this draft.`,
        '', `Cell: ${g.title.slice(0, 300)}`, '', `Done-when: ${g.done.slice(0, 600)}`, '', `Capsule end: ${(g.summary ?? '').slice(-300)}`,
        '', 'DRAFT — the landing train still needs its pregate.', '', '지도 갱신 메모: none'].join('\n'),
    }) : { ok: false as const, detail: 'no ship port in this world' };
    s.tries += 1; s.at = d.now.toISOString();
    if (r.ok) {
      s.pr = r.pr; s.head = r.head; delete s.why;
      const isCell = isCellGoal(d, g);
      queuePregate(d, l, g, { id: g.id, pr: r.pr, head: r.head, world: isCell ? g.world : null, cell: isCell ? g.id : null }, queued);
      recordOutput(l, g, r.pr, r.head, false);
      event(d, { kind: 'hq-shipped', cell: g.id, host: s.host, branch: s.branch, pr: r.pr, head: r.head });
      out[g.id] = `#${r.pr}`;
      continue;
    }
    s.why = r.detail.slice(0, 300);
    event(d, { kind: 'hq-ship-failed', cell: g.id, host: s.host, branch: s.branch, tries: s.tries, detail: s.why });
    if (s.tries >= d.policy.ship.retryMax) { g.status = 'card'; g.cls = 'hq-ship'; g.why = `hq-ship failed ${s.tries}× · ${s.why}`; }
    out[g.id] = `failed: ${s.why}`;
  }
  return out;
}

/** SPOT-SHIP-VIA-HQ: the goals of one batch HQ shipped to a PR (the spot hand proof reads these — done ⊕ a PR, made on HQ). */
export function shippedOf(l: Ledger, host: string, batchId: string): Array<{ id: string; state: 'done'; pr: number }> {
  return Object.values(l.goals).filter(g => g.batch === batchId && g.status === 'done' && g.ship?.host === host && typeof g.ship.pr === 'number')
    .map(g => ({ id: g.id, state: 'done' as const, pr: g.ship!.pr! }));
}

// ── harvest ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export function nodeHarvest(d: ConductorDeps): Out {
  const l = readLedger(d);
  const harvested: string[] = []; const failures: string[] = []; const refused: string[] = []; const queued: number[] = [];
  // A carded goal whose stored summary already names the PR its graph opened (harvested before graphOpenedPrOf) is a result, not a card.
  for (const g of Object.values(l.goals).filter(x => x.status === 'carded' && x.summary)) {
    const cr = graphOpenedPrOf(g.summary ?? '', g, isCellGoal(d, g));
    if (cr?.pr) { event(d, { kind: 'reharvested', cell: g.id, pr: cr.pr, from: g.cls ?? null }); queuePregate(d, l, g, cr, queued); continue; }
    // SPOT-SHIP-VIA-HQ: a carded goal from a preemptible host whose summary names a branch it left there (and never shipped) → ship it
    if (!g.ship && g.host && markShip(d, g, g.host)) event(d, { kind: 'ship-found', cell: g.id, host: g.host, branch: g.ship!.branch, from: g.cls ?? null });
  }
  let live: Set<string> | null;
  try { live = new Set(d.ports.hosts(d.policy.placement.purpose)); } catch { live = null; }   // unknown = no batch is called lost
  for (const b of Object.values(l.batches).filter(x => x.state === 'placed')) {
    // FLEET-SPOT-IDLE-LOST-BATCH: the host left the placement purpose (a reclaimed spot) long ago — the batch is gone with it; its goals
    // are placed again without an attempt (a host fault) and the host is never read again
    if (live && !live.has(b.host) && minutesSince(d.now, b.at) > d.policy.placement.lostAfterMin) {
      b.state = 'lost';
      if (b.executionPath === 'mission') b.finishedAt = d.now.toISOString();
      for (const id of b.goals) { const g = l.goals[id]; if (g && g.status === 'placed' && g.batch === b.id) infraRequeue(d, l, g, b.host, 'host gone from placement'); }
      event(d, { kind: 'batch-lost', batch: b.id, host: b.host, ageMin: Math.round(minutesSince(d.now, b.at)) });
      continue;
    }
    let text: ReturnType<ConductorPorts['readBatch']>;
    if (b.executionPath === 'mission') {
      const mission = d.ports.readMission?.(b.host, b.id, b.missionId) ?? { unreachable: 'mission status port unavailable' };
      if ('unreachable' in mission) text = mission;
      else if (mission.status === 'running') {
        b.missionId = mission.id ?? b.missionId;
        b.lastReplyAt = mission.lastReplyAt ?? b.lastReplyAt;
        delete b.silentTicks;
        if (minutesSince(d.now, b.at) < d.policy.yield.missionDeadlineMin) continue;
        if (!d.ports.cancelMission?.(b.host, b.id, b.missionId)) {
          event(d, { kind: 'mission-cancel-deferred', host: b.host, batch: b.id, missionId: b.missionId });
          continue;
        }
        event(d, { kind: 'mission-cancelled', host: b.host, batch: b.id, why: 'mission deadline exceeded' });
        text = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: b.goals[0], state: 'failed', summary: 'mission deadline exceeded' }] });
      } else {
        text = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: b.goals[0], state: mission.status, summary: mission.summary }] });
      }
    } else text = d.ports.readBatch(b.host, b.id);
    // FLEET-BATCH-LIVENESS (12-07 00:0x: msb1 batch 6122 had no process yet stayed `placed` · jzey 6125 never answered — both waited
    // for lost_after_min 180): a host that does not answer placement.unreachable_ticks harvest ticks in a row loses the batch now
    if (text !== null && typeof text === 'object' && 'unreachable' in text) {
      b.silentTicks = (b.silentTicks ?? 0) + 1;
      if (b.silentTicks < d.policy.placement.unreachableTicks) continue;
      if (b.executionPath === 'mission') {
        if (b.silentTicks === d.policy.placement.unreachableTicks) {
          event(d, { kind: 'mission-unreachable', batch: b.id, host: b.host, why: text.unreachable.slice(0, 160) });
        }
        continue; // Keep its slot while the host is eligible and the hand may still be working.
      }
      b.state = 'lost';
      for (const id of b.goals) { const g = l.goals[id]; if (g && g.status === 'placed' && g.batch === b.id) infraRequeue(d, l, g, b.host, `host silent ${b.silentTicks} ticks`); }
      event(d, { kind: 'batch-lost', batch: b.id, host: b.host, ageMin: Math.round(minutesSince(d.now, b.at)), why: `unreachable ${b.silentTicks} ticks · ${text.unreachable.slice(0, 160)}` });
      continue;
    }
    if (b.silentTicks) delete b.silentTicks;
    if (text === null) continue;   // still running
    const died = typeof text === 'object' ? (text as { died: string }).died : null;
    if (died === null && !(text as string).trim()) continue;
    // a batch that died before it ran holds its host forever unless it is released: nothing ran → the next host
    const out = died !== null ? { slots: 0, envelopes: [] } : parseBatchOut(text as string);
    if (died !== null) event(d, { kind: 'batch-died', batch: b.id, host: b.host, detail: died.slice(0, 300) });
    if (!out) {
      b.state = 'unreadable';
      for (const id of b.goals) { const g = l.goals[id]; if (g) { g.status = 'card'; g.why = `batch ${b.id} output unreadable`; } }
      event(d, { kind: 'batch-unreadable', batch: b.id, host: b.host });
      continue;
    }
    if (out.slots === 0) {   // the host had no slot — nothing ran: place the same goals again on the next host
      b.state = 'refused'; refused.push(b.id);
      // FLEET-INFRA-FAILURE-NO-ATTEMPT · FLEET-SPOT-IDLE-LOST-BATCH: a host with no slot is the host's state, never the goal's — no
      // attempt is spent (12-06 mbp refused 4 batches in 2 h at load 0.8/core, each one burning an attempt of 6 goals) and the host
      // leaves placement for infra_failure.host_cooldown_min, so the next tick places on a host with room
      const infra = (died !== null ? infraFailureOf(died, d.policy) : null) ?? 'no slots';
      for (const id of b.goals) {
        const g = l.goals[id]; if (!g) continue;
        infraRequeue(d, l, g, b.host, infra);
      }
      event(d, { kind: 'batch-refused', batch: b.id, host: b.host });
      continue;
    }
    b.state = 'harvested'; b.finishedAt = d.now.toISOString(); harvested.push(b.id);
    const seen = new Set<string>();
    for (const e of out.envelopes) {
      const g = l.goals[e.id];
      if (!g || g.batch !== b.id || !b.goals.includes(e.id) || seen.has(e.id)) continue;
      seen.add(e.id);
      g.summary = e.summary.slice(-600);
      const cr = b.executionPath === 'mission'
        ? childResultOf(e.summary.trim().split('\n').at(-1)?.match(/^CHILD_RESULT .*/)?.[0] ?? '')
        : childResultOf(e.summary) ?? graphOpenedPrOf(e.summary, g, isCellGoal(d, g));
      const repairPr = repairPrOf(g.id, d.policy);
      if (e.state === 'done' && cr?.pr && (b.executionPath !== 'mission' || cr.id === g.id)) {
        const needsView = b.executionPath === 'mission' || !!repairPr;
        const actual = needsView ? d.ports.prView?.(cr.pr) : null;
        const matchesHead = !!actual && !!cr.head && /^[a-f0-9]{7,40}$/i.test(cr.head) && actual.head.startsWith(cr.head);
        const validRepair = !repairPr || (repairPr === cr.pr && !!b.repairHeads?.[g.id] && actual?.head !== b.repairHeads[g.id]);
        if (b.executionPath !== 'mission' || (actual?.state === 'OPEN' && matchesHead && validRepair)) {
          if (validRepair && (!repairPr || !!actual && (!cr.head || matchesHead))) {
            recordOutput(l, g, cr.pr, actual?.head ?? cr.head, !!repairPr);
          }
          const existing = l.pregates[String(cr.pr)];
          if (repairPr && validRepair && actual?.head && existing && existing.head !== actual.head &&
            (existing.state === 'red' || existing.state === 'error' || existing.state === 'handled')) {
            delete l.pregates[String(cr.pr)];
          }
          queuePregate(d, l, g, cr, queued);
          continue;
        }
        g.summary = `mission PR/head could not be verified: ${g.summary}`;
      }
      // SPOT-SHIP-VIA-HQ: no PR from a preemptible host is the contract there — its branch is shipped by HQ below
      if (markShip(d, g, b.host)) { event(d, { kind: 'ship-found', cell: g.id, host: b.host, branch: g.ship!.branch, state: e.state }); continue; }
      if (!g.failureHistory) { g.failureHistory = []; g.failureHistoryComplete = g.attempts === 0; }
      g.failureHistory.push(g.summary);
      g.status = 'autopsy'; failures.push(g.id);
    }
    for (const id of b.goals) {
      const g = l.goals[id];
      if (seen.has(id) || !g || g.batch !== b.id || g.status !== 'placed') continue;
      g.summary = 'batch finished without an envelope for this goal';
      g.status = 'autopsy';
      failures.push(id);
    }
    // FLEET-CAPSULE-MIX: every capsule on a mix-drawn brain tells the host's brain door how it went (the door classifies the error —
    // a task that failed on its own merits holds nothing · a missing key holds that brain on that host)
    if (b.brain && d.ports.brainReport) for (const e of out.envelopes) {
      try { d.ports.brainReport(b.host, b.brain, e.state === 'done' ? { ok: true } : { ok: false, error: e.summary.slice(-300) }); } catch { /* the report never blocks harvest */ }
    }
    event(d, { kind: 'batch-harvested', batch: b.id, host: b.host, envelopes: out.envelopes.length });
  }
  saveLedger(d, l);   // FLEET-SPOT-IDLE-LOST-BATCH: what was harvested is kept even if a ship below outruns the node's bound
  const shipped = shipPending(d, l, queued);
  saveLedger(d, l);
  const out = { harvested, refused, failures, queued, ...(Object.keys(shipped).length ? { shipped } : {}) };
  return failures.length ? { outcome: 'failures', ...out } : harvested.length || refused.length ? { outcome: 'ok', ...out } : { outcome: 'none', ...out };
}

// ── autopsy ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export function nodeAutopsy(d: ConductorDeps): Out {
  const l = readLedger(d);
  const decided: Record<string, string> = {};
  for (const g of Object.values(l.goals).filter(x => x.status === 'autopsy')) {
    // FLEET-INFRA-FAILURE-NO-ATTEMPT: a host fault first — never an attempt, never an autopsy class
    const infra = infraFailureOf(g.summary ?? '', d.policy);
    if (infra) { decided[g.id] = `infra→${infraRequeue(d, l, g, g.host ?? null, infra)}`; continue; }
    const c = classifyEnvelope(g.summary ?? '', d.policy);
    g.cls = c.cls;
    if (c.organ) event(d, { kind: 'organ-evidence', organ: c.organ, cell: g.id, cls: c.cls, summary: (g.summary ?? '').slice(-200) });
    if (c.action === 'repair' && c.pr && handToRepair(d, l, g, c.pr, c.cls)) { decided[g.id] = `${c.cls}→repair #${c.pr}`; continue; }
    // FLEET-DECOMPOSE-FLEET-FAILURES: the child's own «needs-decompose» verdict → the split placement now (never the same goal again)
    if (d.policy.autopsy.splitNow.includes(c.cls) && splitsWhenSpent(d, g, c.cls)) { decided[g.id] = `${c.cls}→split`; continue; }
    if (c.action === 'retry' && g.attempts < d.policy.placement.retryMax) { g.attempts += 1; g.status = 'verified'; }
    else if (splitsWhenSpent(d, g, c.cls)) { decided[g.id] = `${c.cls}→split`; continue; }
    else if (c.action === 'retry' || c.action === 'human' || c.action === 'repair') { g.status = 'card'; g.why = `${c.cls}${c.action === 'retry' ? ' · retries spent' : ''}`; }
    else g.status = 'failed';   // organ (the row above is the evidence) · next (take the next goal)
    decided[g.id] = `${c.cls}→${g.status}`;
  }
  saveLedger(d, l);
  return { outcome: 'ok', decided };
}

// ── cards (human) ───────────────────────────────────────────────────────────────────────────────────────────────────
export function nodeCards(d: ConductorDeps): Out {
  const l = readLedger(d);
  const sent: string[] = [];
  for (const g of Object.values(l.goals).filter(x => x.status === 'card')) {
    const body = `[FLEET-CONDUCTOR] ${g.route === 'goal' ? 'needs a person' : g.route} · ${g.id} (${g.version} · ${g.priority}) — ${g.why}${g.title ? ` · ${g.title.slice(0, 140)}` : ''}`;
    d.ports.mail(`fleet-card:${g.id}:${g.attempts}`, d.policy.cards.from, d.policy.cards.to, body);
    g.status = 'carded'; sent.push(g.id);
  }
  saveLedger(d, l);
  return { outcome: 'ok', cards: sent };
}

// ── pregate ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export function nodePregate(d: ConductorDeps): Out {
  const l = readLedger(d);
  const rows = Object.values(l.pregates);
  const finished: Record<string, string> = {};
  for (const r of rows.filter(x => x.state === 'running')) {
    const polled = d.ports.pregatePoll(r.pr);
    // no result past the pregate's own timeout = the run died without one (host reboot) → as a timeout
    const res = polled ?? (minutesSince(d.now, r.startedAt) * 60 > d.policy.pregate.timeoutSec ? { rc: d.policy.pregate.timeoutExit, lastLine: 'no result (lost)' } : null);
    if (!res) continue;
    const v = pregateVerdict(res.rc, res.lastLine, d.policy);
    r.why = v.why; r.head = v.head ?? r.head ?? null;
    if (v.verdict === 'pass') r.state = 'pass';
    else if (v.verdict === 'merged') r.state = 'merged';   // FLEET-PREGATE-MERGED-IS-DONE: the pass node writes the evidence, never a requeue
    else if (v.verdict === 'closed') r.state = 'closed';
    else if (v.verdict === 'red') r.state = 'red';
    else if ((v.verdict === 'timeout' || v.verdict === 'requeue') && r.requeues < d.policy.pregate.requeueMax) { r.state = 'queued'; r.requeues += 1; }
    else r.state = 'error';
    finished[String(r.pr)] = `${v.verdict}→${r.state}`;
    event(d, { kind: 'pregate-done', pr: r.pr, host: r.host, rc: res.rc, verdict: v.verdict, state: r.state });
  }
  const running: Record<string, number> = {};
  for (const r of rows.filter(x => x.state === 'running' && x.host)) running[r.host!] = (running[r.host!] ?? 0) + 1;
  const eligible = d.ports.hosts(d.policy.pregate.purpose);
  const started: Record<string, string> = {};
  for (const r of rows.filter(x => x.state === 'queued').sort((a, b) => a.pr - b.pr)) {
    if (eligible.length && eligible.every(h => r.tried.includes(h))) r.tried = [];   // every gate host tried once → start the round again
    const host = nextPregateHost(eligible, r.tried, running, d.policy);
    if (!host) continue;
    const s = d.ports.pregateStart(r.pr, host);
    r.tried = [...r.tried, host];
    if (!s.ok) { event(d, { kind: 'pregate-start-failed', pr: r.pr, host, detail: s.detail.slice(0, 200) }); continue; }
    r.state = 'running'; r.host = host; r.startedAt = d.now.toISOString();
    running[host] = (running[host] ?? 0) + 1;
    started[String(r.pr)] = host;
  }
  saveLedger(d, l);
  return { outcome: 'ok', finished, started };
}

// ── pass (subgraph-shaped per-PR handling: view → ready → evidence) ─────────────────────────────────────────────────
export async function nodePass(d: ConductorDeps): Promise<Out> {
  const l = readLedger(d);
  const ready: Array<{ pr: number; head: string; host: string | null; cell: string | null; evidence: boolean; readied: boolean }> = [];
  const skipped: Record<string, string> = {};
  const boards = new Map<string, BoardItem[] | null>();
  const readBoard = async (v: string): Promise<BoardItem[] | null> => {
    try { const r = await d.ports.boardList(v); if (Array.isArray(r)) return r; event(d, { kind: 'board-unreadable', versions: [v], errors: { [v]: r.error.slice(0, 300) } }); }
    catch (e) { event(d, { kind: 'board-unreadable', versions: [v], errors: { [v]: String(e).slice(0, 300) } }); }
    return null;
  };
  const evidenceFor = async (r: PregateRow): Promise<boolean> => {
    if (!(r.cell && r.world && r.version)) return false;
    if (!boards.has(r.version)) boards.set(r.version, await readBoard(r.version));
    const item = boards.get(r.version)?.find(x => x.id === r.cell);
    const next = item ? evidenceDone(item.doneCriterion ?? '', r.cell, r.world, r.pr, d.policy) : null;
    if (item && next === null) return true;   // the board already names it
    return next !== null && d.ports.boardSet(r.cell, r.version, next);
  };
  const merged: number[] = [];
  for (const r of Object.values(l.pregates).filter(x => x.state === 'pass' || x.state === 'merged')) {
    // FLEET-PREGATE-MERGED-IS-DONE: a merged PR is done — the cell's evidence line, no ready, no requeue
    const view = r.state === 'merged' ? null : d.ports.prView(r.pr);
    if (r.state === 'merged' || (view && d.policy.pregate.doneStates.includes(view.state))) {
      const evidence = await evidenceFor(r);
      r.state = 'handled'; r.why = 'merged'; merged.push(r.pr);
      event(d, { kind: 'merged-done', pr: r.pr, cell: r.cell, evidence });
      continue;
    }
    if (!view) { skipped[String(r.pr)] = 'pr view failed — next tick'; continue; }
    if (view.state !== 'OPEN') { r.state = 'closed'; skipped[String(r.pr)] = view.state; continue; }
    if (!r.head || view.head !== r.head) {   // the PASS judged another head — pregate the new head, never ready
      skipped[String(r.pr)] = `head moved ${String(r.head).slice(0, 10)}→${view.head.slice(0, 10)}`;
      event(d, { kind: 'head-moved', pr: r.pr, passHead: r.head, head: view.head });
      r.state = 'queued'; r.tried = []; r.head = null;
      continue;
    }
    const readied = view.isDraft ? d.ports.prReady(r.pr) : false;
    if (view.isDraft && !readied) { skipped[String(r.pr)] = 'gh pr ready failed — next tick'; continue; }
    const evidence = await evidenceFor(r);
    r.state = 'handled';
    ready.push({ pr: r.pr, head: view.head, host: r.host ?? null, cell: r.cell, evidence, readied });
    event(d, { kind: 'pass-handled', pr: r.pr, head: view.head, readied, evidence });
  }
  saveLedger(d, l);
  writeJson(join(d.dir, 'ready.json'), { at: d.now.toISOString(), run: d.runId, ready });
  return { outcome: ready.length ? 'ready' : 'none', ready: ready.map(x => x.pr), skipped, ...(merged.length ? { merged } : {}) };
}

// ── notify ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export function nodeNotify(d: ConductorDeps): Out {
  const r = readJson<{ run?: string; ready?: Array<{ pr: number; head: string; host: string | null; cell: string | null; evidence: boolean }> }>(join(d.dir, 'ready.json'), {});
  if (r.run !== d.runId) return { outcome: 'ok', posted: [] };
  const posted: number[] = [];
  for (const x of r.ready ?? []) {
    const body = `[FLEET-CONDUCTOR] PR #${x.pr} ready at head ${x.head.slice(0, 12)} — light pregate PASS${x.host ? ` on ${x.host}` : ''}${x.cell ? ` · cell ${x.cell}${x.evidence ? ' evidence command on the board' : ''}` : ''}`;
    if (d.ports.mail(`fleet-ready:${x.pr}:${x.head.slice(0, 12)}`, d.policy.notify.from, d.policy.notify.to, body)) posted.push(x.pr);
  }
  return { outcome: 'ok', posted };
}

// ── report ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export function nodeReport(d: ConductorDeps): Out {
  const l = readLedger(d);
  const count = (xs: ReadonlyArray<{ readonly state?: string; readonly status?: string }>): Record<string, number> => {
    const c: Record<string, number> = {};
    for (const x of xs) { const k = x.status ?? x.state ?? '?'; c[k] = (c[k] ?? 0) + 1; }
    return c;
  };
  const line = { ts: d.now.toISOString(), run: d.runId, goals: count(Object.values(l.goals)), batches: count(Object.values(l.batches)), pregates: count(Object.values(l.pregates)) };
  writeJson(join(d.dir, 'last.json'), line);
  // FLEET-YIELD-KPI: the funnel → the owner's agent home (its agent.yaml kpis read it · a write failure never fails the report)
  try {
    const evText = existsSync(join(d.dir, 'events.jsonl')) ? readFileSync(join(d.dir, 'events.jsonl'), 'utf8') : '';
    const events = evText.split('\n').flatMap(x => { try { return x.trim() ? [JSON.parse(x) as { ts?: string; kind?: string; batch?: string; envelopes?: number }] : []; } catch { return []; } });
    writeJson(join(dirname(d.dir), d.policy.yield.home, d.policy.yield.file), {
      ...fleetYield({ events, batches: l.batches, goals: l.goals, pregates: Object.values(l.pregates) }, d.policy, d.now),
      by_execution: executionYield(Object.values(l.batches), yieldSince(d)),
    });
  } catch { /* the KPI stays at its last value — unmeasured past its age */ }
  const held = readJson<{ run?: string } | null>(lockPath(d), null);
  if (held?.run === d.runId) rmSync(lockPath(d), { force: true });
  return { outcome: 'ok', ...line };
}

export async function runConductorNode(command: string, d: ConductorDeps): Promise<Out> {
  switch (command) {
    case 'read': return nodeRead(d);
    case 'route': return nodeRoute(d);
    case 'write': return nodeWrite(d);
    case 'verify': return nodeVerify(d);
    case 'execution': return nodeExecution(d);
    case 'place': return nodePlace(d);
    case 'harvest': return nodeHarvest(d);
    case 'autopsy': return nodeAutopsy(d);
    case 'cards': return nodeCards(d);
    case 'pregate': return nodePregate(d);
    case 'pass': return nodePass(d);
    case 'notify': return nodeNotify(d);
    case 'report': return nodeReport(d);
    case 'revive-infra': return reviveInfraCarded(d);   // one-shot (not a graph node)
    default: return { outcome: 'error', error: `unknown fleet-conductor node: ${command}` };
  }
}

/** Walk the graph YAML's own edges in process (sims): entry → node (recipe cmd:fleet-conductor-<command>) → outcome edge →
 *  … → a terminal. Returns the path. The trigger registry runs the same file through the graph runner in live. */
export async function walkConductorGraph(d: ConductorDeps, graphPath = fleetConductorGraphPath()): Promise<{ path: string[]; outcomes: string[]; terminal: string }> {
  const g = parseYaml(readFileSync(graphPath, 'utf8')) as { entry_node: string; terminal_nodes: string[];
    nodes: Array<{ node_id: string; recipe?: string; max_visits: number }>; edges: Array<{ from: string; map: Record<string, string> }> };
  const path: string[] = []; const outcomes: string[] = []; const visits: Record<string, number> = {};
  let cur = g.entry_node;
  while (!g.terminal_nodes.includes(cur)) {
    const node = g.nodes.find(n => n.node_id === cur);
    if (!node) throw new Error(`fleet-conductor graph: no node ${cur}`);
    visits[cur] = (visits[cur] ?? 0) + 1;
    if (visits[cur]! > node.max_visits) throw new Error(`fleet-conductor graph: ${cur} over max_visits`);
    const cmd = /^cmd:fleet-conductor-([a-z]+)$/.exec(node.recipe ?? '')?.[1];
    if (!cmd) throw new Error(`fleet-conductor graph: ${cur} has no fleet-conductor recipe`);
    let out: Out;
    try { out = await runConductorNode(cmd, d); } catch (e) { out = { outcome: 'error', error: String(e) }; }
    path.push(cur); outcomes.push(out.outcome);
    const next = g.edges.find(e => e.from === cur)?.map[out.outcome];
    if (!next) throw new Error(`fleet-conductor graph: ${cur} outcome ${out.outcome} has no edge`);
    cur = next;
  }
  return { path, outcomes, terminal: cur };
}

// ── live wiring (graph runner `cmd:` recipe) ───────────────────────────────────────────────────────────────────────
interface NodeContext { runId?: string; input?: { vars?: { stateRoot?: string; seatState?: string } } }
const SAFE = /^[A-Za-z0-9._-]+$/;
/** an env value on the remote command line — SAFE ⊕ `/` `:` (a model id such as `google/gemini-4-hydrogen`) · never a quote or space */
const ENV_VALUE = /^[A-Za-z0-9._:/-]+$/;
const DIED = 'FLEET_BATCH_DIED';
const lastLineOf = (t: string): string => t.trim().split('\n').filter(Boolean).at(-1) ?? '';

/** SPOT-SHIP-VIA-HQ live port: `git fetch <host>:<fleet checkout> +refs/heads/<branch>:<fetch_ref_prefix><goal>` over ssh (HQ's own ssh
 *  alias · BatchMode) → `git push <remote> <head>:refs/heads/<branch>` (never forced · a non-fast-forward is a failure, not an
 *  overwrite) → the open PR of that branch, else `gh pr create --draft` — all with HQ's own git remote and gh (the gh door). */
export function liveShipToHq(input: { host: string; branch: string; goalId: string; title: string; body: string }, policy: FleetConductorPolicy, cwd: string):
  { ok: true; pr: number; head: string } | { ok: false; detail: string } {
  const sh = policy.ship;
  if (!SAFE.test(input.host) || !SAFE.test(input.goalId) || !/^[A-Za-z0-9._/-]+$/.test(input.branch) || input.branch.includes('..')) return { ok: false, detail: 'unsafe host, goal or branch' };
  const git = (args: string[], env: Record<string, string> = {}) => spawnSync('git', args, { cwd, encoding: 'utf8', timeout: sh.timeoutSec * 1000, env: { ...process.env, ...env } });
  const why = (step: string, r: ReturnType<typeof git>): string => `${step}: ${String(r.stderr || r.error || `exit ${r.status}${r.signal ? ` signal ${r.signal}` : ''}`).trim().split('\n').slice(-2).join(' ').slice(0, 240)}`;
  const ref = `${sh.fetchRefPrefix}${input.goalId}`;
  const repo = policy.placement.remoteRepo.replace(/^~\//, '');
  const f = git(['fetch', '-q', `${input.host}:${repo}`, `+refs/heads/${input.branch}:${ref}`], { GIT_SSH_COMMAND: sh.gitSsh });
  if (f.status !== 0) return { ok: false, detail: why('fetch', f) };
  const head = String(git(['rev-parse', '--verify', `${ref}^{commit}`]).stdout ?? '').trim();
  if (!/^[0-9a-f]{40}$/.test(head)) return { ok: false, detail: `fetch: ${ref} is not a commit` };
  const p = git(['push', '-q', sh.remote, `${head}:refs/heads/${input.branch}`]);
  if (p.status !== 0) return { ok: false, detail: why('push', p) };
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { runGhCliWithResult } = require('../../git-fs/gh-cli.js') as typeof import('../../git-fs/gh-cli.js');
  const open = runGhCliWithResult(['pr', 'list', '--head', input.branch, '--state', 'open', '--json', 'number', '--limit', '1'], { cwd });
  if (open.ok) {
    try { const rows = JSON.parse(open.stdout.toString('utf8')) as Array<{ number: number }>; if (rows[0]?.number) return { ok: true, pr: rows[0].number, head }; } catch { /* create below */ }
  }
  const made = runGhCliWithResult(['pr', 'create', '--draft', '--base', sh.base, '--head', input.branch, '--title', input.title, '--body', input.body,
    ...sh.labels.flatMap(x => ['--label', x])], { cwd });
  // «a pull request for branch … already exists: <url>» (a snapshot that had not seen it yet) is that PR, not a failure
  const text = `${made.stdout.toString('utf8')}\n${made.stderr?.toString('utf8') ?? ''}`;
  const url = /\/pull\/(\d+)/.exec(text);
  if (!url || !(made.ok || /already exists/.test(text))) return { ok: false, detail: `pr create: ${text.trim().slice(0, 240)}` };
  return { ok: true, pr: Number(url[1]), head };
}

export function liveDeps(ctx: NodeContext): ConductorDeps {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { seatStateRoot } = require('../../seat/seat-identity.js') as typeof import('../../seat/seat-identity.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { effectiveInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
  const seatState = ctx.input?.vars?.seatState ?? process.env.ELANOUS_SEAT_STATE ?? seatStateRoot();
  const stateRoot = ctx.input?.vars?.stateRoot ?? process.env.ELANOUS_STATE_DIR ?? effectiveInstanceRoot();
  const policy = loadFleetConductorPolicy();
  const dir = join(stateRoot, 'loop-agents', 'fleet-conductor');
  const at = (t: string): string => t.replace('{seatState}', seatState);
  const pl = policy.placement;
  const remote = (host: string, cmd: string, timeoutSec: number) => spawnSync(pl.sshArgv[0]!, [...pl.sshArgv.slice(1), host, cmd], { encoding: 'utf8', maxBuffer: policy.placement.spawnMaxBufferBytes, timeout: timeoutSec * 1000 });
  const missionPath = (batchId: string) => remoteHomePath(`${pl.remoteWork}/${batchId}`);
  const missionPathEnv = 'export PATH="$HOME/.local/share/elanous/bin:$HOME/.bun/bin:$PATH"';
  const missionIdValid = (id: string | undefined): id is string => !!id && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);
  const spotRelayFacts = () => {
    const relay = require('../../llm/brain-relay/serve-facts.js') as typeof import('../../llm/brain-relay/serve-facts.js');
    return relay.liveRelayPinFacts();
  };
  const pgDir = join(dir, 'pregate');
  const ports: ConductorPorts = {
    boards: (lookahead) => {
      try { return fleetBoards(lookahead); } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
    },
    throughput: () => {
      // the hourly land target (throughput-targets.yaml · an open OP phase wins) ⊕ the throughput controller's last measured row
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { liveThroughputTargets } = require('../stage-slots/live.js') as typeof import('../stage-slots/live.js');
      let target: number | null = null;
      try { target = liveThroughputTargets().landsPerHour; } catch { target = null; }
      // FLEET-YIELD-CAPACITY: lands = git main first-parent «(#N)» in the last hour (the same reading as `eln fed kpi` · #42751) —
      // null only when git cannot answer; then the throughput controller's last row (if fresh)
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const kpi = require('../../fed-state/kpi.js') as typeof import('../../fed-state/kpi.js');
      const now = new Date();
      let lands: number | null = null;
      try { lands = kpi.gitLandCount(new Date(now.getTime() - 3_600_000), now); } catch { lands = null; }
      if (lands !== null) return { lands, target };
      try {
        const rows = readFileSync(join(stateRoot, 'loops', 'throughput-controller.jsonl'), 'utf8').trim().split('\n');
        const last = JSON.parse(rows.at(-1) ?? '{}') as { at?: string; lands?: unknown };
        if (typeof last.lands === 'number' && last.at && minutesSince(new Date(), last.at) <= policy.board.throughputFreshMin) lands = last.lands;
      } catch { lands = null; }
      return { lands, target };
    },
    capacityAskRead: () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const kc = require('../../res-graphs/kpi-capacity.js') as typeof import('../../res-graphs/kpi-capacity.js');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { resRoot } = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
      return kc.readSpotAsk(resRoot(seatState), new Date());
    },
    capacityAskWrite: (ask) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const kc = require('../../res-graphs/kpi-capacity.js') as typeof import('../../res-graphs/kpi-capacity.js');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { resRoot } = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
      writeJson(kc.spotAskPath(resRoot(seatState)), { at: new Date().toISOString(), ...ask, by: 'DSP' });
      return true;
    },
    boardList: async (version) => {
      // the same reader `eln release checklist list` uses (the nexus board when this process is pointed at one, else the local
      // store) — in process: a child CLI's stdout (4 MB board JSON on 12-04) overflowed spawnSync's 1 MB buffer (ENOBUFS).
      try {
        const [{ readRemoteChecklist }, { listChecklist }] = await Promise.all([import('../../cli/release-checklist-remote.js'), import('../../release-loop/checklist.js')]);
        const snap = await readRemoteChecklist(version) ?? listChecklist(version);
        return Array.isArray(snap.items) ? snap.items as BoardItem[] : { error: `board ${version}: no items` };
      } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
    },
    boardSet: (cell, version, done) => {
      const [bin, ...args] = policy.board.setArgv;
      const r = spawnSync(bin!, [...args, cell, '--version', version, '--done', done], { encoding: 'utf8', maxBuffer: policy.placement.spawnMaxBufferBytes, timeout: policy.board.timeoutSec * 1000, env: { ...process.env, ...policy.board.env } });
      return r.status === 0;
    },
    brain: async (prompt) => {
      const { streamAuthoringLlm } = await import('../authoring-llm/index.js');
      const role = policy.write.role as Parameters<typeof streamAuthoringLlm>[0];
      try { return await streamAuthoringLlm(role, [{ role: 'user', content: prompt }], () => undefined, { usagePhase: 'fleet-conductor-goal', usageSite: 'fleet-conductor-goal' } as Parameters<typeof streamAuthoringLlm>[3]); } catch { return null; }
    },
    hosts: (purpose) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      return rf.isRoutePurpose(purpose) ? rf.hostsFor(purpose) : [];
    },
    loadPerCpu: (host) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      const f = rf.resourceFacts().hosts.find(h => h.host === host);
      return f && typeof f.load1 === 'number' && f.ncpu ? f.load1 / f.ncpu : null;
    },
    accountPin: (host) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { livePick } = require('../resource-facts/llm-pick.js') as typeof import('../resource-facts/llm-pick.js');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      const use = pl.account.use as Parameters<typeof livePick>[0]['use'];
      // SPOT-IMPLEMENT-ROLE: the resource fact says whether the host is disposable (the guardian's spot row) — never its name
      const preemptible = rf.resourceFacts().hosts.some(h => h.host === host && h.preemptible === true);
      // HQ-ACP-RELAY: the relay's URL and first backend are read only when a preemptible host asks for the relay brain
      const relay = preemptible && pl.account.preemptible.provider === ACP_HQ_RELAY
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        ? (require('../../llm/brain-relay/serve-facts.js') as typeof import('../../llm/brain-relay/serve-facts.js')).liveRelayPinFacts()
        : undefined;
      return accountPinFor(preemptible, pl.account, (provider) => livePick({ use, provider, host }), preemptible ? undefined : liveCapsuleDraw(pl.account, host), relay);
    },
    brainReport: (host, brain, result) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const live = require('../brain-door/live.js') as typeof import('../brain-door/live.js');
      live.liveBrainDoor().report({ host, candidate: { id: brain.route, provider: brain.payer }, result, consumer: 'fleet-capsule' });
    },
    missionAvailable: (host, hostClass) => {
      if (!SAFE.test(host)) return false;
      if (hostClass === 'spot' && (!policy.yield.spotMissionRelay || !spotRelayFacts().url)) return false;
      const probe = hostClass === 'spot'
        ? 'eln mission run --help | grep -q acp-hq-relay'
        : 'command -v eln >/dev/null && command -v codex >/dev/null';
      return remote(host, `${missionPathEnv}
${probe}`, pl.readTimeoutSec).status === 0;
    },
    launchMission: (host, batchId, goal, hostClass, repairPr) => {
      if (!SAFE.test(host) || !SAFE.test(batchId)) return { ok: false, detail: 'unsafe host or batch id' };
      const relayUrl = hostClass === 'spot' ? spotRelayFacts().url : null;
      if (hostClass === 'spot' && (!policy.yield.spotMissionRelay || !relayUrl)) return { ok: false, detail: 'spot mission relay unavailable' };
      const work = missionPath(batchId);
      const local = join(dir, 'batches', `${batchId}.prompt.txt`);
      mkdirSync(dirname(local), { recursive: true });
      writeFileSync(local, goal);
      const mk = remote(host, `mkdir -p ${work}`, pl.readTimeoutSec);
      if (mk.status !== 0) return { ok: false, detail: 'mission work directory unavailable' };
      const target = `${host}:${pl.remoteWork.replace(/^~\//, '')}/${batchId}/prompt.txt`;
      const cp = spawnSync(pl.scpArgv[0]!, [...pl.scpArgv.slice(1), local, target], { encoding: 'utf8', timeout: pl.readTimeoutSec * 1000 });
      if (cp.status !== 0) return { ok: false, detail: 'mission prompt upload failed' };
      const base = repairPr ? 'FETCH_HEAD' : 'origin/main';
      const fetchRepair = repairPr ? `git fetch -q origin pull/${repairPr}/head || exit 1` : ':';
      const agent = relayUrl ? ACP_HQ_RELAY : 'codex';
      const launch = [
        missionPathEnv,
        `w=${work}`,
        fleetCheckoutScript(policy),
        fetchRepair,
        `git worktree add -q --detach "$w/tree" ${base} || exit 1`,
        'cd "$w/tree" || exit 1',
        '[ ! -e "$w/cancel" ] || exit 1',
        `${relayUrl ? `ELANOUS_BRAIN_RELAY_URL=${shellQuote(relayUrl)} ` : ''}eln mission run --agent ${agent} --prompt-file "$w/prompt.txt" --out "$w/result.md" --json > "$w/receipt.tmp" || exit 1`,
        'mv "$w/receipt.tmp" "$w/receipt.json"',
      ].join('\n');
      const body = `(sh -c ${shellQuote(launch)} || touch ${work}/failed) > ${work}/launch.log 2>&1`;
      const script = `if mkdir ${work}/starting 2>/dev/null; then nohup sh -c ${shellQuote(body)} </dev/null >/dev/null 2>&1 & echo $! > ${work}/launch.pid; fi`;
      const result = remote(host, script, pl.readTimeoutSec);
      // A disconnected SSH may have started the worker. Let harvest recover the receipt.
      if (result.status === 0 || result.status === 255 || result.error) return { ok: true };
      return { ok: false, detail: 'mission startup shell failed' };
    },
    readMission: (host, batchId, missionId) => {
      if (!SAFE.test(host) || !SAFE.test(batchId)) return { unreachable: 'invalid mission locator' };
      const work = missionPath(batchId);
      const read = (cmd: string) => remote(host, `${missionPathEnv}
${cmd}`, pl.readTimeoutSec);
      try {
        if (!missionIdValid(missionId)) {
          const receipt = read(`if [ -s ${work}/receipt.json ]; then cat ${work}/receipt.json; elif [ -e ${work}/failed ]; then echo failed; elif [ -s ${work}/launch.pid ]; then
            pid=$(cat ${work}/launch.pid)
            case "$pid" in *[!0-9]*|'') ;; *) kill -0 "$pid" 2>/dev/null || { if [ -s ${work}/receipt.json ]; then cat ${work}/receipt.json; else echo failed; fi; } ;; esac
          fi`);
          if (receipt.status !== 0) return { unreachable: 'could not read mission receipt' };
          const raw = String(receipt.stdout).trim();
          if (raw === 'failed') return { status: 'failed', summary: 'mission startup failed before receipt' };
          if (!raw) return { status: 'running' };
          missionId = JSON.parse(raw).missionId;
          if (!missionIdValid(missionId)) return { status: 'failed', summary: 'invalid mission receipt' };
        }
        const result = read(`eln mission status ${missionId} --json`);
        if (result.status !== 0) return { unreachable: 'could not read mission status' };
        const status = JSON.parse(String(result.stdout)) as {
          status?: string; result?: string; body?: string; doneReceived?: boolean; replies?: Array<{ createdAt?: string; done?: boolean; text?: string }>;
        };
        if (status.status === 'running') return { status: 'running', id: missionId, lastReplyAt: status.replies?.at(-1)?.createdAt };
        const reply = status.replies?.find(event => event.done)?.text;
        if (status.status === 'done' && status.doneReceived && reply) return { status: 'done', summary: reply };
        return { status: 'failed', summary: status.body ?? 'mission ended without a verified final reply' };
      } catch {
        return { unreachable: 'unreadable mission status or receipt' };
      }
    },
    cancelMission: (host, batchId, missionId) => {
      if (!SAFE.test(host) || !SAFE.test(batchId)) return false;
      const work = missionPath(batchId);
      const cmd = missionIdValid(missionId)
        ? `eln mission cancel ${missionId} --json`
        : `mkdir -p ${work} && touch ${work}/cancel && test ! -d ${work}/starting`;
      return remote(host, `${missionPathEnv}
${cmd}`, pl.readTimeoutSec).status === 0;
    },
    launch: (host, batchId, goals, env) => {
      if (!SAFE.test(host) || !SAFE.test(batchId)) return { ok: false, detail: 'unsafe host or batch id' };
      const work = `${pl.remoteWork}/${batchId}`;
      const local = join(dir, 'batches', `${batchId}.goals.json`);
      writeJson(local, goals);
      const mk = remote(host, `mkdir -p ${work}`, pl.readTimeoutSec);
      if (mk.status !== 0) return { ok: false, detail: `mkdir: ${String(mk.stderr || mk.error || mk.status).trim()}` };
      const cp = spawnSync(pl.scpArgv[0]!, [...pl.scpArgv.slice(1), local, `${host}:${work.replace(/^~\//, '')}/goals.json`], { encoding: 'utf8', maxBuffer: policy.placement.spawnMaxBufferBytes, timeout: pl.readTimeoutSec * 1000 });
      if (cp.status !== 0) return { ok: false, detail: `scp: ${String(cp.stderr || cp.error || cp.status).trim()}` };
      const envs = Object.entries(env).filter(([k, v]) => SAFE.test(k) && ENV_VALUE.test(v)).map(([k, v]) => `${k}=${v}`).join(' ');
      // the checkout is made here when the host has none (a worktree of its HQ repo · else a clone) — never assumed.
      // setsid where the host has it (Linux) · macOS has none — nohup ⊕ the backgrounded subshell detach the batch there.
      const script = `export PATH=$HOME/.bun/bin:$PATH\n${fleetCheckoutScript(policy)}\n(bun install --frozen-lockfile >/dev/null 2>&1; true)`
        + `\n(${envs} $(command -v setsid) nohup eln fleet batch --goals-file ${work}/goals.json --json > ${work}/batch.out 2> ${work}/batch.err < /dev/null &)`;
      const r = remote(host, `sh -c ${shellQuote(script)}`, pl.launchTimeoutSec);
      return r.status === 0 ? { ok: true, detail: 'launched' } : { ok: false, detail: String(r.stderr || r.error || `exit ${r.status}`).trim() };
    },
    readBatch: (host, batchId) => {
      if (!SAFE.test(host) || !SAFE.test(batchId)) return null;
      const work = `${pl.remoteWork}/${batchId}`;
      // «[f]leet» keeps pgrep from matching this very shell's command line
      // FLEET-BATCH-LIVENESS: no output ⊕ no batch process = died, whether or not it wrote to batch.err (12-07 msb1 6122)
      const r = remote(host, `if [ -s ${work}/batch.out ]; then cat ${work}/batch.out; elif ! pgrep -f '[f]leet batch --goals-file .*/${batchId}/goals.json' >/dev/null 2>&1; then echo '${DIED}'; tail -c 400 ${work}/batch.err 2>/dev/null; fi`, pl.readTimeoutSec);
      const out = String(r.stdout ?? '');
      // ssh's own failure (exit 255 · a timeout) = the host did not answer — never «still running»
      if (r.status === 255 || r.error) return { unreachable: String(r.stderr || r.error || 'ssh 255').trim() };
      if (r.status !== 0 || !out.trim()) return null;
      return out.startsWith(DIED) ? { died: out.slice(DIED.length).trim() || 'batch process gone' } : out;
    },
    pregateStart: (pr, host) => {
      if (!Number.isSafeInteger(pr) || !SAFE.test(host)) return { ok: false, detail: 'unsafe pr or host' };
      mkdirSync(pgDir, { recursive: true });
      const log = join(pgDir, `${pr}.log`); const rc = join(pgDir, `${pr}.rc`);
      rmSync(rc, { force: true });
      const sh = `git fetch -q origin pull/${pr}/head 2>/dev/null; timeout ${policy.pregate.timeoutSec} python3 '${at(policy.pregate.script)}' ${pr} --host ${host} --light > '${log}' 2>&1; echo $? > '${rc}'`;
      try {
        const child = spawn('sh', ['-c', sh], { cwd: at(policy.pregate.cwd), detached: true, stdio: 'ignore' });
        child.unref();
        return { ok: true, detail: `pid ${child.pid}` };
      } catch (e) { return { ok: false, detail: String(e) }; }
    },
    pregatePoll: (pr) => {
      const rc = join(pgDir, `${pr}.rc`);
      if (!existsSync(rc)) return null;
      const code = Number(readFileSync(rc, 'utf8').trim());
      let log = ''; try { log = readFileSync(join(pgDir, `${pr}.log`), 'utf8'); } catch { log = ''; }
      return { rc: Number.isFinite(code) ? code : -1, lastLine: lastLineOf(log) };
    },
    prView: (pr) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { runGhCliWithResult } = require('../../git-fs/gh-cli.js') as typeof import('../../git-fs/gh-cli.js');
      const r = runGhCliWithResult(['pr', 'view', String(pr), '--json', 'state,isDraft,headRefOid']);
      if (!r.ok) return null;
      try { const j = JSON.parse(r.stdout.toString('utf8')) as { state: string; isDraft: boolean; headRefOid: string }; return { state: j.state, isDraft: j.isDraft, head: j.headRefOid }; } catch { return null; }
    },
    prReady: (pr) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { runGhCliWithResult } = require('../../git-fs/gh-cli.js') as typeof import('../../git-fs/gh-cli.js');
      return runGhCliWithResult(['pr', 'ready', String(pr)]).ok;
    },
    mail: (key, from, to, body) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { msgStoreMail } = require('../incident/live.js') as typeof import('../incident/live.js');
      return msgStoreMail(from)(key, to, body) !== null;
    },
    preemptible: (host) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
      return rf.resourceFacts().hosts.some(h => h.host === host && h.preemptible === true);
    },
    shipToHq: ({ host, branch, goalId, title, body }) => liveShipToHq({ host, branch, goalId, title, body }, policy, at(policy.ship.cwd)),
    // FLEET-SPOT-IDLE-LOST-BATCH: the graph runner's own run record (graph-runs/fleet-conductor/<run>.json) — ended = done · failed
    runEnded: (runId) => {
      if (!SAFE.test(runId)) return false;
      const st = readJson<{ status?: string } | null>(join(stateRoot, 'graph-runs', 'fleet-conductor', `${runId}.json`), null)?.status;
      return st === 'done' || st === 'failed';
    },
  };
  return { now: new Date(), dir, runId: ctx.runId ?? `pid-${process.pid}`, policy, ports };
}

if (import.meta.main) {
  try {
    const p = process.env.ELANOUS_GRAPH_CONTEXT;
    const ctx = p && existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as NodeContext : {};
    console.log(JSON.stringify(await runConductorNode(process.argv[2] ?? '', liveDeps(ctx))));
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }
}
