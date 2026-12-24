import { reapRecoveryGoals } from './recovery-goals.js';
import { cleanupEvidence, closePolicy, verifyCleanup, verifyHostReady, type CloseDeps, coversOf, mergedInto, repairScope, failingFile } from './close-evidence.js';
import { debug } from '../../debug/log.js';
import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { HQ_REPO_DIR } from '../../release-loop/green-triage.js';
import { inboxSnapshot } from './snapshot.js';
import { readJson, writeJsonAtomic } from '../homeostasis/ledger.js';
import { leadName, resolveOrganAlias } from '../../loop-agent/organ-id.js';
import { patrolRepairHandoff } from '../immune/mission-handoff.js';
import { repairKey } from '../../land-graph/train/repair-pr.js';
import { addItem, completeRecoveryRepair, listChecklist, type ChecklistAddInput } from '../../release-loop/checklist.js';
import { prodInstanceRoot, sameInstanceRoot } from '../../instance/resolve.js';
import { remedy } from './remedy.js';
import { hasFailureDetail, NO_DETAIL } from './detail.js';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { acquireLockSync } from '../../storage/file-lock.js';
import { tickHasTime } from '../tick-clock/index.js';
import { appendOnce } from '../../msg/append-once.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { opsNumber, policiesDir } from '../ops-values/reader.js';
import { loadPipelineCheckPolicy } from '../pipeline-check/index.js';
import { ledgerReadState, liveMergedPrs, loadFleetConductorPolicy, readLedger } from '../fleet-conductor/graph-nodes.js';
import { elanGoalContract, mainRedGoalContract, withConductorLock, type OwnRows } from '../fleet-conductor/external-goal.js';
import { applyGoalWrite, goalQueueFiles, goalQueueState, queueGoalWrite, takeGoalQueue, waitingGoals, type GoalWrite } from '../fleet-conductor/goal-queue.js';
import { salvageRepairOf, verifyGoal, writeGoal } from '../fleet-conductor/index.js';
import { mainRepairPolicy } from '../../land-graph/train/main-red-state.js';
import { releaseLine } from '../../release-loop/release-line.js';
import { draftRows } from '../goal-contract/copied-rows.js';
import { contractFromDocument } from '../goal-contract/index.js';
type Kind = 'test' | 'main-red' | 'pr' | 'host' | 'disk' | 'vm' | 'spot' | 'brain-login' | 'loop' | 'other';
export interface Report {
  /** Stable fault key within a recovery kind and ref. Keep per-run details in evidence. */
  signature?: string;
  kind?: Kind; ref?: string; evidence?: string; by?: string;
  /** Key of the source record this report hands over. The row keeps the last one, so its reporter can tell after a cut that it arrived. */
  source?: string;
  repairKey?: string; goalId?: string; head?: string; cls?: string; done?: string; priority?: 'P0' | 'P1';
  handoff?: 'cell-supply' | 'hand-assignment' | 'resource-lease';
  irreversible?: boolean; // Explicit action fact; never inferred from failure text or age.
}
export interface Failure extends Report {
  id: string; kind: Kind; line: string; count: number; submitted: number;
  lastSeen?: number; summary?: boolean;
  status: 'new' | 'routed' | 'fixing' | 'closed';
  /** Changed periodic evidence, independent of the incident occurrence count. Legacy rows start at zero. */
  observationRevision?: number;
  transportDownAt?: number;
  /** An informational binding canary measured clean after this row's last observation (gate-desk placement). */
  bindingClearedAt?: number;
  escalationStep?: number; escalationTo?: string;
  closureSource?: 'automatic' | 'explicit';
  retryJob?: string; verdict?: string; ladder?: string; door?: string; decision?: string; quick?: number; receipt?: string;
  handoffTo?: string; handoffAt?: number; handoffAttempt?: number;
  launched?: number; cell?: string; structCell?: string; priority?: 'P0' | 'P1'; helper?: string;
  /** when its goal was left for the conductor to write (goal-queue.ts) */
  queued?: number;
  /** Link ledger: repair PRs attributed to this failure, oldest first (a re-issued repair appends). */
  repairPrs?: number[];
  routed?: number; closed?: number; proof?: string; pendingProof?: string; owner?: string; escalated?: number; error?: string;
}
const policy = 'failure-inbox.yaml';
const config = parse(readFileSync(join(policiesDir(), policy), 'utf8'));
const bodyCaptains: { kind: string; owner: string; source: 'conductor' | 'census' }[] =
  parse(readFileSync(join(policiesDir(), 'immune-body.yaml'), 'utf8')).field_captains ?? [];
function bodyCaptainOwner(row: Pick<Failure, 'ref' | 'line'>): string | undefined {
  return bodyCaptains.find(c =>
    row.ref?.startsWith(c.source === 'conductor' ? 'batch:' : 'worker:') && row.line.startsWith(`Body ${c.kind}: `))?.owner;
}
// Reuse the inbox/HEAL vocabulary. Ambiguous signals and missing targets stay unknown.
const kindRules: { kind: Kind; pattern: RegExp }[] = (config.kind_rules ?? []).map((rule: { kind: Kind; match: string }) => {
  if (!config.heal_kinds.includes(rule.kind) || typeof rule.match !== 'string' || !rule.match.trim())
    throw Error('Invalid failure kind rule');
  return { kind: rule.kind, pattern: new RegExp(rule.match, 'i') };
});
const benignMessages = new Map<string, string>();
if (Array.isArray(config.benign_messages)) for (const rule of config.benign_messages) {
  if (typeof rule?.line === 'string' && rule.line.trim() && typeof rule.reason === 'string' && rule.reason.trim())
    benignMessages.set(rule.line, rule.reason.trim());
}
function inferKind(line: string, ref: string): Kind {
  if (!ref) return 'other'; // HEAL needs a target; never invent a host from error text.
  const kinds = new Set(kindRules.filter(rule => rule.pattern.test(line)).map(rule => rule.kind));
  return kinds.size === 1 ? [...kinds][0]! : 'other';
}
export const isHealFailure = (row: Pick<Failure, 'kind'>): boolean => config.heal_kinds.includes(row.kind);
export const failureHandoff = (row: Report): string | undefined => row.handoff ??
  (['loop', 'other', ...config.heal_kinds].includes(row.kind)
    ? Object.keys(config.handoffs).find(k => config.handoffs[k].refs.includes(row.ref)) : undefined);
const linkRepairPr = (row: Failure, pr: unknown) => {
  if (Number.isSafeInteger(pr) && (pr as number) > 0 && !row.repairPrs?.includes(pr as number)) row.repairPrs = [...(row.repairPrs ?? []), pr as number];
};
/** Every way a row closes on `PR merged #N` keeps that link, not only the repair graph's. */
const linkProof = (row: Failure, proof: string | undefined) => {
  const n = /^PR merged #?(\d+)$/i.exec(proof?.trim() ?? '')?.[1];
  if (n) linkRepairPr(row, Number(n));
  return row;
};
const path = (root: string) => join(root, 'failure-inbox.jsonl');
const dirOf = (root: string) => loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
export function failures(root = elanousStateRoot()) {
  const rows = new Map<string, Failure>();
  if (existsSync(path(root))) for (const line of readFileSync(path(root), 'utf8').split('\n')) {
    if (!line) continue;
    const row: Failure = JSON.parse(line);
    rows.set(row.id, row);
  }
  return [...rows.values()];
}
// Each append is a complete revision. Never hold the lock across runner awaits.
function edit<T>(root: string, fn: (rows: Failure[], save: (row: Failure, alreadyRetired?: boolean) => void) => T, maxTries?: number) {
  mkdirSync(root, { recursive: true });
  const release = acquireLockSync(path(root) + '.lock', { breakDeadHolder: true, maxTries });
  try { return fn(failures(root), (row, alreadyRetired = false) => {
    // closeCleanup already holds the conductor lock and retires its goal in that transaction.
    if (row.closed !== undefined && !alreadyRetired) try { reapRecoveryGoals(root, [row]); }
    catch (error) {
      const latest = failures(root).find(r => r.id === row.id);
      if (latest) appendFileSync(path(root), JSON.stringify({ ...latest, error: String(error) }) + '\n');
      throw error;
    }
    appendFileSync(path(root), JSON.stringify(row.closed === undefined ? row : linkProof(row, row.proof)) + '\n');
  }); }
  finally { release(); }
}
// A binding canary measures hypothetical exclusion. Keep its HEAL handoff, including
// receipts written before per-host reasons were available, out of repeat escalation.
function informationalBinding(row: Report): boolean {
  if (row.kind !== 'host' || row.ref !== 'fleet-capacity' || row.by !== 'GUARDIAN' || !row.evidence) return false;
  try {
    const alarm = JSON.parse(row.evidence);
    return alarm?.ev === 'bundle-binding-canary' && alarm.mode === 'informational';
  } catch { return false; }
}

/** `batch:<id>` · `worker:<id>` → `batch:*` · `worker:*` (the instance is evidence, not the cause) · any other ref → null. */
export const instanceRefKind = (ref: string): string | null => /^(batch|worker):\S+$/.exec(ref)?.[1] ? `${ref.split(':')[0]}:*` : null;

export function recordFailure(message: string, report: Report, root: string, now: number, mode: 'occurrence' | 'observe' = 'occurrence') {
  return recordIncident(message, report, root, now, undefined, mode);
}
function recordIncident(message: string, report: Report, root: string, now: number, outage?: string | null, mode: 'occurrence' | 'observe' = 'occurrence') {
  const line = message.trim().split(/[\r\n]/)[0]!.trim();
  const ref = report.ref?.trim() ?? '';
  const kind = !report.kind || report.kind === 'other' ? inferKind(message.split(/[\r\n]/)[0]!.trim(), ref) : report.kind;
  if (!line || !config.kinds.includes(kind)) throw Error('Expected an error line and a valid failure kind');
  if (report.handoff && (!config.handoffs[report.handoff] || !['loop', 'other', ...config.heal_kinds].includes(kind)))
    throw Error('Expected a capability or coordination failure for handoff');
  if (kind === 'pr' && (!/^#?[1-9]\d*$/.test(ref) || !Number.isSafeInteger(Number(ref.replace('#', '')))))
    throw Error('PR failure requires a numeric --ref');
  // Train references are head-specific. A later head can fail with the same compiler diagnostic.
  // FAILURE-INBOX-ONE-CELL-PER-CAUSE (12-22 · 18 of 41 fleet PRs were one repair made again): a body captain names the instance it saw
  // (`batch:fc-…` · `worker:worker-p…`), so the same cause («Body capsule: lost») opened a new row and a new FU-RECOVERY cell per
  // batch or worker. An instance ref folds to its kind (`batch:*`) — the cause fingerprint is kind ⊕ ref kind ⊕ line, and each
  // occurrence adds to count and evidence. Hosts, PRs, goals and plain refs keep their own identity.
  const identity = kind === 'pr' ? ref.replace('#', '') + (report.head ? '@' + report.head : '') : instanceRefKind(ref) ?? ref;
  // Never collapse PR heads, main repairs or explicitly targeted goals by a caller's label.
  const signature = ['other', 'host', 'loop'].includes(kind) && !report.goalId
    ? report.signature?.trim() || undefined : undefined;
  const key = signature ? [kind, identity, 'signature', signature] : [kind, identity, line];
  const hash = createHash('sha256').update(JSON.stringify(key)).digest('hex').slice(0, 20).toUpperCase();
  const window = limit(root, 'intake_window_ms'), foldWindow = limit(root, 'fold_window_ms');
  const submitterCap = limit(root, 'submitter_cap'), kindCap = limit(root, 'kind_cap');
  // Only plain diagnostics qualify. Keep typed work, evidence and multiline errors actionable.
  const suppression = kind === 'other' && !failureHandoff({ ...report, kind, ref }) && !report.signature && !report.evidence &&
    !report.head && !report.goalId && !report.repairKey && !report.cls && !report.done && benignMessages.get(message.trim());
  const id = edit(root, (rows, save) => {
    if (suppression) {
      // Separate from open incidents even when their first diagnostic line hashes identically.
      const prior = rows.find(r => r.verdict === 'SUPPRESSED' && r.ref === ref && r.line === line);
      const id = prior?.id ?? hash + '-' + rows.length;
      save({ ...report, id, kind, ref, line, submitted: prior?.submitted ?? now, count: (prior?.count ?? 0) + 1,
        status: 'closed', closed: now, closureSource: 'automatic', verdict: 'SUPPRESSED', proof: suppression });
      return id;
    }
    // One repair owns a PR head, even when independent reporters quote different diagnostics.
    // Compare stored fields too: incidents written before this rule keep their receipt IDs.
    const prior = rows.find(r => r.closed === undefined && !r.summary && (r.id.startsWith(hash + '-') ||
      (kind === 'pr' && !!report.head && r.kind === 'pr' && r.head === report.head &&
        r.ref?.replace('#', '') === ref.replace('#', '')) ||
      (ref && ref !== 'fleet-capacity' && !report.goalId && !r.goalId && r.kind === kind &&
        r.ref === ref && r.head === report.head && (r.signature ?? '') === (signature ?? '') && // a cause the reporter named is never folded into another
        !!report.by && r.by === report.by && now - (r.lastSeen ?? r.submitted) < foldWindow)));
    // The guardian replays down snapshots, including old rows outside its cognition window.
    // Compare under the append lock. Only a newer acted down transition proves recurrence.
    // Legacy incidents predate transportDownAt, so their intake time fences earlier probes.
    const transition: Pick<Failure, 'transportDownAt'> = {};
    if (outage !== undefined) {
      const downAt = outage ? Date.parse(outage) : NaN;
      if (prior && !(downAt > (prior.transportDownAt ?? prior.submitted))) return prior.id;
      if (!prior && Number.isFinite(downAt)) {
        const closed = rows.find(r => r.id.startsWith(hash + '-') && r.closed !== undefined && r.closed >= downAt);
        if (closed) return closed.id;
      }
      if (Number.isFinite(downAt)) transition.transportDownAt = downAt;
    }
    // The same case again while the incident it was merged into is still open: that repair already carries it.
    const into = prior ? null : rows.filter(r => r.id.startsWith(hash + '-')).map(mergedInto).filter(Boolean).at(-1);
    const carrier = into ? rows.find(r => r.id === into && r.closed === undefined) : undefined;
    if (carrier) { save({ ...carrier, count: carrier.count + 1, source: report.source ?? carrier.source }); return carrier.id; }
    if (!prior) {
      const recent = rows.filter(r => !r.summary && now - r.submitted < window);
      if (recent.filter(r => (r.by ?? '') === (report.by ?? '')).length >= submitterCap ||
          recent.filter(r => r.kind === kind).length >= kindCap)
        throw new FailureIntakeLimited('Failure intake limited; retain source evidence and retry next window');
    }
    const id = prior?.id ?? hash + '-' + rows.length;
    // A periodic observation refreshes the open incident atomically, even across concurrent sweeps.
    // Evidence that changes and then returns is still the same open gap: count stays 1 so a
    // readiness sweep cannot mint a structural cell from remeasurement alone (D3264A20 x4).
    if (prior && mode === 'observe') {
      save({
        ...prior,
        ...transition,
        lastSeen: now,
        ...(report.evidence !== undefined ? { evidence: report.evidence } : {}),
        observationRevision: (prior.observationRevision ?? 0) + 1,
      });
      return id;
    }
    // Compare under the inbox lock. Changed evidence still advances the revision
    // so an in-flight HEAL cannot close a newly observed gap with an old proof.
    // A clear between two identical observations is a recurrence: it advances the revision too (review 50407 core).
    // mode 'observe' already returned above, so this path is a real occurrence.
    if (prior && prior.evidence === report.evidence && prior.bindingClearedAt === undefined
      && informationalBinding(report) && informationalBinding(prior)) return id;
    save(prior ? { ...prior, ...transition, bindingClearedAt: undefined, ...(!prior.goalId && !prior.cell && report.goalId ? { goalId: report.goalId, done: report.done, priority: report.priority } : {}), handoff: prior.handoff ?? report.handoff, count: prior.count + 1, lastSeen: now, evidence: report.evidence ?? prior.evidence, by: report.by ?? prior.by, source: report.source ?? prior.source }
      : { ...report, ...transition, signature, id, line, kind, ref, submitted: now, count: 1, status: 'new' });
    return id;
  });
  return id;
}
export class FailureIntakeLimited extends Error {}
export interface FailureCandidate { message: string; report: Report; at: number }
// Source records remain the queue. A closed informational summary never dispatches a recovery goal.
export function recordFailureBatch(source: string, candidates: FailureCandidate[], root: string, now: number, taken?: (candidate: FailureCandidate) => void) {
  const cap = limit(root, 'batch_cap'), accepted: string[] = [];
  for (const candidate of [...candidates].sort((a, b) => a.at - b.at)) {
    if (accepted.length >= cap) break;
    try { accepted.push(recordFailure(candidate.message, candidate.report, root, now)); taken?.(candidate); }
    catch (error) { if (!(error instanceof FailureIntakeLimited)) throw error; break; }
  }
  const deferred = candidates.length - accepted.length;
  edit(root, (rows, save) => {
    const id = 'backfill:' + source, prior = rows.find(r => r.id === id);
    if (!deferred && !prior) return;
    save({ id, kind: 'other', ref: source, by: source, summary: true, status: 'closed', closed: now,
      submitted: prior?.submitted ?? now, count: candidates.length, line: 'Failure backfill summary',
      evidence: JSON.stringify({ accepted: accepted.length, deferred, oldest: candidates[0]?.at }),
      proof: 'Informational summary; source records retained for the next tick' });
  });
  return { accepted, deferred };
}
export async function submitFailure(message: string, report: Report = {}, root = elanousStateRoot(), now = Date.now(), retry = false) {
  const id = recordFailure(message, report, root, now);
  const kind = report.kind, ref = report.ref?.trim();
  // Typed train receipts already require a structural repair. Interactive intake returns immediately.
  if (report.handoff || report.goalId || report.cls || retry || (kind === 'host' && ref === 'fleet-capacity')) await runInbox(root, now, id, undefined, retry);
  return failures(root).find(r => r.id === id)!;
}
export function routeFlowFailure(root: string, now: number, cell: ChecklistAddInput & { owner: string }) {
  const row = edit(root, (rows, save) => {
    const prior = rows.find(r => r.cell === cell.id);
    if (prior) return prior;
    const failure: Failure = { id: cell.id, kind: 'loop', ref: 'flow-council', by: 'TC', line: cell.title,
      evidence: cell.body, count: 1, submitted: now, routed: now, owner: cell.owner, cell: cell.id,
      status: 'routed', verdict: 'STRUCTURAL', priority: 'P0' };
    save(failure);
    return failure;
  });
  mail(root, row, cell.owner, 'FLOW-REPAIR');
}
// Synchronous GUARDIAN ticks use the same deduplicated HEAL handoff as the inbox runner.
// The canary for `action` measured within limit: open informational rows of that action record the clear,
// so the same alarm coming back counts as a new observation. Reads first; locks only when a row needs the mark.
export function clearInformationalBinding(root: string, now: number, action: string): number {
  const open = (r: Failure) => r.closed === undefined && r.bindingClearedAt === undefined && informationalBinding(r) && bindingAction(r) === action;
  if (!failures(root).some(open)) return 0;
  return edit(root, (rows, save) => {
    let n = 0;
    for (const r of rows) if (open(r)) { save({ ...r, bindingClearedAt: now }); n++; }
    return n;
  }, 1); // Bookkeeping must not stall placement behind another inbox writer; a later pass retries.
}
function bindingAction(row: Report): string | null {
  try { return JSON.parse(row.evidence!)?.action ?? null; } catch { return null; }
}
export function requestFleetHeal(root: string, now: number, message: string, evidence: string) {
  const id = recordFailure(message, { kind: 'host', ref: 'fleet-capacity', by: 'GUARDIAN', evidence }, root, now);
  routeHeal(root, now, id, 'HEAL');
  return id;
}
// Host liveness supplies the existing classification as evidence, never a second taxonomy.
export function requestHostHeal(root: string, now: number, host: string, evidence: string, downSince: string | null = null) {
  const id = recordIncident('Host transport failure', { kind: 'host', ref: host, by: 'HOST-LIVENESS', evidence }, root, now, downSince);
  routeHeal(root, now, id, 'HEAL');
  return id;
}
function routeHeal(root: string, now: number, id: string, to: string) {
  edit(root, (rows, save) => {
    const row = rows.find(r => r.id === id)!;
    if (row.routed !== undefined || row.closed !== undefined) return;
    mail(root, row, to, 'HEAL');
    save({ ...row, owner: 'HEAL', routed: now, status: 'routed' });
  });
  return id;
}
function mail(root: string, row: Failure, to: string, action: string) {
  mkdirSync(join(root, 'msg'), { recursive: true });
  const store = openMsgStore(join(root, 'msg', 'messages.db'));
  const key = 'failure:' + row.id + ':' + action;
  try { appendOnce(store, key, () => ({ from: 'RECOVERY', to, intent: 'request', needsAck: true, refs: [key],
    body: action + ' failure ' + row.id + '. Inspect with eln fail show ' + row.id + ' and close with evidence.' })); }
  finally { store.close(); }
}
function ackEscalations(root: string, row: Pick<Failure, 'id' | 'escalationStep'>) {
  if (!row.escalationStep || !existsSync(join(root, 'msg', 'messages.db'))) return;
  const store = openMsgStore(join(root, 'msg', 'messages.db'));
  try {
    for (let step = 1; step <= row.escalationStep; step++) {
      const previous = store.findByProvenanceKey('failure:' + row.id + ':Escalate-' + step);
      if (previous) store.ackMessage(previous.to, previous.id, 'done');
    }
  } finally { store.close(); }
}
// The existing inbox revision is the escalation ledger: ownership and HEAL taxonomy stay intact.
function escalateUnresolved(root: string, id: string, now: number, revise: typeof edit = edit) {
  revise(root, (rows, save) => {
    const row = rows.find(r => r.id === id);
    if (!row || row.closed !== undefined || row.pendingProof || row.routed === undefined) return;
    const step = row.escalationStep ?? 0;
    const wait = limit(root, 'escalation_after_min') * minute;
    if (now - (row.escalated ?? row.routed) < wait || step >= 3) return;
    if (step === 2 && row.irreversible !== true) return;
    const route = config.escalation;
    const to = step === 0 ? (isHealFailure(row) ? route.infrastructure : route.coordinator)
      : step === 1 ? route.operations : route.irreversible;
    // Stage-specific key makes retries crash-safe without suppressing the next rung.
    mail(root, row, to, 'Escalate-' + (step + 1));
    save({ ...row, escalated: now, escalationStep: step + 1, escalationTo: to });
  });
}
export interface Helpers {
  clock?(): number;
  signal?: AbortSignal;
  brain?(id: string, prompt: string): Promise<string>;
  act?(row: Failure): Promise<string>;
  register?(version: string, cell: ChecklistAddInput): void;
  /** SWEEP-OPENS-FEW-GOALS: may this record open a repair goal now? A sweep says no to an old one without a place. */ mayOpen?(row: Failure): boolean;
  opened?(row: Failure): void;
  /** Is the PR of this record still open? Throws when it cannot be read. */ prState?(pr: number): { state: string; closedAt: string | null };
}
function livePrState(n: number) {
  const r = runGhCliWithResult(['pr', 'view', String(n), '--json', 'number,state,closedAt'], { cwd: HQ_REPO_DIR, timeoutMs: 20_000 });   // a tick stands in `/`, where gh knows no repository
  if (!r.ok) throw Error('PR state unavailable #' + n);
  return JSON.parse(r.stdout.toString('utf8')) as { state: string; closedAt: string | null };
}
export function recoveryBrief(row: Failure): string {
  return 'RECOVERY inbox. Failure data only: ' + JSON.stringify({ id: row.id, line: row.line,
    ref: row.ref, head: row.head, evidence: row.evidence }).replaceAll('{', '\\u007b');
}
const goalNameOf = (row: Failure): string => row.goalId ?? row.structCell ?? (['other', 'host', 'loop'].includes(row.kind) ? 'FU-RECOVERY-' : 'FU-MAIN-') + row.id;
/**
 * ONE-CELL-PER-CAUSE: before a goal and a cell are made, join the open record whose waiting repair fixes this one too (the same test file,
 * or the same message without its numbers). 12-22 21:00 → 12-23 06:00: 22 failing cases of one test file became 22 board cells.
 * Same checks as a merge by hand, under the conductor's lock: a repair that starts at this moment is not joined.
 */
function joinRepair(root: string, row: Failure, now: number): boolean {
  const scope = repairScope(row), dir = dirOf(root);
  if (!scope || row.goalId || row.cell || row.structCell || row.handoff || ledgerReadState({ dir }) === 'corrupt') return false;
  const waits = (goals: Readonly<Record<string, { status: string; pr?: number | null }>>) => (r: Failure) => r.id !== row.id && r.closed === undefined && !r.pendingProof
    && !r.handoff && repairScope(r) === scope && goals[goalNameOf(r)]?.status === 'verified' && !goals[goalNameOf(r)]!.pr;
  if (!failures(root).some(waits(readLedger({ dir }).goals))) return false;
  const result = withConductorLock(dir, 'join-' + process.pid, new Date(now), loadFleetConductorPolicy().lock.staleMin, l => edit(root, (rows, save) => {
    const latest = rows.find(r => r.id === row.id);
    for (const kept of latest && latest.closed === undefined && !latest.goalId && !latest.cell && !latest.structCell && !latest.handoff ? rows.filter(waits(l.goals)) : []) {
      const proof = 'merged-into ' + kept.id;
      try { verifyCleanup(latest!, proof, rows, root, now); } catch { continue; } // its text is full: the next one, or an own goal
      const { pendingProof: _p, error: _e, ...open } = {
        ...row,
        ...latest!,
        count: Math.max(latest!.count, row.count),
        evidence: latest!.evidence ?? row.evidence,
      };
      save({ ...open, status: 'closed', closed: now, proof });
      return true;
    }
    return false;
  }));
  // A conductor round holds its ledger for minutes. The row then makes its own goal, which waits in the goal queue, and the fold below joins the two
  // later. When this threw instead, the row went behind 1,568 others: on 12-23, 42 of 48 open type errors never got a goal that way.
  return result.ok && result.value;
}
/** RECOVERY-CELL-CARRIES-ITS-RECORD: the message line first (the cause text), then where the original record is and what it saw. 12-22: 385 open
 *  cells said only «Body hand-tab: failed», so hands asked DSP for a record that was one command away. */
export const failureEvidenceMaxChars = 2000;
export function cellBody(row: Failure): string {
  const seen = [row.ref && 'ref ' + row.ref, row.by && 'seen by ' + row.by, 'at ' + new Date(row.submitted).toISOString(), 'x' + row.count, row.head && 'head ' + row.head];
  return [row.line, 'Original record: eln fail show ' + row.id + ' · ' + seen.filter(Boolean).join(' · '),
    ...(row.evidence ? ['Evidence: ' + row.evidence.slice(0, failureEvidenceMaxChars)] : [])].join('\n');
}
/** The edge and the event of a repair are the failure itself: it comes back without the repair, and its own check reads main after it. */
const failureRows = (row: Failure): OwnRows => ({
  edge: `The repair is taken out and this failure comes back: ${row.line}`,
  event: row.kind === 'host' || row.kind === 'loop' || row.kind === 'other' ? `The shipped path meets the state that ${row.by ?? 'the reporter'} saw${row.ref ? ` at ${row.ref}` : ''}: ${row.line}`
    : `The check that failed runs on main after the repair: ${row.line}`,
});
function dispatch(root: string, row: Failure, now: Date, retry: boolean, helpers: Helpers) {
  const dir = dirOf(root), p = loadFleetConductorPolicy();
  if (ledgerReadState({ dir }) === 'corrupt') throw Error('Unreadable fleet ledger');
  const pr = row.kind === 'pr' ? Number(row.ref!.replace('#', '')) : undefined;
  const id = goalNameOf(row), rule = p.board.kinds.find(k => id.startsWith(k.prefix));
  const mainBroken = rule?.kind === mainRepairPolicy().kind;   // a report of main itself, whatever kind of record it is
  const done = row.done ?? (['other', 'host', 'loop'].includes(row.kind) ? 'Investigate the reported failure, repair its cause and verify with a regression test.'
    : pr ? 'Repair the existing PR head and pass review and pregate.'
    : 'Reproduce first. If already green, close with test evidence without opening a PR. Otherwise fix or justify deleting an obsolete test.');
  const base = { id, version: releaseLine().working, world: p.board.defaultWorld, priority: row.priority!,
    title: 'RECOVERY ' + row.kind + ' failure ' + row.id, done };
  const old = readLedger({ dir }).goals[id];
  const file = failingFile(row);
  const kind = ['other', 'host', 'loop'].includes(row.kind) && !mainBroken ? { kind: p.board.defaultKind } : mainRepairPolicy();
  const previous = old?.goal ? contractFromDocument(old.goal) : null;
  const contract = old?.contract ?? (previous && 'value' in previous ? previous.value : undefined) ?? (!old && kind.kind === 'main-red' && file && row.ref
    ? mainRedGoalContract(id, done, failureRows(row), row.ref, file) : elanGoalContract(id, done, failureRows(row)));
  const candidate = pr ? salvageRepairOf(base, pr, row.cls ?? 'review', p) : { ...base, ...kind, contract };
  if (!candidate) throw Error('Repair kind unavailable');
  if (candidate.kind === 'main-red') Object.assign(candidate, { repairKey: row.repairKey ?? repairKey(row.line) });
  const goal = writeGoal(candidate, recoveryBrief(row), p);
  const errors = verifyGoal(candidate.id, goal, p);
  if (errors.length) throw Error(errors.join(', '));
  const cell = { id: candidate.id, title: candidate.title, owner: 'RECOVERY', priority: row.priority,
    contract: candidate.contract, doneCriterion: candidate.done, body: cellBody(row) };
  // A conductor run holds its lock for most of the time. Then the write waits for that run instead of failing this incident.
  const write: GoalWrite = { op: 'launch', at: now.toISOString(), id: candidate.id, pr, head: row.head, retry, retryMax: p.placement.retryMax, keepHosts: row.kind === 'loop',
    row: { ...candidate, goal, external: true, route: 'goal', status: 'verified', repairHead: row.head, cls: row.cls,
      why: 'failure-inbox ' + row.id, attempts: 0, triedHosts: [], at: now.toISOString() } };
  if (!withConductorLock(dir, 'failure-' + process.pid, now, p.lock.staleMin, ledger => applyGoalWrite(ledger.goals, write)).ok) {
    // A write the ledger refuses as it stands now (another live repair, attempts spent) is refused here, not left to wait for the same answer.
    applyGoalWrite({ ...readLedger({ dir }).goals } as Parameters<typeof applyGoalWrite>[0], write);
    queueGoalWrite(dir, write);
    row.queued = now.getTime();
  } else delete row.queued;
  row.goalId = candidate.id;
  // The cell comes after its goal. Before, a busy ledger left a cell that nobody could take: owned by RECOVERY, which has no hands, and
  // unknown to the fleet (12-23 05:40: 238 of the 360 cells RECOVERY owned).
  if (row.structCell !== candidate.id) {
    if (helpers.register) helpers.register(base.version, cell);
    // A test that breaks again keeps its goal id. Its cell of last time may sit on a published or archive board, and that must not refuse the new one.
    else if (sameInstanceRoot(root, elanousStateRoot()) && !listChecklist(base.version).items.some(i => i.id === cell.id)) addItem(base.version, cell, { allowDuplicateId: true });
  }
  row.cell = cell.id;
}
const limit = (root: string, key: string) => opsNumber(policy + '#' + key, root);
const minute = 60_000;
async function bounded<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  signal.throwIfAborted();
  let abort: () => void;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    })]);
  } finally { signal.removeEventListener('abort', abort!); }
}
async function classify(row: Failure, root: string, helpers: Helpers) {
  const match = row.goalId || row.cls ? undefined : Object.keys(config.doors).find(k => new RegExp(config.doors[k].match, 'i').test(row.line));
  const door = match === 'queue-drop' && !(row.kind === 'pr' && /^[a-f0-9]{40}$/.test(row.head ?? '')) ? undefined : match;
  const rule = config.doors[door ?? ''];
  let answer = '';
  if (!row.goalId && !row.cls) try {
    // A fleet CLI gets only a policy vocabulary, never a submitter's command or evidence.
    const signals = row.line.toLowerCase().match(/\b(tmpdir|host|gate|timeout|refused|loop|requeue|regression|crash|retry|blocked|batch|side effect|failure)\b/g);
    const prompt = 'Triage ' + row.kind + ' reports=' + row.count + ' signals=' + signals?.slice(0, 12).join(',') + ' available remedy=' + (door ?? 'none') +
      '. Output only P0 or P1, then surgery|quick-win|medium|long and QUICK|BOTH|STRUCTURAL. Prefer BOTH for recurring faults.';
    if (helpers.brain) answer = await bounded(helpers.brain(row.id, prompt), helpers.signal);
    else if (sameInstanceRoot(root, prodInstanceRoot())) {
      const { runFleetPool } = await import('../../worker/fleet-pool-live.js');
      const { hostsFor } = await import('../resource-facts/index.js');
      const remaining = row.submitted + limit(root, 'failure_route_p50_min') * minute - Date.now();
      const timeout = AbortSignal.timeout(Math.max(1, Math.min(remaining, loadFleetConductorPolicy().write.brainTimeoutSec * 1000)));
      const signal = helpers.signal ? AbortSignal.any([timeout, helpers.signal]) : timeout;
      const pool = runFleetPool({ tasks: [{ id: row.id, prompt, workKind: 'triage', shape: 'light' }],
        hosts: hostsFor('hand-placement'), local: false, signal });
      const note = await Promise.race([pool.then(p => p.notes[0]), new Promise<undefined>(resolve =>
        signal.addEventListener('abort', () => resolve(undefined), { once: true }))]);
      if (note?.ok) answer = note.summary;
    }
  } catch (error) { row.error = String(error); }
  helpers.signal?.throwIfAborted();
  const pick = /^(P[01]) (surgery|quick-win|medium|long) (QUICK|BOTH|STRUCTURAL)$/.exec(answer.trim());
  row.helper = pick ? 'fleet' : 'policy';
  row.priority = row.priority ?? (pick?.[1] === 'P1' && row.kind !== 'main-red' ? 'P1' : 'P0');
  row.owner = 'RECOVERY';
  row.door = door;
  row.verdict = rule ? (pick?.[3] === 'BOTH' ? 'BOTH' : rule.verdict) : 'STRUCTURAL';
  row.ladder = pick?.[2] ?? rule?.ladder ?? 'long';
  row.decision = [row.verdict, row.priority, row.ladder, door ?? 'fleet repair'].join(' ');
}
/** Cause key for structural cell promotion so one cause registers one cell, not one per host, bundle, or commit. */
function structuralCauseKey(row: Failure): string | null {
  if (row.kind === 'host' && row.ref === 'fleet-capacity' && row.line.startsWith('Capability gap ')) {
    if (row.evidence) {
      try {
        const g = JSON.parse(row.evidence) as { tier?: unknown; missing?: unknown };
        if (typeof g.tier === 'string' && Array.isArray(g.missing) && g.missing.every(m => typeof m === 'string')) {
          return `host:fleet-capacity:capability-gap:${g.tier}:${[...g.missing].sort().join(',')}`;
        }
      } catch { /* fall through to normalized line */ }
    }
    return `host:fleet-capacity:${row.line.replace(/^Capability gap [^/]+\//, 'Capability gap */')}`;
  }
  const scope = repairScope(row);
  if (scope) return scope;
  if (row.kind === 'pr') {
    const pr = row.ref?.replace(/^#/, '');
    if (!pr) return null;
    return `pr:${pr} ${row.line.replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{7,}\b/gi, '#').replace(/\d+/g, '#')}`;
  }
  return null;
}
/**
 * Repeat → structure. A failure that keeps coming back (count ≥ failure-inbox.yaml#repeat_structural_min) has outlived quick
 * repairs: raise one deduplicated STRUCTURAL P0 cell for it (id derives from the row, so a re-sweep never adds a second).
 * Observe: the row's own repeat count · Decide: policy threshold · Recover: the cell owns the fix, the row links to it.
 */
export function promoteRepeatFailures(root: string, now: number, register?: Helpers['register']): string[] {
  const min = limit(root, 'repeat_structural_min'), promoted: string[] = [];
  let registrationError: unknown;
  const all = failures(root);
  const causeCell = new Map<string, string>();
  for (const row of all) {
    if (row.closed !== undefined || !row.structCell) continue;
    const cause = structuralCauseKey(row);
    if (cause && !causeCell.has(cause)) causeCell.set(cause, row.structCell);
  }
  for (const row of all) {
    if (row.closed !== undefined || row.structCell || row.count < min || row.ref === 'flow-council' || !hasFailureDetail(row) || informationalBinding(row)) continue;
    const cause = structuralCauseKey(row);
    const existing = cause ? causeCell.get(cause) : undefined;
    if (existing) {
      edit(root, (rows, save) => {
        const latest = rows.find(r => r.id === row.id);
        if (latest && latest.closed === undefined && !latest.structCell)
          save({ ...latest, structCell: existing, verdict: 'STRUCTURAL', priority: 'P0', decision: 'STRUCTURAL P0 repeat x' + latest.count + ' ' + existing });
      });
      continue;
    }
    // a record that has its cell keeps that one: the repeat makes it structural, not a second cell
    const id = row.cell ?? 'FAIL-STRUCT-' + row.id, version = releaseLine().working;
    const done = 'Remove the cause of the repeated failure «' + row.line.slice(0, 120) + '» so it cannot recur, and prove it with a regression scene.';
    const own = draftRows(row.line);
    const proof = { kind: 'sim', ref: 'supervisors/GOAL-' + id + '-PROOF', status: 'new' } as const;
    const cell: ChecklistAddInput = { id, title: 'Structural fix for repeated failure ' + row.id + ' (x' + row.count + ')', owner: 'RECOVERY', priority: 'P0',
      doneCriterion: done, body: JSON.stringify({ failure: row.id, record: 'eln fail show ' + row.id, kind: row.kind, ref: row.ref, count: row.count, evidence: row.evidence ?? row.line }),
      contract: { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'new' },
        core: [{ id: 'C1', claim: done, security4: 'unknown', proof }],
        edges: [{ id: 'E1', case: own.edge, expect: 'pinned', proof }],
        universe: [{ id: 'U1', universe: 'test', event: own.event, proof }] } };
    try {
      if (register) { if (!row.cell) register(version, cell); }
      else if (!sameInstanceRoot(root, elanousStateRoot())) continue; // no live board for this root — leave the row unmarked so a real sweep still raises the cell
      else if (!listChecklist(version).items.some(i => i.id === id)) addItem(version, { ...cell, origin: { by: 'generator', generator: 'failure-inbox', purpose: 'work' } });
    } catch (error) {
      edit(root, (rows, save) => { const latest = rows.find(r => r.id === row.id); if (latest) save({ ...latest, error: String(error) }); });
      registrationError ??= error;
      continue;
    }
    edit(root, (rows, save) => {
      const latest = rows.find(r => r.id === row.id);
      if (latest && latest.closed === undefined && !latest.structCell)
        save({ ...latest, structCell: id, verdict: 'STRUCTURAL', priority: 'P0', decision: 'STRUCTURAL P0 repeat x' + latest.count + ' ' + id });
    });
    if (cause) causeCell.set(cause, id);
    promoted.push(id);
  }
  if (registrationError !== undefined) throw registrationError;
  return promoted;
}
/** Goals left for the conductor go in here when its lock is free by now; otherwise its next run takes them. */
function settleGoalQueue(root: string, now: number): void {
  const dir = dirOf(root);
  if (!goalQueueFiles(dir) || ledgerReadState({ dir }) === 'corrupt') return;
  const took = withConductorLock(dir, 'failure-' + process.pid, new Date(now), loadFleetConductorPolicy().lock.staleMin,
    ledger => takeGoalQueue(dir, ledger.goals, limit(root, 'goal_queue_max')));
  if (!took.ok) return;
  const { settle, ...result } = took.value;
  settle();
  debug.log('failure-inbox.goal-queue', result.bad.length ? 'unreadable' : 'taken', result);
}
/** An inbox goal by its record. When the ledger was busy the sweep saved only the board cell and the conductor read the goal from there
 *  (12-22: 19 such goals): the record has no goalId and the goal another `why`, but its name says whose it is. */
/** The repair a record follows: its goal, or the goal of the cell an older sweep wrote without a goalId. */
const repairIdOf = (row: Failure): string => row.goalId ?? row.cell ?? '';
const goalIdOf = (row: Failure): string => row.goalId ?? 'FU-RECOVERY-' + row.id;
const ownGoal = (row: Failure, goal: { why: string }): boolean => goal.why === 'failure-inbox ' + row.id || goalIdOf(row) === 'FU-RECOVERY-' + row.id;
/**
 * One repair per cause. Observe: open records whose waiting goals repair the same message (repairScope). Decide: the record that already
 * carries others stays, else the most repeated, else the oldest. Recover: the others close as `merged-into` it, and its launch names
 * them all. A goal at work takes no more cases (its worker has the text already), and a record without goalId is never the kept one.
 * A record that comes back after that repair closed opens a new incident, so a wrong grouping costs one repeat, never a lost failure.
 *
 * Each merge reads and writes the whole conductor ledger, so it runs only while `hasTime`, a refused merge counts toward `max` like a
 * done one, and a ledger somebody else holds ends the pass (the next one would be refused too). 12-22 23:51 → 12-23 02:00: every
 * RUN-DOCTOR tick spent about two minutes on 49 refused merges and had no time left to act; nothing said why.
 */
export interface FoldReport { readonly folded: string[]; readonly refused: number; readonly left: number; readonly why?: string; /** the pass itself broke (an unreadable ledger): nothing is known about what waits */ readonly failed?: true }
class LedgerBusy extends Error {}
export function foldSameCause(root: string, now: number, max: number, hasTime: () => boolean = () => true): FoldReport {
  // an unreadable ledger reads as «no goals» below, which would say «nothing to merge»
  if (ledgerReadState({ dir: dirOf(root) }) === 'corrupt') throw Error('Unreadable fleet ledger');
  const goals = readLedger({ dir: dirOf(root) }).goals, groups = new Map<string, Failure[]>(), rows = failures(root);
  for (const row of rows) {
    const goal = goals[goalIdOf(row)];
    const scope = row.kind === 'loop' || row.kind === 'other' ? repairScope(row) : null;
    if (!scope || row.closed !== undefined || row.pendingProof || row.handoff || !goal || !ownGoal(row, goal)
      || goal.pr || goal.status !== 'verified') continue;
    groups.set(scope, [...groups.get(scope) ?? [], row]);
  }
  const carries = (row: Failure) => coversOf(rows, row.id).length > 0, folded: string[] = [];
  let refused = 0, left = 0, why: string | undefined, over = false;
  for (const group of groups.values()) {
    const kept = group.filter(r => r.goalId).sort((a, b) => Number(carries(b)) - Number(carries(a)) || b.count - a.count || a.submitted - b.submitted || a.id.localeCompare(b.id))[0];
    if (kept) for (const row of group) {
      if (row === kept || carries(row)) continue;
      if (!over && !hasTime()) { over = true; why ??= 'no time left'; }
      if (over || folded.length + refused >= max) { left++; continue; }
      try { closeCleanup(row.id, 'merged-into ' + kept.id, root, now, false, {}); folded.push(row.id); }
      catch (error) { refused++; over = error instanceof LedgerBusy; why = `${row.id} into ${kept.id}: ${String((error as Error).message ?? error)}`.slice(0, 240); }
    }
  }
  const report: FoldReport = { folded, refused, left, ...(why ? { why } : {}) };
  if (folded.length || refused || left) debug.log('failure-inbox.fold', refused ? 'refused' : left ? 'partial' : 'folded', report);
  return report;
}
export function sweepPolicy(root: string) {
  return { budgetSec: limit(root, 'sweep_budget_sec'), maxRows: limit(root, 'sweep_max_rows') };
}
type SweepCursor = Record<string, { touched: number; fingerprint?: string; /** how often the sweep's time ended before this new failure was done */ cut?: number }>;
/** Which rows a sweep looks at first. A sweep takes about ten of 1,500 rows, and the oldest came first: a type error of this evening stood behind
 *  a day of old rows. Now three places of four go to rows never looked at (newest first, one of each cause before a second one of any), and the
 *  fourth to the row that waited longest, so nothing is left behind. */
export function sweepOrder(rows: readonly Failure[], seen: Readonly<Record<string, { touched: number } | undefined>>): Failure[] {
  const age = (r: Failure) => seen[r.id]?.touched ?? r.submitted, causes = new Set<string>(), first: Failure[] = [], again: Failure[] = [];
  for (const r of rows.filter(r => !seen[r.id]).sort((a, b) => b.submitted - a.submitted || a.id.localeCompare(b.id))) {
    const cause = repairScope(r) ?? r.id;
    (causes.has(cause) ? again : first).push(r); causes.add(cause);
  }
  const fresh = [...first, ...again], old = [...rows].sort((a, b) => age(a) - age(b) || a.id.localeCompare(b.id)), out = new Set<Failure>();
  for (let i = 0, f = 0, o = 0; out.size < rows.length; i++) {
    const from = i % 4 < 3 && f < fresh.length;
    out.add(from ? fresh[f++]! : old[o++]!);
  }
  return [...out];
}
export async function sweepFailures(root = elanousStateRoot(), now = Date.now(), helpers: Helpers = {}) {
  // FAIL-CLOSE-REAPS-FU-GOALS: recovery goals of failures already closed are retired before the budgeted pass.
  reapRecoveryGoals(root, failures(root));
  const clock = helpers.clock ?? (() => performance.now()), start = clock(), policy = sweepPolicy(root);
  const signal = AbortSignal.timeout(policy.budgetSec * 1000);
  // a tick that calls this keeps its own reserve for acting (kit/tick-clock): the sweep stops there too, not only at its own budget
  const expired = () => signal.aborted || clock() - start >= policy.budgetSec * 1000 || !tickHasTime();
  const file = join(root, 'failure-inbox-sweep.json');
  mkdirSync(root, { recursive: true });
  const unlock = acquireLockSync(path(root) + '.sweep', { maxTries: 1, breakDeadHolder: true, staleMs: Infinity });
  try {
    const last = readJson<{ cursor: SweepCursor; opened?: number[] }>(file), cursor = last?.cursor ?? {}, hour = 60 * minute;
    const opened = (last?.opened ?? []).filter(t => now - t < hour), old = (r: Failure) => now - r.submitted >= limit(root, 'failure_close_p50_min') * minute;
    try { promoteRepeatFailures(root, now, helpers.register); } catch (error) { console.error('RECOVERY repeat-struct', error); }
    try { settleGoalQueue(root, now); } catch (error) { console.error('RECOVERY goal queue', error); }
    const snapshot = inboxSnapshot(root);
    const goals = readLedger({ dir: dirOf(root) }).goals, merged = liveMergedPrs(root);
    const deadlines = ['failure_quick_min', 'failure_structural_min', 'failure_close_p50_min'].map(k => limit(root, k) * minute);
    const handoffMs = parse(readFileSync(join(policiesDir(), 'immune.yaml'), 'utf8')).repair_handoff.ack_after_min * minute;
    const escalationMs = limit(root, 'escalation_after_min') * minute;
    const fingerprint = (row: Failure) => createHash('sha256').update(JSON.stringify([row, goals[repairIdOf(row)],
      merged?.has(row.kind === 'pr' ? Number(row.ref?.replace('#', '')) : goals[repairIdOf(row)]?.pr ?? 0),
      deadlines.map(ms => now - row.submitted >= ms), row.routed !== undefined && now - row.routed >= handoffMs,
      row.routed !== undefined && !row.pendingProof && (row.escalationStep ?? 0) < (row.irreversible ? 3 : 2) && now - (row.escalated ?? row.routed) >= escalationMs])).digest('hex');
    const open = [...snapshot.rows.values()].filter(r => r.closed === undefined);
    // A goal that left the queue is looked at once more, whatever else stood still: the conductor may have refused it.
    const waiting = waitingGoals(dirOf(root));
    const queue = sweepOrder(open.filter(r => !r.routed || (r.queued && !waiting.has(r.goalId ?? '')) || r.status === 'new' || r.error || cursor[r.id]?.fingerprint !== fingerprint(r)), cursor);
    // SWEEP-OPENS-FEW-GOALS: the few old records that may open a goal in this sweep. One looked at within the hour goes behind the others.
    const places = Math.max(0, Math.min(limit(root, 'sweep_goals_max'), limit(root, 'sweep_goals_per_hour') - opened.length));
    const chosen = open.filter(r => old(r) && (r.status === 'new' || (r.queued && !waiting.has(r.goalId ?? ''))))
      .sort((a, b) => Number(now - (cursor[a.id]?.touched ?? -Infinity) < hour) - Number(now - (cursor[b.id]?.touched ?? -Infinity) < hour) || b.count - a.count || a.submitted - b.submitted || a.id.localeCompare(b.id)).slice(0, places), chosenIds = new Set(chosen.map(r => r.id));
    // NEW-FAILURE-KEEPS-ITS-TURN: 12-24, 9 of 66 new failures were begun as the time ran out, counted as looked at, and stood behind 1,500 old ones.
    // They come first in the next sweep. After three such ends a row waits like the others: one that never fits may not take every sweep.
    const cutOff = (r: Failure) => (cursor[r.id]?.cut ?? 0) > 0 && cursor[r.id]!.cut! < 3;
    const newest = queue.filter(r => !old(r) && (!cursor[r.id] || cutOff(r))).sort((a, b) => Number(cutOff(b)) - Number(cutOff(a)));
    queue.splice(0, queue.length, ...new Set([...newest, ...chosen, ...queue]));
    const goalRule: Helpers = { mayOpen: r => !old(r) || chosenIds.has(r.id), opened: r => { if (old(r)) { opened.push(now); checkpoint(); } },
      ...(sameInstanceRoot(root, prodInstanceRoot()) ? { prState: livePrState } : {}) };
    // One bound for rows and cells. Cells take at most a quarter of it, first: a full queue of rows would otherwise never leave them a turn.
    let retired = 0;
    try {
      if (sameInstanceRoot(root, elanousStateRoot())) retired = (await import('./backlog.js')).retireClosedRecordCells(releaseLine().working, Math.floor(policy.maxRows / 4)).length;
    } catch (error) { console.error('RECOVERY closed-record cells', error); }
    let processed = 0, next = 0, fold: FoldReport | undefined;
    const checkpoint = () => {
      const status = processed < queue.length || expired() ? 'partial' : queue.length ? 'complete' : 'skipped';
      const goalQueue = goalQueueState(dirOf(root), now);
      const result = { status, processed, eligible: queue.length, open: open.length, skipped: open.length - queue.length,
        elapsedMs: clock() - start, ...(fold && (fold.folded.length || fold.refused || fold.left || fold.failed) ? { fold } : {}),
        goalQueue: goalQueue as ReturnType<typeof goalQueueState> | null, line: `sweep: ${status} ${processed}/${queue.length}` +
          (goalQueue.waiting ? ` · ${goalQueue.waiting} goals wait for the conductor, oldest ${goalQueue.oldestMin} min` : '') };
      writeJsonAtomic(file, { at: new Date(now).toISOString(), cursor, opened, ...result });
      return result;
    };
    checkpoint();
    await Promise.all(Array.from({ length: Math.min(queue.length, limit(root, 'helpers')) }, async () => {
      while (next < queue.length) {
        if (next >= policy.maxRows - retired || expired()) break;
        const row = queue[next++]!;
        const cut = (r: Failure | undefined) => expired() && r?.status === 'new' && !old(row) ? { cut: (cursor[row.id]?.cut ?? 0) + 1 } : {};
        try {
          const ran = await runInbox(root, now, row.id, undefined, false, { ...goalRule, ...helpers, signal }, snapshot, expired);
          snapshot.refresh();
          const latest = snapshot.rows.get(row.id)!;
          cursor[row.id] = { touched: now + clock() - start, ...cut(latest),
            ...(!expired() && ran && !latest.error && latest.count === row.count ? { fingerprint: fingerprint(latest) } : {}) };
        } catch (error) { console.error('RECOVERY retry', row.id, error); cursor[row.id] = { touched: now + clock() - start, ...cut(row) }; }
        processed++;
        checkpoint();
      }
    }));
    // After the rows ran: a goal written in this very sweep folds before the next placement.
    try { fold = foldSameCause(root, now, policy.maxRows, () => !expired()); snapshot.refresh(); } catch (error) {
      fold = { folded: fold?.folded ?? [], refused: fold?.refused ?? 0, left: fold?.left ?? 0, failed: true, why: String((error as Error)?.message ?? error).slice(0, 240) };
      console.error('RECOVERY fold', error);
      debug.log('failure-inbox.fold', 'failed', fold);
    }
    for (const id of Object.keys(cursor)) if (!snapshot.rows.has(id) || snapshot.rows.get(id)!.closed !== undefined) delete cursor[id];
    const result = checkpoint();
    debug.log('failure-inbox.sweep', result.status, result);
    return result;
  } finally { unlock(); }
}
async function runInbox(root: string, now: number, only: string, proof?: string, retry = false, helpers: Helpers = {}, snapshot?: ReturnType<typeof inboxSnapshot>, expired = () => false) {
  const revise: typeof edit = (r, fn) => snapshot ? snapshot.edit(fn) : edit(r, fn);
  const { runGraph } = await import('../../graph-runner/runner.js');
  const start = Date.now(), clock = () => now + (sameInstanceRoot(root, prodInstanceRoot()) ? Date.now() - start : 0);
  let unlock, held = false;   // held: no goal now, by the sweep's own limit — that is no reason to call anybody
  try { unlock = acquireLockSync(path(root) + '.' + only, { maxTries: 1, breakDeadHolder: true, staleMs: limit(root,'failure_route_p50_min') * minute }); }
  catch (error) { if (proof) throw error; return; }
  try {
    snapshot?.refresh();
    let row = { ...(snapshot ? snapshot.rows.get(only)! : failures(root).find(r => r.id === only)!) };
    if (expired()) return;
    if (row.closed) return;
    if (row.ref === 'flow-council' && row.cell && row.routed && row.by === 'TC') {
      if (proof) {
        revise(root, (_, save) => save({ ...row, status: 'closed', closed: clock(), proof }));
        ackEscalations(root, row);
      }
      return true;
    }
    // Early routing doors also owe the reporter an actionable request for missing evidence.
    if (!proof && !hasFailureDetail(row) && row.decision !== NO_DETAIL) {
      revise(root, (rows, save) => {
        const latest = rows.find(r => r.id === only)!;
        if (latest.closed === undefined && !hasFailureDetail(latest)) save({ ...latest, decision: NO_DETAIL });
      });
      row.decision = NO_DETAIL;
    }
    // Routing overlays HEAL's taxonomy; infrastructure kinds still belong to HEAL.
    const handoff = failureHandoff(row);
    // IMMUNE-내부 문서: the body ladder is the policy's primary `to` then its `fallback` rows.
    const ladder: string[] = handoff ? [config.handoffs[handoff].to, ...(config.handoffs[handoff].fallback ?? [])] : [];
    if (ladder.some(body => typeof body !== 'string' || !body.trim())) throw Error('Invalid handoff body ladder');
    let body = ladder[0];
    const bodyName = (address: string) => leadName(address) ?? resolveOrganAlias(address);
    let destination = handoff ? bodyName(body!) : undefined;
    if (handoff || isHealFailure(row)) {
      if (handoff && !proof && row.goalId) {
        const goal = readLedger({ dir: dirOf(root) }).goals[row.goalId];
        if (goal?.greenReceipt) proof = goal.greenReceipt;
        else if (goal?.pr && liveMergedPrs(root)?.has(goal.pr)) proof = 'PR merged #' + goal.pr;
      }
      if (!handoff) {
        if (!proof && row.routed) {
          revise(root, (rows) => {
            const latest = rows.find(r => r.id === only)!;
            if (latest.closed === undefined && latest.quick === undefined) patrolRepairHandoff(root, latest, clock());
          });
          return true;
        }
        if (!proof) mail(root, row, 'HEAL', 'HEAL');
      } else {
        const delay = Math.max(1, Math.min(60, limit(root, 'failure_structural_min'))) * minute;
        if (!proof && row.handoffAt !== undefined && clock() - row.handoffAt < delay) return;
        const attempt = (row.handoffAttempt ?? 0) + 1;
        mkdirSync(join(root, 'msg'), { recursive: true });
        const store = openMsgStore(join(root, 'msg', 'messages.db'));
        try {
          // Observe: the previous attempt's recipient ack. Decide: no ack = the body is unavailable → fallback level 1;
          // an acknowledged body keeps the repair. Recover: the next attempt mails that body.
          const last = row.handoffAttempt ? store.findByProvenanceKey('failure:' + row.id + ':handoff:' + row.handoffAttempt) : null;
          if (last) body = !store.explicitAck(last.to, last.id) && ladder.length > 1 ? ladder[1]! : last.to;
          destination = bodyName(body!);
          // Stable attempt keys survive a crash between mail delivery and inbox persistence.
          if (!proof) appendOnce(store, 'failure:' + row.id + ':handoff:' + attempt, () => ({
            from: 'HEAL', to: resolveOrganAlias(body!), intent: 'request', refs: ['failure:' + row.id],
            body: `Restore ${handoff} for failure ${row.id}. Inspect with eln fail show ${row.id}; close with eln fail close ${row.id} --evidence <receipt>.`,
          }));
          for (let n = 1; n <= (row.handoffAttempt ?? 0); n++) {
            const previous = store.findByProvenanceKey('failure:' + row.id + ':handoff:' + n);
            if (previous) store.ackMessage(previous.to, previous.id, 'done');
          }
        } finally { store.close(); }
        if (!proof) Object.assign(row, { handoffTo: destination, handoffAt: clock(), handoffAttempt: attempt });
      }
      revise(root, (rows, save) => {
        const latest = rows.find(r => r.id === only)!;
        if (latest.closed !== undefined) return;
        save({ ...latest, handoffTo: row.handoffTo, handoffAt: row.handoffAt, handoffAttempt: row.handoffAttempt,
          owner: proof && row.handoffAttempt ? latest.owner : handoff && !isHealFailure(row) ? destination : 'HEAL', routed: latest.routed ?? clock(),
          decision: proof && row.handoffAttempt ? latest.decision : handoff && (proof || hasFailureDetail(latest)) ? `HEAL handoff ${handoff} -> ${destination}` : latest.decision,
          status: proof ? 'closed' : 'routed', ...(proof ? { closed: clock(), proof, closureSource: 'explicit' as const } : {}) });
      });
      if (proof) ackEscalations(root, row);
      return true;
    }
    // Loop ownership comes from the live trigger registry, not the generic repair classifier.
    // Observe: preserve the failure row; decide: registered owner; recover: one durable owner request.
    if (row.kind === 'loop' && row.ref) {
      const { openTriggerRegistry, listLiveTriggers } = await import('../../loops/trigger-registry.js');
      const db = openTriggerRegistry(root);
      let owner: string | undefined;
      try { owner = listLiveTriggers(db).find(t => t.graphId === row.ref)?.owner; }
      finally { db.close(); }
      // A row that already has a repair (cell or goal) stays with it: asking its captain too would put a second hand on it.
      if (!row.cell && !row.goalId) owner ??= bodyCaptainOwner(row);
      if (owner) {
        if (!proof) mail(root, row, owner, 'LOOP-OWNER:' + owner);
        revise(root, (rows, save) => {
          const latest = rows.find(r => r.id === only)!;
          if (latest.closed !== undefined) return;
          save({ ...latest, owner, routed: latest.routed ?? clock(),
            status: proof ? 'closed' : 'routed', ...(proof ? { closed: clock(), proof } : {}) });
        });
        if (proof) ackEscalations(root, row);
        return true;
      }
    }
    // A row promoted by its repeat count waits here for its owner: that verdict stays, on this direct path too.
    if (row.owner !== 'RECOVERY') { if (row.owner || !row.structCell) delete row.verdict; row.status = 'new'; }
    let boardWriteFailed = false;
    const stage = (fn: () => void | Promise<void>) => async () => {
      if (expired()) return { ok: true, outcome: 'done' };
      if (snapshot) {
        snapshot.refresh();
        row = { ...snapshot.rows.get(only)! };
        if (row.closed !== undefined) return { ok: true, outcome: 'done' };
      }
      const before = JSON.stringify(row);
      try { await fn(); } catch (error) { row.error = String(error); }
      if (JSON.stringify(row) !== before) revise(root, (rows, save) => {
        const latest = rows.find(r => r.id === only)!;
        if (latest.closed !== undefined) return;
        const prior = JSON.parse(before), changed = row as unknown as Record<string, unknown>;
        const current = latest as unknown as Record<string, unknown>;
        const delta = Object.fromEntries(Object.keys(row).filter(k => JSON.stringify(changed[k]) !== JSON.stringify(prior[k]) && JSON.stringify(current[k]) === JSON.stringify(prior[k])).map(k => [k, changed[k]]));
        const next = { ...latest, ...delta };
        for (const k of Object.keys(prior)) if (!(k in row) && current[k] === prior[k]) delete (next as unknown as Record<string, unknown>)[k];
        save(next);
      });
      return { ok: true, outcome: 'done' };
    };
    const result = await runGraph(join(policiesDir(), '../failure-inbox/graph.yaml'), { quiet: true, signal: helpers.signal, deps: { root, inProcessHandlers: {
      'classify-llm': stage(async () => {
        // A row promoted by its repeat count (promoteRepeatFailures) has a verdict but no owner yet: route it, keep that verdict.
        if (row.verdict && row.owner) return;
        const { verdict, priority, decision } = row;
        await classify(row, root, helpers); row.routed = clock();
        if (verdict) Object.assign(row, { verdict, priority, decision });
      }),
      act: stage(async () => {
        if (proof) { row.pendingProof = proof; linkProof(row, proof); }
        if (!proof && !hasFailureDetail(row)) { row.status = 'routed'; row.decision = NO_DETAIL; return; }
        if (row.pendingProof || !row.verdict) return;
        if (row.door && !row.receipt) try {
          row.receipt = await bounded(helpers.act?.(row) ?? remedy(root, row), helpers.signal);
          row.quick = clock();
          if (row.verdict === 'QUICK') row.pendingProof = row.receipt;
        } catch (error) { row.error = String(error); }
        helpers.signal?.throwIfAborted();
        if (expired()) return;
        if (row.verdict === 'QUICK' && !row.receipt && clock() - row.submitted >= limit(root, 'failure_quick_min') * minute) {
          row.verdict = 'BOTH';
          row.decision = 'BOTH ' + row.priority + ' ' + row.ladder + ' · QUICK overdue, launching repair';
        }
        if (!hasFailureDetail(row)) { row.status = 'routed'; row.decision = NO_DETAIL; return; }
        if (row.verdict !== 'QUICK' && joinRepair(root, row, clock())) return;
        const waits = !!row.queued && !!row.goalId && waitingGoals(dirOf(root)).has(row.goalId);
        // the conductor took the write but did not make it: a live repair of another head owned the PR — ask again
        const goal = readLedger({ dir: dirOf(root) }).goals[row.goalId ?? ''];
        const refused = !waits && !!row.queued && (!goal || (!!row.head && goal.repairHead !== row.head));
        if (!waits && !refused) delete row.queued;   // a refused one stays marked until dispatch gets it in
        if (row.verdict !== 'QUICK' && !waits && (!row.cell || row.status === 'new' || refused || retry)) {
          if (helpers.mayOpen && !helpers.mayOpen(row)) { held = true; return; }
          const pr = row.kind === 'pr' ? Number(row.ref!.replace('#', '')) : 0;
          if (pr && helpers.prState) {
            let p: { state: string; closedAt: string | null };
            try { p = helpers.prState(pr); } catch (error) {   // an old record waits for the answer; a new failure does not
              if (clock() - row.submitted >= limit(root, 'failure_close_p50_min') * minute) { held = true; throw error; }
              p = { state: 'UNREAD', closedAt: null };
            }
            const over = p.closedAt === null ? NaN : Date.parse(p.closedAt);
            if (p.state === 'MERGED') { row.pendingProof = 'PR merged #' + pr; return; }
            if (p.state === 'CLOSED') {   // nothing is left to repair in it; a report after its end keeps the record open for a person or a cause
              held = true; row.decision = 'PR closed, no repair goal';
              if ((row.lastSeen ?? row.submitted) <= over) row.pendingProof = 'pr-closed #' + pr;
              return;
            }
          }
          dispatch(root, row, new Date(clock()), retry || !!row.cell, helpers);
          helpers.opened?.(row);
        }
        row.status = 'routed';
        if (!row.door || row.receipt) delete row.error;
      }),
      watch: stage(() => {
        const goals = readLedger({ dir: dirOf(root) }).goals, merged = liveMergedPrs(root);
        const goal = goals[repairIdOf(row)];
        const pr = row.kind === 'pr' ? Number(row.ref!.replace('#', '')) : goal?.pr;
        if (goal?.greenReceipt) row.pendingProof = goal.greenReceipt;
        linkRepairPr(row, goal?.pr);
        if (goal?.status === 'placed' || goal?.pr || row.pendingProof || (pr && merged?.has(pr))) row.status = 'fixing';
        if (goal?.inboxLaunchedAt) row.launched ??= Date.parse(goal.inboxLaunchedAt);
        if (goal && !goal.pr && !goal.greenReceipt && ['failed','carded'].includes(goal.status)) row.status = 'new';
        if (pr && merged?.has(pr)) {
          // Commit the board first. A failed snapshot write leaves this incident open for the next sweep.
          if (goal && goal.pr === pr && goal.id === row.cell && row.cell === 'FU-RECOVERY-' + row.id &&
              sameInstanceRoot(root, elanousStateRoot())) {
            try {
              const embedded = goal.goal ? contractFromDocument(goal.goal) : null;
              const contract = goal.contract ?? (embedded && 'value' in embedded ? embedded.value : undefined);
              if (!contract) throw Error('Recovery goal has no contract');
              completeRecoveryRepair(goal.version, row.id, pr, contract);
            } catch (error) { boardWriteFailed = true; throw error; }
          } else if (row.goalId?.startsWith('FU-RECOVERY-') || row.cell?.startsWith('FU-RECOVERY-')) {
            // A merged PR is not proof for this incident until its own recovery cell and instance agree.
            delete row.pendingProof;
            const mismatch = !goal || goal.pr !== pr || goal.id !== row.goalId ? 'goal' :
              goal.id !== row.cell || row.cell !== 'FU-RECOVERY-' + row.id ? 'cell' : 'root';
            throw Error('Recovery ' + mismatch + ' mismatch for ' + row.id);
          }
          row.pendingProof ??= 'PR merged #' + pr;
        }
      }),
      finish: stage(() => {
        if (boardWriteFailed) return;
        const evidence = row.pendingProof;
        if (evidence && (proof || hasFailureDetail(row))) {
          // A green measurement can race placement. Retire only this incident's unplaced goal.
          if (repairIdOf(row) && /^(test green|pr-closed)/i.test(evidence)) {
            const dir = dirOf(root);
            if (ledgerReadState({ dir }) === 'corrupt') throw Error('Unreadable fleet ledger');
            const write: GoalWrite = { op: 'retire', at: new Date(now).toISOString(), id: repairIdOf(row), why: 'failure-inbox ' + row.id, summary: evidence };
            if (waitingGoals(dir).has(repairIdOf(row)) || !withConductorLock(dir, 'green-' + process.pid, new Date(now), loadFleetConductorPolicy().lock.staleMin,
              l => applyGoalWrite(l.goals, write)).ok) queueGoalWrite(dir, write);
          }
          delete row.error;
          delete row.pendingProof;
          row.proof = evidence;
          row.closed = clock();
          row.status = 'closed';
          ackEscalations(root, row);
        }
      }),
    } } });
    if (result.status !== 'done') throw Error('Failure sweep ' + result.status);
    return true;
  } finally {
    // Keep the incident lock through escalation so an in-flight remedy cannot overwrite its rung.
    try { if (!expired() && !held) escalateUnresolved(root, only, clock(), revise); } finally { unlock(); }
  }
}
// Cleanup closes bypass triage: no new graph run or repair goal is created by a close.
function closeCleanup(id: string, proof: string, root: string, now: number, dryRun: boolean, deps: CloseDeps) {
  if (!failures(root).some(r => r.id === id)) throw Error('Unknown failure');
  const unlock = acquireLockSync(path(root) + '.' + id, { maxTries: 1, breakDeadHolder: true });
  try { return edit(root, (rows, save) => {
    const row = rows.find(r => r.id === id);
    if (!row) throw Error('Unknown failure');
    // the same close again finishes one that stopped between its two writes: only the goal is still to be retired
    const resume = row.closed !== undefined && row.proof === proof;
    if (row.closed !== undefined && !resume) throw Error('Failure already closed');
    if (!resume) verifyCleanup(row, proof, rows, root, now, deps);
    const dir = dirOf(root);
    if (ledgerReadState({ dir }) === 'corrupt') throw Error('Unreadable fleet ledger');
    const retire = (goals: Record<string, { status: string; why: string; host?: string; pr?: number | null; summary?: string; at: string }>) => {
      const goal = goals[goalIdOf(row)];
      if (resume && (!goal || goal.status === 'done')) throw Error('Failure already closed');
      if (!goal) return;
      if (!ownGoal(row, goal) || !['verified', 'done', 'failed', 'carded'].includes(goal.status) || goal.host ||
          (goal.pr && proof !== 'pr-closed #' + goal.pr))
        throw Error('Recovery goal still active or owned elsewhere');
      if (!dryRun) { goal.status = 'done'; goal.summary = proof; goal.at = new Date(now).toISOString(); }
    };
    if (dryRun) { retire(readLedger({ dir }).goals); return row; }
    const closed: Failure = { ...row, status: 'closed', closed: now, proof };
    delete closed.pendingProof; delete closed.error;
    // One durable inbox revision per close, written before the ledger: after a stop in between the goal still waits, but its record is closed,
    // so it is not placed, and the same close again retires it. The other order would show a repair as done that nobody made.
    const result = withConductorLock(dir, 'close-' + process.pid, new Date(now), loadFleetConductorPolicy().lock.staleMin, l => { retire(l.goals); if (!resume) save(closed, true); });
    if (!result.ok) throw new LedgerBusy(result.busy);
    return resume ? row : closed;
  }); } finally { unlock(); }
}
export async function bulkCloseFailures(ids: string[], evidence: string, dryRun = true, root = elanousStateRoot(), now = Date.now(), deps: CloseDeps = {}) {
  if (!cleanupEvidence.test(evidence.trim())) throw Error('Bulk close requires verified cleanup evidence');
  if (!ids.length || ids.length > closePolicy().bulkMax || new Set(ids).size !== ids.length) throw Error('Empty, duplicate or oversized close batch');
  return ids.map(id => {
    try { const row = closeCleanup(id, evidence.trim(), root, now, dryRun, deps); return { id, line: row.line, evidence, status: dryRun ? 'eligible' : 'closed' }; }
    catch (error) { return { id, status: 'refused', error: String(error) }; }
  });
}
export async function closeFailure(id: string, evidence: string, root = elanousStateRoot(), now = Date.now(), deps: CloseDeps = {}) {
  if (cleanupEvidence.test(evidence.trim())) return closeCleanup(id, evidence.trim(), root, now, false, deps);
  if (!/^(PR merged #?[1-9]\d*|(?:test green|host ready)\s+\S.*)$/i.test(evidence.trim()))
    throw Error('Provide PR merged #N, test green <receipt>, host ready <receipt>, pr-closed #N, superseded-by <row|#PR>, merged-into <row>, subject-gone, test-gone <main commit> or obsolete-backfill');
  const target = failures(root).find(r => r.id === id);
  if (!target) throw Error('Unknown failure');
  if (/^host ready/i.test(evidence.trim())) verifyHostReady(target, evidence.trim(), root, now);
  if (/^host ready/i.test(evidence.trim()) && !isHealFailure(target) && target.kind !== 'loop' && target.kind !== 'other')
    throw Error('Host readiness cannot clear a test or PR failure');
  if (target.kind === 'pr' && /^PR merged/i.test(evidence.trim()) &&
      evidence.trim().match(/\d+$/)?.[0] !== target.ref?.replace('#', '')) throw Error('Wrong PR receipt');
  await runInbox(root, now, id, evidence.trim());
  const row = failures(root).find(r => r.id === id);
  if (row?.closed !== undefined) reapRecoveryGoals(root, [row]);
  if (!row || (row.closed === undefined && !row.pendingProof)) throw Error('Failure closure unavailable');
  return row;
}

export function markFailureP0(id: string, note: string, root = elanousStateRoot(), now = Date.now()) {
  edit(root, (rows, save) => {
    const row = rows.find(r => r.id === id);
    if (!row || row.closed !== undefined) return;
    save({ ...row, priority: 'P0', lastSeen: now, decision: `P0 ${note}`, evidence: `${note}\n${row.evidence ?? ''}`.slice(0, failureEvidenceMaxChars) });
  });
}

// HEAL owns infrastructure revisions; a concurrent repeat must retain its count and evidence.
export function recordHealResult(root: string, id: string, now: number, proof: string | undefined, detail: string, expectedCount: number, expectedObservationRevision = 0) {
  return edit(root, (rows, save) => {
    const row = rows.find(r => r.id === id);
    if (!row || row.closed !== undefined || failureHandoff(row) || !isHealFailure(row)) return false;
    if (row.count !== expectedCount || (row.observationRevision ?? 0) !== expectedObservationRevision) {
      proof = undefined;
      detail = (row.count !== expectedCount
        ? 'Failure repeated during repair; fresh verification required. '
        : 'Observation changed during repair; fresh verification required. ') + detail;
    }
    save({ ...row, owner: 'HEAL', quick: now, routed: row.routed ?? now, status: proof ? 'closed' : 'routed',
      ...(proof ? { closed: now, proof, closureSource: 'automatic' as const } : { error: detail }) });
    if (proof) ackEscalations(root, row);
    return !!proof;
  });
}
