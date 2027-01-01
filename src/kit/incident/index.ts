// kit/incident — INCIDENT-ONE-OWNER-CLOCK ⊕ LOOP-AGENT-V3-CLOSED-LOOP readback (대표 11-29 10:3x · 16:2x «다 너무 느립니다. 오늘 다»).
//
// S: 11-29 — watchers-check looked for 3 h and did nothing · eln OP was silent 2 h and only Claude OP's hourly check caught it ·
//    16 seats were woken and nobody checked that any of them restarted. Several supervisors see the same fault, each sends
//    its own card to «someone», and no card carries a clock (the bystander effect: the more watchers, the less anyone moves).
// C: one detection = ONE incident (the same key from several detectors merges) · exactly one named owner (none given → the
//    coordinator, and the detector is marked as an alarm-fatigue candidate) · a severity clock · an expired clock climbs the
//    ladder owner → coordinator → eln OP → 대표 card · and every action a supervisor takes reads back (assigned → claimed ·
//    woken → turn opened · request → reply/ack) — no readback by the deadline = one retry, then an incident.
// Q: what is the one shared piece the land-refusal ladder (#40846), the missing-party guard and the owner-less detector
//    refusal can all call instead of writing their own ladder?
// A: this kit, on the existing case ledger (kit/case-ledger · one row per transition · `note` rows for merges and ladder
//    steps). Policy numbers in policy.yaml. No I/O besides the ledger files and the caller's `post` / `card` ports.
//
// 세 얼굴: 관측 = `<stateRoot>/cases/<domain>.jsonl` (the incident rows: owner · holder · step · deadlineAt · detectors) ⊕
//          `<stateRoot>/incidents/readbacks.jsonl` (pending · met · retry · failed) ⊕ `incidentStats` (open · overdue · by step ·
//          ownerless detectors) / 판단 근거 = policy.yaml (ladder · clock per severity · flood caps · readback deadlines) /
//          수복과 인계 = the ladder itself: every climb is one mail to the next holder with the next deadline; the top step is
//          one 대표 card (`card` port) and the incident stays `escalated` until someone resolves it.
import fs from 'node:fs';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { appendAuditLineSafe, appendAuditSafe, auditRow, readAuditTail } from '../audit-ledger/index.js';
import { CASE_SCHEMA, casePath, readCases, type Case, type CaseRow } from '../case-ledger/index.js';
import { recipeHintLine } from '../recipe-book/index.js';
import { loadLiaisonMap, operationsEventOf } from '../liaison/index.js';
import { deliverableAddress } from '../mail-door/readers.js';
import { autoResolvePlan, parseAutoResolve, type AutoResolveFacts, type AutoResolvePolicy, type AutoResolveStep, type OpenIncident } from './auto-resolve.js';
export { autoResolvePlan, type AutoResolveFacts, type AutoResolvePolicy, type AutoResolveStep, type OpenIncident } from './auto-resolve.js';

// ── policy ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export type LadderRole = 'owner' | 'coordinator' | 'eln_op' | 'crown';
const ROLES: readonly LadderRole[] = ['owner', 'coordinator', 'eln_op', 'crown'];
export type IncidentMailKind = 'event' | 'request';
export interface IncidentMailPolicy {
  readonly defaultKind: IncidentMailKind;
  readonly actionRequiredKind: IncidentMailKind;
  readonly threadRefPrefix: string;
}
export interface OpenPrNextStepRule {
  readonly id: string;
  readonly re: RegExp;
  readonly step: string;
  readonly stepOwner: string;
  readonly stepClockMin: number;
  readonly capableRole: string;
}
export interface RunningStep {
  readonly kind: string;
  readonly who: string;
  readonly startedAt: string;
  readonly deadlineAt: string;
  readonly head?: string;
}
export interface IncidentPolicy {
  readonly domain: string;
  readonly ledgerBackupSuffixes?: readonly string[];
  readonly ladder: readonly LadderRole[];
  readonly elnOp: string;
  readonly crown: string;
  readonly clockMin: Readonly<Record<string, number>>;
  readonly defaultSeverity: string;
  readonly coordinatorDefault: string;
  readonly families: readonly { readonly re: RegExp; readonly coordinator: string }[];
  readonly flood: { readonly openPerDetectorMax: number; readonly openKindsPerDetectorMax: number; readonly mailPerTickMax: number; readonly crownPerDetectorH: number; readonly cardRetryPerTick: number };
  /** WORK-STIMULUS-FLOOD-CAP: a repeat detection of an open incident is counted in place (tally side file) · it writes a ledger row only
   *  together with merge metadata in one counter per incident; no merge notes are written. */
  readonly merge: { readonly episodeGapMin: number; readonly checkpointGrowth: number; readonly tallyKeepH: number };
  readonly readback: { readonly retry: number; readonly severity: string; readonly deadlineMin: Readonly<Record<string, number>>;
    /** OUTCOME-CHECK-ONE: this many failed readbacks of one action · target inside repeatWindowH → the issuer's coordinator owns it. */
    readonly repeatToCoordinator: number; readonly repeatWindowH: number };
  readonly ownerless: { readonly windowH: number; readonly demoteAt: number };
  /** One writer per ledger: the longest wait for the lock before a call gives up (the next tick retries). */
  readonly lockWaitMs: number;
  readonly lockPollMs?: number;
  readonly cardTimeoutMs?: number;
  /** INCIDENT-CASE-RESOLVE-VERB (12-11): a lock file with no readable pid (empty · garbage) older than this is a crashed
   *  holder's leftover and is taken over. Null = never (the pre-12-11 behavior: 12-09 21:35 → 12-11 an empty lock refused
   *  every raise · tick · resolve on the incident domain for ~48 h as «ledger busy»). */
  readonly lockStaleEmptyMs?: number | null;
  /** Auto-resolve rules (auto-resolve.ts) — null = no sweep. */
  readonly autoResolve?: AutoResolvePolicy | null;
  /** Open-PR next-step rules (e.g. baseline-failing-focused → repair or capable seat). */
  readonly openPrNextSteps?: readonly OpenPrNextStepRule[];
  /** What the CEO rung takes (matched on the incident's key and detail) · absent = everything. */
  readonly crownNeeds?: RegExp;
  /** INCIDENT-MAIL-KIND-EVENT: mail kind split (event for informational alerts · request for action-required) and thread ref prefix. */
  readonly mail: IncidentMailPolicy;
}
export const POLICY_PATH = join(import.meta.dir, 'policy.yaml');

const posNum = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
const nonNeg = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
const word = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const numMap = (v: unknown): Record<string, number> | null => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: Record<string, number> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) { const n = posNum(x); if (n === null) return null; out[k] = n; }
  return Object.keys(out).length ? out : null;
};

/** Parse policy.yaml. Every field is required — a missing one is an error, never a silent default (fail-closed). */
export function parseIncidentPolicy(text: string): { policy: IncidentPolicy | null; error: string | null } {
  const bad = (error: string) => ({ policy: null, error: `incident policy: ${error}` });
  let y: Record<string, unknown>;
  try { y = parse(text) as Record<string, unknown>; } catch (e) { return bad(`yaml ${e instanceof Error ? e.message : String(e)}`); }
  if (!y || typeof y !== 'object') return bad('not a mapping');
  const domain = word(y.domain); if (!domain || !/^[a-z][a-z0-9-]{0,62}$/u.test(domain)) return bad('domain (slug) required');
  const backupSuffixes = y.ledger_backup_suffixes;
  if (backupSuffixes !== undefined && (!Array.isArray(backupSuffixes) || !backupSuffixes.length || backupSuffixes.some(x => typeof x !== 'string' || !/^\.[1-9][0-9]*$/u.test(x)) || new Set(backupSuffixes).size !== backupSuffixes.length)) return bad('ledger_backup_suffixes must list unique numbered suffixes, newest first');
  const ladder = Array.isArray(y.ladder) ? y.ladder.filter((x): x is LadderRole => ROLES.includes(x as LadderRole)) : [];
  if (!Array.isArray(y.ladder) || ladder.length !== y.ladder.length || ladder[0] !== 'owner' || new Set(ladder).size !== ladder.length) return bad('ladder must start with owner and name each of owner · coordinator · eln_op · crown at most once');
  const elnOp = word(y.eln_op); const crown = word(y.crown); const coordinatorDefault = word(y.coordinator_default);
  if (!elnOp || !crown || !coordinatorDefault) return bad('eln_op · crown · coordinator_default required');
  const clockMin = numMap(y.clock_min); if (!clockMin) return bad('clock_min (severity → positive minutes) required');
  const defaultSeverity = word(y.default_severity); if (!defaultSeverity || !(defaultSeverity in clockMin)) return bad('default_severity must name a clock_min key');
  const families: { re: RegExp; coordinator: string }[] = [];
  for (const f of Array.isArray(y.families) ? y.families : []) {
    const m = word((f as { match?: unknown })?.match); const c = word((f as { coordinator?: unknown })?.coordinator);
    if (!m || !c) return bad('families[] needs match and coordinator');
    try { families.push({ re: new RegExp(m, 'u'), coordinator: c }); } catch { return bad(`families match ${JSON.stringify(m)} is not a regex`); }
  }
  const fl = (y.flood ?? {}) as Record<string, unknown>;
  const openPerDetectorMax = posNum(fl.open_per_detector_max); const openKindsPerDetectorMax = posNum(fl.open_kinds_per_detector_max); const mailPerTickMax = posNum(fl.mail_per_tick_max); const crownPerDetectorH = posNum(fl.crown_per_detector_h);
  const cardRetryPerTick = posNum(fl.card_retry_per_tick);
  if (!openPerDetectorMax || !openKindsPerDetectorMax || !mailPerTickMax || !crownPerDetectorH || !cardRetryPerTick) return bad('flood.open_per_detector_max · flood.open_kinds_per_detector_max · flood.mail_per_tick_max · flood.crown_per_detector_h · flood.card_retry_per_tick required');
  const mg = (y.merge ?? {}) as Record<string, unknown>;
  const episodeGapMin = posNum(mg.episode_gap_min); const checkpointGrowth = posNum(mg.checkpoint_growth); const tallyKeepH = posNum(mg.tally_keep_h);
  if (!episodeGapMin || !checkpointGrowth || checkpointGrowth <= 1 || !tallyKeepH) return bad('merge.episode_gap_min · merge.checkpoint_growth (> 1) · merge.tally_keep_h required');
  const rb = (y.readback ?? {}) as Record<string, unknown>;
  const retry = nonNeg(rb.retry); const rbSev = word(rb.severity); const deadlineMin = numMap(rb.deadline_min);
  if (retry === null || !rbSev || !(rbSev in clockMin) || !deadlineMin || !('default' in deadlineMin)) return bad('readback.retry · readback.severity (a clock_min key) · readback.deadline_min (with default) required');
  const repeatToCoordinator = posNum(rb.repeat_to_coordinator); const repeatWindowH = posNum(rb.repeat_window_h);
  if (!repeatToCoordinator || !repeatWindowH) return bad('readback.repeat_to_coordinator · readback.repeat_window_h required');
  const ol = (y.ownerless ?? {}) as Record<string, unknown>;
  const windowH = posNum(ol.window_h); const demoteAt = posNum(ol.demote_at);
  if (!windowH || !demoteAt) return bad('ownerless.window_h · ownerless.demote_at required');
  const lockWaitMs = posNum((y.lock as Record<string, unknown> | undefined)?.wait_ms); if (!lockWaitMs) return bad('lock.wait_ms required');
  const pollRaw = (y.lock as Record<string, unknown> | undefined)?.poll_ms;
  const lockPollMs = posNum(pollRaw) ?? undefined;
  if (pollRaw !== undefined && lockPollMs === undefined) return bad('lock.poll_ms must be positive milliseconds');
  const cardRaw = (y.mail as Record<string, unknown> | undefined)?.card_timeout_ms;
  const cardTimeoutMs = posNum(cardRaw) ?? undefined;
  if (cardRaw !== undefined && cardTimeoutMs === undefined) return bad('mail.card_timeout_ms must be positive milliseconds');
  const staleRaw = (y.lock as Record<string, unknown> | undefined)?.stale_empty_ms;
  const lockStaleEmptyMs = staleRaw === undefined ? null : posNum(staleRaw);
  if (staleRaw !== undefined && lockStaleEmptyMs === null) return bad('lock.stale_empty_ms must be positive milliseconds');
  const ar = parseAutoResolve(y.auto_resolve);
  if (ar.error) return bad(ar.error);
  const openPrNextSteps: OpenPrNextStepRule[] = [];
  if (y.open_pr_next_step !== undefined) {
    if (!Array.isArray(y.open_pr_next_step)) return bad('open_pr_next_step must be a list');
    for (const r of y.open_pr_next_step as Record<string, unknown>[]) {
      const id = word(r?.id); const m = word(r?.match); const step = word(r?.step);
      const stepOwner = word(r?.step_owner); const stepClockMin = posNum(r?.step_clock_min);
      const capableRole = word(r?.capable_role);
      if (!id || !m || !step || !stepOwner || !stepClockMin || !capableRole) return bad('open_pr_next_step[] needs id · match · step · step_owner · step_clock_min · capable_role');
      try { openPrNextSteps.push({ id, re: new RegExp(m, 'u'), step, stepOwner, stepClockMin, capableRole }); }
      catch { return bad(`open_pr_next_step ${id}: match is not a regex`); }
    }
  }
  const mailDoc = (y.mail && typeof y.mail === 'object' ? y.mail : null) as Record<string, unknown> | null;
  const mailKindOf = (v: unknown, fallback: IncidentMailKind): IncidentMailKind | null => {
    if (v === undefined) return fallback;
    return v === 'event' || v === 'request' ? v : null;
  };
  const defaultKind = mailKindOf(mailDoc?.default_kind, 'event');
  const actionRequiredKind = mailKindOf(mailDoc?.action_required_kind, 'request');
  const threadRefPrefix = mailDoc?.thread_ref_prefix === undefined ? 'incident:' : word(mailDoc.thread_ref_prefix);
  if (!defaultKind || !actionRequiredKind || !threadRefPrefix) return bad('mail.default_kind · mail.action_required_kind (event|request) · mail.thread_ref_prefix required');
  let crownNeeds: RegExp | undefined;
  if (y.crown_needs !== undefined) try { crownNeeds = new RegExp(String(y.crown_needs), 'iu'); } catch { return bad('crown_needs is not a regex'); }
  return { policy: { domain, ...(backupSuffixes ? { ledgerBackupSuffixes: backupSuffixes as string[] } : {}), ladder, elnOp, crown, clockMin, defaultSeverity, coordinatorDefault, families, flood: { openPerDetectorMax, openKindsPerDetectorMax, mailPerTickMax, crownPerDetectorH, cardRetryPerTick }, merge: { episodeGapMin, checkpointGrowth, tallyKeepH },
    readback: { retry, severity: rbSev, deadlineMin, repeatToCoordinator, repeatWindowH }, ownerless: { windowH, demoteAt }, lockWaitMs, lockPollMs, cardTimeoutMs, lockStaleEmptyMs, autoResolve: ar.policy, ...(openPrNextSteps.length ? { openPrNextSteps } : {}), ...(crownNeeds ? { crownNeeds } : {}),
    mail: { defaultKind, actionRequiredKind, threadRefPrefix } }, error: null };
}

export function loadIncidentPolicy(path = POLICY_PATH): { policy: IncidentPolicy | null; error: string | null } {
  try { return existsSync(path) ? parseIncidentPolicy(readFileSync(path, 'utf8')) : { policy: null, error: `incident policy: ${path} missing` }; }
  catch (e) { return { policy: null, error: `incident policy: ${e instanceof Error ? e.message : String(e)}` }; }
}

// ── ports ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** One notification the kit asks the caller to send (it never sends mail itself). */
export interface IncidentNotice {
  readonly kind: 'mail' | 'card' | 'bell';
  readonly to: string;
  readonly role: LadderRole;
  readonly key: string;
  readonly body: string;
  /** The holder's deadline — the mail's deadlineAt. Absent on the 대표 card (it has no clock above it). */
  readonly deadlineAt?: string;
  /** Dedupe key for the mail store: `incident:<key>:<episode>:<step>` — one mail per step per episode. */
  readonly dedupeKey: string;
  /** INCIDENT-MAIL-KIND-EVENT: `request` only when owner action is required, else `event` (informational, auto-consumed on delivery). */
  readonly mailKind: IncidentMailKind;
  /** True only when the recipient must take action within deadlineAt. */
  readonly actionRequired: boolean;
  /** Stable per-incident thread key (`incident:<key>`) so re-notifications and escalations group into one thread. */
  readonly threadRef: string;
}
export interface IncidentIo {
  readonly stateRoot: string;
  readonly policy: IncidentPolicy;
  /** Domain override (default policy.domain). */
  readonly domain?: string;
  /** Send one notice (mail, 대표 card, or seat bell). Absent = the caller sends the returned notices itself. */
  notify?(n: IncidentNotice): void | false;
  /** LIAISON-MAP (B): an incident opened / resolved — the live io fans it out to the liaison-map subscribers (one bus line each).
   *  Never called for a merge (the same incident folds) · fail-soft (the case row and the owner mail are the fact). */
  fanout?(e: IncidentFanout): void;
  /** INCIDENT-CASE-RESOLVE-VERB: the facts the auto-resolve sweep reads (host registry · agent KPI · readbacks). Absent = no
   *  sweep. When present, every tick sweeps BEFORE it climbs — a backlog of incidents whose cause is gone never climbs. */
  readonly facts?: AutoResolveFacts;
  /** Is this the CEO's to decide? Absent = every incident may take the CEO rung (the live io reads policy.crown_needs). */
  crownDecides?(i: Incident): boolean;
  /** Optional hook when an open-PR incident reaches its deadline: return `{ who, deadlineAt?, kind? }` to start a running
   *  next step (e.g. repair), or `null` to notify the seat that can do it / next ladder seat. */
  startNextStep?(i: Incident, rule: OpenPrNextStepRule, now: Date): { who: string; deadlineAt?: string; kind?: string } | null;
}
/** What the subscribers hear: the key, the state, the owner, the detail and the episode start (the line pair's dedupe). */
export interface IncidentFanout { readonly key: string; readonly state: 'opened' | 'resolved'; readonly owner: string; readonly detail: string; readonly since: string; readonly severity: string }

// ── incidents ───────────────────────────────────────────────────────────────────────────────────────────────────────

export interface IncidentMeta {
  readonly kind: 'incident';
  readonly severity: string;
  readonly coordinator: string;
  /** Ladder index of the current holder (0 = owner). */
  readonly step: number;
  readonly holder: string;
  readonly deadlineAt: string;
  /** Every detector that raised this key in this episode (first = the opener). */
  readonly detectors: readonly string[];
  readonly ownerBasis: 'named' | 'coordinator-fallback';
  /** Detections merged into this incident (≥ 1). */
  readonly count: number;
  readonly detail: string;
  /** Structured evidence retained alongside the bounded display detail. */
  readonly evidence?: Readonly<Record<string, unknown>>;
  /** The caller's own clock (minutes per ladder step) from its YAML — overrides the severity clock for this incident. */
  readonly clockMin?: number;
  /** Set on the 대표 rung: when the card went out · or the key of the card this one was folded into (crown flood guard). */
  readonly cardedAt?: string;
  readonly foldedInto?: string;
  /** WORK-STIMULUS-FLOOD-CAP: when the fault was last detected (merges are counted in place — `count` ⊕ this) · the episode number (a quiet gap starts the next). */
  readonly lastSeenAt?: string;
  readonly episode?: number;
  /** INCIDENT-MAIL-KIND-EVENT: true only when the owner must take action (mail kind=request + deadline monitoring). */
  readonly actionRequired?: boolean;
  readonly pendingNotices?: readonly IncidentNotice[];
  /** On a roll-up (`flood:<detector>`): what it folded so far, per kind, and the newest one. */
  readonly folded?: Folded;
  /** PR head and author seat for PR-scoped incidents, plus running next step and attempted steps on that head. */
  readonly head?: string;
  readonly author?: string;
  readonly runningStep?: RunningStep | null;
  readonly attemptedSteps?: readonly string[];
  readonly handedToAuthor?: boolean;
}
export interface Folded { readonly kinds: Readonly<Record<string, number>>; readonly newest: string; readonly at: string }
export interface Incident { readonly key: string; readonly state: Case['state']; readonly owner: string; readonly detectedAt: string; readonly updatedAt: string; readonly meta: IncidentMeta; readonly history: Case['history'] }

const currentIncidentOwner = (owner: string): string => {
  if (owner.toUpperCase() !== 'OPC') return owner;
  try { return deliverableAddress(owner); } catch { return owner; }
};
const asIncident = (c: Case): Incident | null => {
  if (c.meta?.kind !== 'incident') return null;
  const owner = currentIncidentOwner(c.owner);
  const meta = c.meta as unknown as IncidentMeta;
  return { key: c.id, state: c.state, owner, detectedAt: c.detectedAt, updatedAt: c.updatedAt,
    meta: { ...meta, holder: currentIncidentOwner(meta.holder), coordinator: currentIncidentOwner(meta.coordinator) }, history: c.history };
};
const domainOf = (io: IncidentIo): string => io.domain ?? io.policy.domain;
const backupsOf = (io: Pick<IncidentIo, 'policy'>): readonly string[] => io.policy.ledgerBackupSuffixes?.length ? io.policy.ledgerBackupSuffixes : loadIncidentPolicy().policy?.ledgerBackupSuffixes ?? [];
/** DSP-ACT-HOT-PATH: process-wide count ⊕ wall ms of incident-ledger reads (every raise · tick · readback failure folds the
 *  whole ledger once) — a loop-agent tick reports its own delta (last-tick budget.actSteps.incidentReads) · observation only. */
const readStats = { n: 0, ms: 0 };
export const incidentReadStats = (): { readonly n: number; readonly ms: number } => ({ ...readStats });
export const readIncidents = (io: Pick<IncidentIo, 'stateRoot' | 'policy' | 'domain'>): Incident[] => readIncidentsWithTally(io, readTally(io));
function readIncidentsWithTally(io: Pick<IncidentIo, 'stateRoot' | 'policy' | 'domain'>, tally: TallyFile): Incident[] {
  const t0 = performance.now();
  try {
    return readCases(io.stateRoot, domainOf(io as IncidentIo), 5000, backupsOf(io)).map(asIncident).filter((x): x is Incident => x !== null).map(i => withTally(i, tally[i.key]));
  }
  finally { readStats.n += 1; readStats.ms += performance.now() - t0; }
}

// ── WORK-STIMULUS-FLOOD-CAP · in-place merge tally ───────────────────────────────────────────────────────────────────
// 12-15: `flood:WORK-STIMULUS-PULL` took one ledger row per repeat detection (57,913 notes · 36 MB). A repeat of an open incident is
// now counted in place: `<stateRoot>/incidents/<domain>.tally.json` holds {count · lastAt · rowCount} per open case (keyed by key,
// pinned to the case's detectedAt so a reopened case starts clean). Merge metadata is persisted with the counter.
// readIncidents overlays it on the folded case, without overriding a later ladder step.
interface TallyEntry { readonly at: string; readonly count: number; readonly lastAt: string; readonly rowCount: number; readonly folded?: Folded; readonly mergeMeta?: Partial<IncidentMeta>; readonly step?: number }
type TallyFile = Record<string, TallyEntry>;
const tallyPath = (io: Pick<IncidentIo, 'stateRoot' | 'policy' | 'domain'>): string => join(io.stateRoot, 'incidents', `${domainOf(io as IncidentIo)}.tally.json`);
let tallyReads = 0;
/** Process-wide count of tally reads, including failed reads. */
export const incidentTallyReads = (): number => tallyReads;
function readTally(io: Pick<IncidentIo, 'stateRoot' | 'policy' | 'domain'>): TallyFile {
  tallyReads += 1;
  try {
    const v = JSON.parse(readFileSync(tallyPath(io), 'utf8')) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('incident tally is not an object');
    return v as TallyFile;
  } catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw err; }
}
const tallyFor = (t: TallyEntry | undefined, inc: Pick<Incident, 'detectedAt'>): TallyEntry | undefined => (t && t.at === inc.detectedAt && Number.isFinite(t.count) ? t : undefined);
function withTally(inc: Incident, entry: TallyEntry | undefined): Incident {
  const t = tallyFor(entry, inc);
  if (!t) return inc;
  const mergeMeta = { ...t.mergeMeta };
  if (t.step !== inc.meta.step) delete mergeMeta.deadlineAt;
  return { ...inc, updatedAt: t.lastAt > inc.updatedAt ? t.lastAt : inc.updatedAt, meta: { ...inc.meta, ...mergeMeta, count: Math.max(inc.meta.count, t.count), lastSeenAt: t.lastAt,
    ...(t.folded ? { folded: t.folded, detail: foldedDetail(inc.meta.detectors[0]!, t.folded) } : {}) } };
}

/** INCIDENT-FLOOD-NEVER-MUTES-NEW-KIND: the kind of fault a key names — its first word, without numbers, dates and ids
 *  (`rail-failed:2026-12-20…` → `rail-failed` · `guardian-spot-slots-2026-12-22` → `guardian-spot-slots-#-#-#`). */
export const incidentKind = (key: string): string => key.split(/[:@]/u, 1)[0]!.replace(/[a-z0-9]*\d[a-z0-9]*/giu, '#');
const FOLDED_REST = '(other)';
function foldInto(prev: Folded | undefined, key: string, at: string, kindsMax: number): Folded {
  const own = incidentKind(key); const seen = prev?.kinds ?? {};
  const kind = own in seen || Object.keys(seen).length < kindsMax ? own : FOLDED_REST; // the tally stays small whatever a detector invents
  return { kinds: { ...seen, [kind]: (seen[kind] ?? 0) + 1 }, newest: key, at };
}
function foldedDetail(by: string, f: Folded): string {
  // every kind is named (their number is bounded by flood.open_kinds_per_detector_max): only a long name is shortened, and not when two would then read the same
  const head = (k: string): string => k.length > 48 ? k.slice(0, 47) : k;
  const heads = Object.keys(f.kinds).map(head);
  const label = (k: string): string => k.length <= 48 || heads.filter(h => h === head(k)).length > 1 ? k : `${head(k)}…`;
  const kinds = Object.entries(f.kinds).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${label(k)} ${n}`).join(' · ');
  return `${by} 가 같은 종류의 미해결 사건을 쥔 채 새 감지를 올린다(접음) · 최신 ${f.newest.slice(0, 120)} ${f.at} · 접힌 수 ${kinds}`;
}
/** In-lock: atomically replace counter entries. Open incidents retain their counters regardless of age. */
function applyTally(io: IncidentIo, sets: ReadonlyMap<string, TallyEntry>, file: TallyFile): boolean {
  // Open incidents may outlive the retention window; their merge metadata is authoritative.
  const next: TallyFile = { ...file };
  for (const [k, v] of sets) next[k] = v;
  const path = tallyPath(io); const tmp = `${path}.${process.pid}.tmp`;
  try { writeFileSync(tmp, JSON.stringify(next)); renameSync(tmp, path); return true; } catch { try { unlinkSync(tmp); } catch { /* none */ } return false; }
}

// ── one writer at a time per ledger (Terra #40850 r1: two supervisors raising the same key in the same instant both read
// «absent» and both opened — two mails, a lost detector). An exclusive lock file per ledger holding the holder's pid ·
// re-entrant in-process · taken over only when that pid is gone (r2: never from a live holder) · bounded wait in every
// branch (r2: an unwritable dir must not spin) — busy → the caller's next tick retries the same detection.
const held = new Set<string>();
let cleanupInstalled = false;
const sleeper = new Int32Array(new SharedArrayBuffer(4));

function releaseOwned(path: string): void {
  try {
    if (readFileSync(path, 'utf8').trim() === String(process.pid)) unlinkSync(path);
  } catch { /* already gone */ }
}

function releaseHeld(): void {
  for (const path of held) releaseOwned(path);
}

function stopFor(signal: 'SIGTERM' | 'SIGINT'): void {
  releaseHeld();
  const handle = signal === 'SIGTERM' ? stopForTerm : stopForInt;
  if (process.listenerCount(signal) === 1) {
    process.off(signal, handle);
    process.kill(process.pid, signal);
  }
}
const stopForTerm = () => stopFor('SIGTERM');
const stopForInt = () => stopFor('SIGINT');
function holderAlive(path: string): boolean | null {
  let pid: number;
  try { pid = Number(readFileSync(path, 'utf8').trim()); } catch { return null; } // vanished or unreadable → retry the open
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}
/** True when the lock file holds no readable pid and is older than `staleMs` (a holder that died between open and write). */
function emptyStale(path: string, staleMs: number | null): boolean {
  if (staleMs === null) return false;
  try {
    const pid = Number(readFileSync(path, 'utf8').trim());
    if (Number.isInteger(pid) && pid > 0) return false;
    return Date.now() - statSync(path).mtimeMs > staleMs;
  } catch { return false; }
}
function withLock<T>(path: string, lock: { readonly lockWaitMs: number; readonly lockPollMs?: number; readonly lockStaleEmptyMs?: number | null }, fn: () => T, onBusy: () => T): T {
  const waitMs = lock.lockWaitMs; const staleMs = lock.lockStaleEmptyMs ?? null;
  if (held.has(path)) return fn();
  try { mkdirSync(join(path, '..'), { recursive: true }); } catch { /* the open below reports it */ }
  const until = performance.now() + waitMs;
  const pollMs = lock.lockPollMs ?? waitMs;
  let delay = pollMs;
  while (true) {
    let fd: number;
    try { fd = openSync(path, 'wx'); }
    catch {
      const left = until - performance.now();
      if (left <= 0) return onBusy();
      const alive = holderAlive(path);
      if (alive === false || (alive === null && emptyStale(path, staleMs))) {
        try {
          const owner = readFileSync(path, 'utf8');
          const stale = alive === false ? holderAlive(path) === false : emptyStale(path, staleMs);
          if (stale && readFileSync(path, 'utf8') === owner) {
            unlinkSync(path);
            continue;
          }
        } catch { /* another taker won, or the file is unwritable */ }
      }
      Atomics.wait(sleeper, 0, 0, Math.min(left, delay));
      delay *= 2;
      continue;
    }
    // A signal callback cannot run while synchronous I/O blocks the event loop. Keep this section
    // short. If forced termination bypasses finally, a waiter reclaims a dead PID within its bounded wait.
    if (!cleanupInstalled) {
      cleanupInstalled = true;
      process.on('exit', releaseHeld);
      process.on('SIGTERM', stopForTerm);
      process.on('SIGINT', stopForInt);
    }
    held.add(path);
    try {
      try { writeSync(fd, String(process.pid)); }
      catch {
        try { unlinkSync(path); } catch { /* an empty stale lock can be recovered */ }
        return onBusy();
      }
      return fn();
    } finally {
      releaseOwned(path);
      held.delete(path);
      closeSync(fd);
    }
  }
}
const ledgerLock = (stateRoot: string, name: string): string => join(stateRoot, 'incidents', `${name}.lock`);
function fileVersion(path: string): string | undefined {
  const stat = fs.statSync(path, { bigint: true, throwIfNoEntry: false });
  return stat && `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

/** Plan and serialize outside the lock. A changed ledger invalidates the plan before any append. */
function transact<T>(io: IncidentIo, plan: (current: readonly Incident[], append: (row: CaseRow) => number, count: (key: string, entry: TallyEntry) => void, tally: TallyFile) => (written: readonly boolean[]) => T, busy: T): T {
  const domain = domainOf(io);
  const path = casePath(io.stateRoot, domain);
  const lock = ledgerLock(io.stateRoot, domain);
  const until = performance.now() + io.policy.lockWaitMs;
  do {
    const version = `${fileVersion(path)}|${fileVersion(tallyPath(io))}`;
    const lines: string[] = [];
    const counted = new Map<string, TallyEntry>();
    const tally = readTally(io);
    const finish = plan(readIncidentsWithTally(io, tally), row => lines.push(JSON.stringify(auditRow(CASE_SCHEMA, { ...row }))) - 1, (key, entry) => { counted.set(key, entry); }, tally);
    if (!lines.length && !counted.size) return finish([]);
    const committed = withLock<{ written: boolean[] | null } | null>(lock, { ...io.policy, lockWaitMs: Math.max(0, until - performance.now()) },
      () => {
        if (`${fileVersion(path)}|${fileVersion(tallyPath(io))}` !== version) return null;
        const written: boolean[] = [];
        for (const line of lines) {
          const ok = appendAuditLineSafe(path, line);
          written.push(ok);
          if (!ok) break; // Later rows may depend on an earlier card or transition.
        }
        if (counted.size && written.length === lines.length && written.every(Boolean) && !applyTally(io, counted, tally)) return { written: null };
        return { written };
      },
      () => ({ written: null }));
    if (committed?.written) return finish(committed.written);
    if (committed) return busy;
  } while (performance.now() < until);
  return busy;
}

/** The transition and its pending notice share one durable row. ACK only after the unlocked port accepts it. */
function sendNotices(io: IncidentIo, notices: readonly IncidentNotice[], now: Date): void {
  if (!io.notify) return;
  const sent = new Set<string>();
  for (const notice of notices) {
    try { if (io.notify(notice) !== false) sent.add(notice.dedupeKey); } catch { /* next tick retries this key */ }
  }
  if (!sent.size) return;
  transact(io, (current, append) => {
    for (const inc of current) {
      const pending = inc.meta.pendingNotices;
      if (!pending?.some(n => sent.has(n.dedupeKey))) continue;
      append({ id: inc.key, domain: domainOf(io), state: inc.state, note: true, at: now.toISOString(),
        by: 'incident:notify', why: 'notice accepted', meta: { pendingNotices: pending.filter(n => !sent.has(n.dedupeKey)) } });
    }
    return () => undefined;
  }, undefined);
}


const SEAT_RE = /^[A-Za-z][A-Za-z0-9._:-]{0,63}$/u;
const clockOf = (p: IncidentPolicy, sev: string): number => p.clockMin[sev] ?? p.clockMin[p.defaultSeverity]!;
/** The incident's clock: its own (raise `clockMin`) else its severity's. */
const clockFor = (p: IncidentPolicy, m: Pick<IncidentMeta, 'severity' | 'clockMin'>): number => m.clockMin ?? clockOf(p, m.severity);
const sevRank = (p: IncidentPolicy, sev: string): number => clockOf(p, sev); // a shorter clock = more severe
const iso = (ms: number): string => new Date(ms).toISOString();
const hhmm = (s: string): string => s.slice(11, 16);

/** The coordinator above `owner`: the caller's · the first family rule · the default — never the owner itself (→ eln OP). */
export function coordinatorOf(p: IncidentPolicy, owner: string, named?: string | null): string {
  const fam = p.families.map(f => { const m = f.re.exec(owner); return m ? f.coordinator.replace(/\$(\d)/gu, (_, i: string) => m[Number(i)] ?? '') : null; }).find(x => !!x);
  return [named, fam, p.coordinatorDefault].find((x): x is string => !!x && x !== owner) ?? p.elnOp;
}

/** MAIL-READER-REGISTRY-ONE — the eln_op rung names a body that reads mail: an `eln_op` a policy still writes as a reader-less
 *  address (land-steward policies `eln_op: CLAUDE-OP` · 106 unread/day) climbs to the registry's owner instead (OP · its COS door). */
function elnOpAddress(p: IncidentPolicy): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rr = require('../mail-door/readers.js') as typeof import('../mail-door/readers.js');
    return rr.deliverableAddress(p.elnOp);
  } catch { return p.elnOp; }
}

/** The address holding ladder step `i` of an incident. */
function addressAt(p: IncidentPolicy, i: number, owner: string, coordinator: string): string {
  const role = p.ladder[i]!;
  return role === 'owner' ? owner : role === 'coordinator' ? coordinator : role === 'eln_op' ? elnOpAddress(p) : p.crown;
}
/** The next step above `step` whose address differs from the current holder (a step naming the same seat is skipped). */
function nextStep(p: IncidentPolicy, step: number, owner: string, coordinator: string): number | null {
  const cur = addressAt(p, step, owner, coordinator);
  for (let i = step + 1; i < p.ladder.length; i++) if (p.ladder[i] === 'crown' || addressAt(p, i, owner, coordinator) !== cur) return i;
  return null;
}

function noticeKey(inc: Pick<Incident, 'key' | 'detectedAt'>, step: number): string {
  return `incident:${inc.key}:${inc.detectedAt}:${step}`;
}

function isSelfOwnedIncident(inc: { owner: string; meta: { detectors: readonly string[] } }): boolean {
  const opener = inc.meta.detectors[0];
  return Boolean(opener && inc.owner.trim().toUpperCase() === opener.trim().toUpperCase());
}

function noticeFor(p: IncidentPolicy, inc: Incident, step: number, climbed: boolean, crownDecides?: (i: Incident) => boolean): IncidentNotice {
  const role = p.ladder[step]!;
  const to = addressAt(p, step, inc.owner, inc.meta.coordinator);
  const next = nextStep(p, step, inc.owner, inc.meta.coordinator);
  const nextTo = next === null || (p.ladder[next] === 'crown' && crownDecides && !crownDecides(inc)) ? null : addressAt(p, next, inc.owner, inc.meta.coordinator);
  const who = inc.meta.ownerBasis === 'coordinator-fallback' ? `책임자 없는 감지(${inc.meta.detectors[0]}) → 조율자 ${inc.owner}` : `책임자 ${inc.owner}`;
  const dedupeKey = noticeKey(inc, step);
  const head = `[사건 ${inc.key} · ${inc.meta.severity}${climbed ? ` · 상향 ${step}/${p.ladder.length - 1} ${role}` : ''}]`;
  const seen = `감지 ${inc.meta.detectors.join('·')}${inc.meta.count > 1 ? ` (${inc.meta.count}회 병합)` : ''}`;
  // RECIPE-BOOK — the recipe for this incident key (graphs/recipes · signal incident:<key prefix>) rides the card (fail-open: none).
  const recipe = recipeHintLine([{ source: 'incident', value: inc.key }]);
  const rx = recipe ? ` · ${recipe}` : '';
  const actionRequired = inc.meta.actionRequired === true;
  const mailKind: IncidentMailKind = actionRequired ? p.mail.actionRequiredKind : p.mail.defaultKind;
  const threadRef = `${p.mail.threadRefPrefix}${inc.key}`;
  if (role === 'crown') return { kind: 'card', to, role, key: inc.key, dedupeKey, mailKind, actionRequired, threadRef,
    body: `${head} ${inc.meta.detail} — ${[...new Set(p.ladder.slice(0, step).map((_, i) => addressAt(p, i, inc.owner, inc.meta.coordinator)))].join(' → ')} 모두 시계 안에 움직이지 않았다 · ${who} · ${seen} · CEO 결정 필요${rx}` };
  // INCIDENT-SELF-OWNER-ROUTE: when the detector is also the owner at step 0, ring its bell instead of writing self-mail.
  const kind: IncidentNotice['kind'] = role === 'owner' && isSelfOwnedIncident(inc)
    && !inc.key.startsWith('readback:') && !inc.key.startsWith('unmeasured:') ? 'bell' : 'mail';
  return { kind, to, role, key: inc.key, dedupeKey, deadlineAt: inc.meta.deadlineAt, mailKind, actionRequired, threadRef,
    body: `${head} ${inc.meta.detail} — ${who}${climbed ? ` 가 시계 안에 움직이지 않아 ${to} 에게 넘어왔다` : ''} · ${seen} · 시계 ${clockFor(p, inc.meta)}분(${hhmm(inc.meta.deadlineAt)}Z)${nextTo ? ` 만료 → ${nextTo}` : ''} · 닫기 = 원인 정상화 후 resolve${rx}` };
}

export interface RaiseInput {
  /** The incident key — the same key from any detector is the same incident (merge). Detector-independent: name the fault, not the watcher. */
  readonly key: string;
  /** The named owner (exactly one seat). Absent / empty → the coordinator owns it and the detector is marked owner-less. */
  readonly owner?: string | null;
  readonly severity?: string;
  readonly detail: string;
  readonly evidence?: IncidentMeta['evidence'];
  /** The detector (supervisor / loop agent / graph) raising it. */
  readonly by: string;
  /** The owner's coordinator, when the caller knows it (the cell's coordinator · the seat family) — else policy.families. */
  readonly coordinator?: string | null;
  readonly refs?: readonly string[];
  /** The caller's own clock from its YAML (minutes per ladder step) — e.g. land-graph's incident.clock_min. Absent = severity clock. */
  readonly clockMin?: number;
  /** The opening row's reason (default «owner X (named) · coordinator Y»). */
  readonly why?: string;
  /** INCIDENT-MAIL-KIND-EVENT: true only when the recipient must take action (mail kind=request + deadline); default false (kind=event). */
  readonly actionRequired?: boolean;
}
export interface RaiseResult {
  readonly incident: Incident | null;
  /** opened = a new incident · merged = joined an unresolved one · flooded = folded into the detector's roll-up · refused = bad input / write failed */
  readonly outcome: 'opened' | 'merged' | 'flooded' | 'refused';
  readonly notices: readonly IncidentNotice[];
  readonly error?: string;
}

// Keep notification routing independent from return-shape details: only a newly persisted incident gets a ledger bell.
const newlyOpenedIncidents = new WeakSet<Incident>();

/** Raise one detection. A repeated detection merges into the open incident. */
export function raise(io: IncidentIo, input: RaiseInput, now: Date): RaiseResult {
  return raiseWithDelivery(io, input, now, send => send());
}

/** INCIDENT-RAISE-BATCH: many detections of one tick in one ledger read and one append. The same decisions as raising them one by one — each
 *  sees the ones before it (flood guard · repeat count). 12-22: a supply-hole sweep folded the 25 MB ledger once per hole, about 3,000
 *  times, and took 256 s of the fed snapshot's 300 s limit: the KPI snapshot was stale for nine hours. */
export function raiseAll(io: IncidentIo, inputs: readonly RaiseInput[], now: Date): RaiseResult[] {
  if (!inputs.length) return [];
  const results = transact<RaiseResult[]>(io, (current, append, count, snapshot) => {
    const all = [...current]; const at = new Map(all.map((i, n) => [i.key, n])); const tally = { ...snapshot };
    let rows = 0;
    const add = (row: CaseRow): number => { const n = append(row); rows = n + 1; return n; };
    const tallied = (key: string, entry: TallyEntry): void => { tally[key] = entry; count?.(key, entry); };
    const finishes = inputs.map(input => {
      const finish = planRaise(io, input, now, all, add, tallied, tally);
      const planned = finish(new Array<boolean>(rows).fill(true)).incident;
      if (planned) { const n = at.get(planned.key); if (n === undefined) at.set(planned.key, all.push(planned) - 1); else all[n] = planned; }
      return finish;
    });
    return written => finishes.map(finish => finish(written));
  }, inputs.map(() => ({ incident: null, outcome: 'refused', notices: [], error: 'ledger busy' })));
  const notices = results.flatMap(r => r.notices);
  if (notices.length) sendNotices(io, notices, now);
  for (const { incident } of results) if (incident && newlyOpenedIncidents.has(incident)) announce(io, incident);
  return results;
}

function announce(io: IncidentIo, inc: Incident): void {
  try { io.fanout?.({ key: inc.key, state: 'opened', owner: inc.owner, detail: inc.meta.detail, since: inc.detectedAt, severity: inc.meta.severity }); } catch { /* fail-soft */ }
}

function raiseWithDelivery(io: IncidentIo, input: RaiseInput, now: Date, deliver: (send: () => void) => void): RaiseResult {
  const result = transact<RaiseResult>(io, (current, append, count, tally) => planRaise(io, input, now, current, append, count, tally),
    { incident: null, outcome: 'refused', notices: [], error: 'ledger busy' });
  const inc = result.incident;
  if (inc && result.notices.length) deliver(() => sendNotices(io, result.notices, now));
  if (inc && newlyOpenedIncidents.has(inc)) announce(io, inc);
  return result;
}

function planRaise(io: IncidentIo, input: RaiseInput, now: Date, all: readonly Incident[], append: (row: CaseRow) => number, count: (key: string, entry: TallyEntry) => void = () => undefined, tally?: TallyFile): (written: readonly boolean[]) => RaiseResult {
  const p = io.policy; const domain = domainOf(io);
  const refused = (error: string): (() => RaiseResult) => () => ({ incident: null, outcome: 'refused', notices: [], error });
  if (!input.key || input.key.length > 200) return refused('key required (≤ 200 chars)');
  if (!input.by || !SEAT_RE.test(input.by)) return refused('by (detector address) required');
  const severity = input.severity ?? p.defaultSeverity;
  if (!(severity in p.clockMin)) return refused(`severity ${JSON.stringify(severity)} is not in clock_min`);
  if (input.clockMin !== undefined && !(Number.isFinite(input.clockMin) && input.clockMin > 0)) return refused('clockMin must be positive minutes');
  const named = input.owner && SEAT_RE.test(input.owner.trim()) ? input.owner.trim() : null;
  const at = now.toISOString();
  const cur = all.find(i => i.key === input.key && i.state !== 'resolved');
  if (cur) {
    // merge: one more detection of the same fault — no new incident, no new mail. A more severe detection shortens the clock.
    // Count and merge facts are committed together to the incident counter, without merge notes.
    const sharper = sevRank(p, severity) < sevRank(p, cur.meta.severity);
    const deadline = sharper ? iso(Math.min(Date.parse(cur.meta.deadlineAt), now.getTime() + clockOf(p, severity) * 60_000)) : cur.meta.deadlineAt;
    const total = cur.meta.count + 1;
    const lastSeen = Date.parse(cur.meta.lastSeenAt ?? cur.updatedAt);
    const newEpisode = Number.isFinite(lastSeen) && now.getTime() - lastSeen > p.merge.episodeGapMin * 60_000;
    const newDetector = !cur.meta.detectors.includes(input.by);
    const tallied = tallyFor((tally ?? readTally(io))[cur.key], cur);
    const episode = newEpisode ? (cur.meta.episode ?? 1) + 1 : cur.meta.episode;
    const meta: Partial<IncidentMeta> = { count: total, lastSeenAt: at, ...(episode !== undefined ? { episode } : {}),
      detectors: newDetector ? [...cur.meta.detectors, input.by] : cur.meta.detectors,
      severity: sharper ? severity : cur.meta.severity, deadlineAt: deadline,
      ...(input.key.startsWith('elan-contradiction:') ? { detail: input.detail.slice(0, 400) } : {}),
      ...(input.actionRequired || cur.meta.actionRequired ? { actionRequired: true } : {}) };
    count(cur.key, { at: cur.detectedAt, count: total, lastAt: at, rowCount: tallied?.rowCount ?? cur.meta.count,
      mergeMeta: meta, step: cur.meta.step });
    return () => ({ incident: { ...cur, updatedAt: at, meta: { ...cur.meta, ...meta } }, outcome: 'merged', notices: [] });
  }
  // Flood guard: a noisy detector folds further keys of kinds it already holds into one roll-up incident.
  // New kinds open under their own names until the open-kind limit is reached, even when the detector is noisy.
  const mine = input.key.startsWith('flood:') ? [] : all.filter(i => i.state !== 'resolved' && i.meta.detectors[0] === input.by && !i.key.startsWith('flood:'));
  // Only repeat observations within the quiet-episode window contribute to the flood threshold.
  // Kinds still come from all open incidents, independently of their recent activity.
  const recent = mine.filter(i => {
    const seen = i.meta.lastSeenAt && Date.parse(i.meta.lastSeenAt);
    return typeof seen === 'number' && Number.isFinite(seen) && seen <= now.getTime() && seen >= now.getTime() - p.merge.episodeGapMin * 60_000;
  });
  const kinds = new Set(mine.map(i => incidentKind(i.key)));
  if (!input.key.startsWith('flood:') && (kinds.size >= p.flood.openKindsPerDetectorMax ||
      (recent.length >= p.flood.openPerDetectorMax && kinds.has(incidentKind(input.key))))) {
    const key = `flood:${input.by}`;
    const open = all.find(i => i.key === key && i.state !== 'resolved');
    const folded = foldInto(open && tallyFor((tally ?? readTally(io))[key], open)?.folded, input.key, at, p.flood.openKindsPerDetectorMax);
    if (!open) count(key, { at, count: 1, lastAt: at, rowCount: 1, folded });
    const finish = planRaise(io, { key, owner: input.by, severity, by: input.by, refs: input.refs, actionRequired: input.actionRequired,
      detail: foldedDetail(input.by, folded) }, now, all, append, (k, entry) => count(k, { ...entry, folded }), tally);
    return written => { const r = finish(written); return { ...r, outcome: r.outcome === 'refused' ? 'refused' : 'flooded' }; };
  }
  // Flood roll-ups belong to the detector; other registered kinds use the operations ledger.
  const map = input.key.startsWith('flood:') ? null : loadLiaisonMap();
  const mapped = map ? operationsEventOf(map, input.key)?.owner : undefined;
  const candidate = mapped ?? named ?? coordinatorOf(p, input.by, input.coordinator);
  // Resolve retired / reader-less owners through the shipped mail-reader registry before persisting the incident.
  // OPC is a probe address, not a liaison-map actor; when it is not live, its registry owner is OP.
  const owner = candidate.toUpperCase() === 'OPC' ? deliverableAddress(candidate) : candidate;
  const coordinator = coordinatorOf(p, owner, input.coordinator);
  const clock = input.clockMin ?? clockOf(p, severity);
  const deadlineAt = iso(now.getTime() + clock * 60_000);
  const evHead = typeof input.evidence?.head === 'string' && input.evidence.head.trim() ? input.evidence.head.trim() : undefined;
  const refHead = input.refs?.find(r => /^[0-9a-f]{12,40}$/iu.test(r));
  const head = evHead ?? refHead;
  const author = typeof input.evidence?.author === 'string' && SEAT_RE.test(input.evidence.author.trim()) ? input.evidence.author.trim() : undefined;
  const meta: IncidentMeta = { kind: 'incident', severity, coordinator, step: 0, holder: owner, deadlineAt, detectors: [input.by], ownerBasis: named || mapped ? 'named' : 'coordinator-fallback', count: 1, detail: input.detail.slice(0, 400),
    ...(input.evidence ? { evidence: input.evidence } : {}),
    ...(head ? { head } : {}),
    ...(author ? { author } : {}),
    ...(input.clockMin !== undefined ? { clockMin: input.clockMin } : {}),
    ...(input.actionRequired ? { actionRequired: true } : {}) };
  const why = input.why ?? (mapped ? `owner ${owner} (operations mapping) · coordinator ${coordinator}` : named ? `owner ${owner} (named) · coordinator ${coordinator}` : `no owner named by ${input.by} → coordinator ${owner}`);
  const prior = all.find(i => i.key === input.key);
  const inc: Incident = { key: input.key, state: 'detected', owner, detectedAt: at, updatedAt: at, meta,
    history: [...(prior?.history ?? []), { state: 'detected', at, by: input.by, why }] };
  const notice = noticeFor(p, inc, 0, false, io.crownDecides);
  // OP is the ordinary self-notification sink; keep that suppression, while readback failures must still reach OP.
  const ordinaryOpSelf = owner.toUpperCase() === 'OP' && input.by.toUpperCase() === 'OP'
    && !input.key.startsWith('readback:') && !input.key.startsWith('unmeasured:');
  // Flood roll-ups wait for their timed escalation so a noisy detector gets one request, not an opening notice plus a request.
  const suppressOpeningNotice = ordinaryOpSelf || input.key.startsWith('flood:');
  const notices = suppressOpeningNotice ? [] : [notice];
  const pendingNotices = io.notify && !suppressOpeningNotice ? [notice] : [];
  const row = append({ domain, id: inc.key, state: inc.state, at, subject: input.detail.slice(0, 160), owner,
    slaMin: clock, by: input.by, why, refs: input.refs, meta: { ...meta, pendingNotices } });
  newlyOpenedIncidents.add(inc);
  return written => written[row] ? { incident: inc, outcome: 'opened', notices } : refused('ledger write failed')();
}

export interface TickResult {
  readonly climbed: readonly string[];
  readonly carded: readonly string[];
  /** Expired clocks left for the next tick (mail_per_tick_max reached). */
  readonly deferred: readonly string[];
  /** Incidents the pre-climb auto-resolve sweep closed (their cause is gone). */
  readonly autoResolved?: readonly string[];
  /** Crown notices held for confirmed recoveries awaiting a durable sweep row. */
  readonly crownDeferredForRecovery?: readonly AutoResolveStep[];
  readonly notices: readonly IncidentNotice[];
}

/** In-lock: the undelivered cards tried longest ago (never tried first), as many as the policy allows, and the note of this try. */
function cardsInTurn(io: IncidentIo, cards: readonly IncidentNotice[], current: readonly Incident[], nowMs: number): IncidentNotice[] {
  if (!cards.length) return [];
  const path = join(io.stateRoot, 'incidents', `${domainOf(io)}.card-tries.json`);
  let tried: Record<string, number> = {};
  try { tried = JSON.parse(readFileSync(path, 'utf8')) as Record<string, number>; } catch { /* none tried yet */ }
  const turn = [...cards].sort((a, b) => (tried[a.dedupeKey] ?? 0) - (tried[b.dedupeKey] ?? 0)).slice(0, io.policy.flood.cardRetryPerTick);
  const waiting = new Set(current.flatMap(i => i.meta.pendingNotices ?? []).map(n => n.dedupeKey));
  const next = Object.fromEntries([...Object.entries(tried).filter(([key]) => waiting.has(key)), ...turn.map(n => [n.dedupeKey, nowMs])]);
  const tmp = `${path}.${process.pid}.tmp`;
  try { writeFileSync(tmp, JSON.stringify(next)); renameSync(tmp, path); } catch { /* the same card is tried again */ }
  return turn;
}

/** Climb every expired clock one step (most severe · oldest deadline first · at most mail_per_tick_max). `only` limits the
 *  tick to incidents a given detector opened or joined (a supervisor ticks its own; a domain owner ticks all). */
export function tick(io: IncidentIo, now: Date, opts: { only?: (i: Incident) => boolean } = {}): TickResult {
  const plan = io.facts && io.policy.autoResolve ? planSweep(io) : [];
  const swept = commitSweep(io, plan, now)?.map(r => r.key) ?? [];
  const result = transact<TickResult>(io, (current, append) => planTick(io, now, current, opts.only, append),
    { climbed: [], carded: [], deferred: [], notices: [] });
  sendNotices(io, result.notices, now);
  return { ...result, ...(swept.length ? { autoResolved: swept } : {}) };
}
function planTick(io: IncidentIo, now: Date, current: readonly Incident[], only: ((i: Incident) => boolean) | undefined, append: (row: CaseRow) => number): (written: readonly boolean[]) => TickResult {
  const p = io.policy; const domain = domainOf(io); const nowMs = now.getTime();
  // WATCH owns its measurement clock and one P0; the generic ladder must not race that verifier.
  const selected = (only ? current.filter(only) : current).filter(i => i.meta.evidence?.verifier !== 'WATCH');
  // A full sweep (or a failed append) can leave confirmed recoveries on the ladder.
  // Hold only the crown delivery. Keep the original clock or pending notice so a
  // subsequent tick can close the incident or escalate if the evidence changes.
  const held: AutoResolveStep[] = [];
  function awaitingClosure(i: Incident): boolean {
    if (!p.autoResolve || !io.facts) return false;
    const [step] = autoResolvePlan([asOpen(i)], p.autoResolve, io.facts);
    if (!step) return false;
    held.push(step);
    return true;
  }
  const retries = new Map<string, readonly IncidentNotice[]>();
  const toOwner: Incident[] = []; // on the CEO rung or about to climb it, with nothing for the CEO to decide
  if (io.notify) {
    for (const i of selected) {
      if (i.state === 'resolved') continue;
      const keys = [noticeKey(i, i.meta.step), noticeKey(i, p.ladder.indexOf('crown'))];
      const notices = i.meta.pendingNotices?.filter(n => n.key === i.key && keys.some(key => n.dedupeKey === key || n.dedupeKey.startsWith(`${key}:handoff:`) || n.dedupeKey.startsWith(`${key}:step:`)));
      if (notices?.some(n => n.kind === 'card')) {
        if (awaitingClosure(i)) continue;
        if (io.crownDecides && !io.crownDecides(i)) { toOwner.push(i); continue; }
      }
      if (notices?.length) retries.set(i.key, notices);
    }
  }
  // A card is one CLI call of up to card_timeout_ms. The undelivered ones take turns, a few a tick: 12-22 ten cards from days ago
  // were tried every RUN-DOCTOR tick, so none of its repairs ran (0 of 20) and no new incident could climb (mail_per_tick_max full).
  const undelivered = [...retries.values()].flat();
  const cards = undelivered.filter(n => n.kind === 'card');
  const cardTurn = cardsInTurn(io, cards, current, nowMs);
  // the card goes first: ten undelivered mails must not cut it off
  const pending = [...cardTurn, ...undelivered.filter(n => n.kind !== 'card')].slice(0, p.flood.mailPerTickMax);
  const due = selected.filter(i => (i.state === 'detected' || i.state === 'acting') && Date.parse(i.meta.deadlineAt) <= nowMs)
    .sort((a, b) => sevRank(p, a.meta.severity) - sevRank(p, b.meta.severity) || Date.parse(a.meta.deadlineAt) - Date.parse(b.meta.deadlineAt) || a.key.localeCompare(b.key));
  const deferred: string[] = [];
  const moves: { row: number; card: boolean; label: string; notice?: IncidentNotice }[] = [];
  let mailCount = pending.length;
  let returning = 0;
  // crown flood guard: per first detector, at most crown_per_detector_h cards in the last hour — the rest fold into the latest
  const crownSince = nowMs - 3_600_000;
  const crowned = new Map<string, string[]>();
  for (const i of current) if (i.meta.cardedAt && Date.parse(i.meta.cardedAt) >= crownSince) crowned.set(i.meta.detectors[0]!, [...(crowned.get(i.meta.detectors[0]!) ?? []), i.key]);
  for (const i of due) {
    if (mailCount >= p.flood.mailPerTickMax || retries.has(i.key)) { deferred.push(i.key); continue; }
    const nextStepRule = p.openPrNextSteps?.find(r => r.re.test(i.key)) ?? null;
    if (nextStepRule) {
      const attempted = i.meta.attemptedSteps ?? [];
      if (i.state === 'detected' && !attempted.includes(nextStepRule.step) && io.startNextStep) {
        const started = io.startNextStep(i, nextStepRule, now);
        if (started) {
          const who = started.who.trim() || nextStepRule.stepOwner;
          const stepKind = started.kind?.trim() || nextStepRule.step;
          const deadlineAt = started.deadlineAt ?? iso(nowMs + nextStepRule.stepClockMin * 60_000);
          const runningStep: RunningStep = { kind: stepKind, who, startedAt: now.toISOString(), deadlineAt, ...(i.meta.head ? { head: i.meta.head } : {}) };
          const nextAttempted = [...attempted, nextStepRule.step];
          const baseNotice = noticeFor(p, { ...i, meta: { ...i.meta, holder: who, deadlineAt } }, i.meta.step, false, io.crownDecides);
          const notice: IncidentNotice = {
            ...baseNotice,
            kind: 'mail',
            to: who,
            deadlineAt,
            dedupeKey: `${noticeKey(i, i.meta.step)}:step:${stepKind}:${i.meta.head ?? 'nohead'}`,
            body: `[사건 ${i.key} · ${i.meta.severity} · 다음 단계 ${stepKind}] ${i.meta.detail} — 담당 ${who} · 기한 ${hhmm(deadlineAt)}Z`,
          };
          const row = append({
            id: i.key, domain, state: 'acting', at: now.toISOString(), by: 'incident:next-step',
            why: `next step ${stepKind} started by ${who} until ${hhmm(deadlineAt)}Z`,
            meta: { holder: who, deadlineAt, runningStep, attemptedSteps: nextAttempted, ...(io.notify ? { pendingNotices: [notice] } : {}) },
          });
          mailCount += 1;
          moves.push({ row, card: false, label: `${i.key}→${stepKind}:${who}`, notice });
          continue;
        }
      }
      const author = i.meta.author;
      if (author && author !== i.meta.holder && author !== i.owner && author !== 'OP' && !i.meta.handedToAuthor) {
        const deadlineAt = iso(nowMs + clockFor(p, i.meta) * 60_000);
        const nextAttempted = attempted.includes(nextStepRule.step) ? attempted : [...attempted, nextStepRule.step];
        const baseNotice = noticeFor(p, { ...i, meta: { ...i.meta, holder: author, deadlineAt } }, i.meta.step, true, io.crownDecides);
        const notice: IncidentNotice = {
          ...baseNotice,
          kind: 'mail',
          to: author,
          deadlineAt,
          dedupeKey: `${noticeKey(i, i.meta.step)}:handoff:author:${i.meta.head ?? 'nohead'}`,
          body: `[사건 ${i.key} · ${i.meta.severity} · ${nextStepRule.capableRole} 인계] ${i.meta.detail} — 담당 ${author} · 기한 ${hhmm(deadlineAt)}Z`,
        };
        const row = append({
          id: i.key, domain, state: i.state, note: true, at: now.toISOString(), by: 'incident:clock',
          why: `routed to capable seat ${author} (${nextStepRule.capableRole})`,
          meta: { holder: author, deadlineAt, runningStep: null, attemptedSteps: nextAttempted, handedToAuthor: true, ...(io.notify ? { pendingNotices: [notice] } : {}) },
        });
        mailCount += 1;
        moves.push({ row, card: false, label: `${i.key}→${author}`, notice });
        continue;
      }
    }
    const step = nextStep(p, i.meta.step, i.owner, i.meta.coordinator);
    if (step === null) continue; // the ladder has no step above (a ladder without crown) — stays with the top holder
    const role = p.ladder[step]!;
    if (role === 'crown' && awaitingClosure(i)) continue;
    if (role === 'crown' && io.crownDecides && !io.crownDecides(i)) { toOwner.push(i); mailCount += 1; returning += 1; continue; }
    const holder = addressAt(p, step, i.owner, i.meta.coordinator);
    const deadlineAt = iso(nowMs + clockFor(p, i.meta) * 60_000);
    const why = `clock ${clockFor(p, i.meta)}m expired at ${hhmm(i.meta.deadlineAt)}Z · ${i.meta.holder} did not resolve → ${role} ${holder}`;
    const det = i.meta.detectors[0]!; const prior = crowned.get(det) ?? [];
    const fold = role === 'crown' && prior.length >= p.flood.crownPerDetectorH ? prior[prior.length - 1]! : null;
    const meta = { step, holder, ...(i.meta.runningStep ? { runningStep: null } : {}), ...(role === 'crown' ? (fold ? { foldedInto: fold } : { cardedAt: now.toISOString() }) : { deadlineAt }) };
    // the top holder of the ladder (the CEO card · or eln OP on a ladder without crown) = escalated: no clock above it
    const top = nextStep(p, step, i.owner, i.meta.coordinator) === null;
    const state = role === 'crown' || top ? 'escalated' : i.state;
    const notice = fold ? undefined : noticeFor(p, { ...i, meta: { ...i.meta, ...meta } }, step, true, io.crownDecides);
    const row = append({ id: i.key, domain, state, ...(state === i.state ? { note: true } : {}),
      at: now.toISOString(), by: 'incident:clock', why: fold ? `${why} · CEO card folded into ${fold} (${det} already carded ${prior.length} in 1 h)` : why,
      meta: { ...meta, ...(notice && io.notify ? { pendingNotices: [notice] } : {}) } });
    if (notice) mailCount += 1;
    if (role === 'crown' && !fold) crowned.set(det, [...prior, i.key]);
    moves.push({ row, card: role === 'crown', label: `${i.key}→${holder}${fold ? `(folded:${fold})` : ''}`, notice });
  }
  // Not the CEO's: it rests on the rung below the CEO and its owner hears once more. Retries, climbs and returns share the
  // one mail limit of a tick; the rest wait for the next one.
  for (const i of toOwner.slice(0, Math.max(0, p.flood.mailPerTickMax - (mailCount - returning)))) {
    const step = p.ladder.indexOf('crown') - 1;
    const notice = { ...noticeFor(p, { ...i, meta: { ...i.meta, step: 0 } }, 0, false), deadlineAt: undefined, dedupeKey: noticeKey(i, step + 1),
      body: `[사건 ${i.key} · ${i.meta.severity} · 담당에게 되돌림] ${i.meta.detail} — 책임자 ${i.owner} · 감지 ${i.meta.detectors.join('·')} · 대표가 정할 일이 아니라 올리지 않았다 · 닫기 = 원인 정상화 후 resolve` };
    const row = append({ id: i.key, domain, state: 'escalated', ...(i.state === 'escalated' ? { note: true } : {}), at: now.toISOString(), by: 'incident:clock',
      why: `not a CEO decision → back to ${i.owner}`, meta: { step, holder: i.owner, ...(io.notify ? { pendingNotices: [notice] } : {}) } });
    moves.push({ row, card: false, label: `${i.key}→${i.owner}(owner)`, notice });
  }
  return written => {
    if (io.notify) withdrawResolvedCards(io, selected);
    const climbed: string[] = []; const carded: string[] = []; const notices = [...pending];
    for (const move of moves) {
      if (!written[move.row]) continue;
      (move.card ? carded : climbed).push(move.label);
      if (move.notice) notices.push(move.notice);
    }
    return { climbed, carded, deferred, notices, ...(held.length ? { crownDeferredForRecovery: held } : {}) };
  };
}

/** Only committed resolutions can retire an escalation. Reuse the exact raiseOnce reference
 * (including the episode start), never the thread key shared by later recurrences.
 * Run outside the incident lock. A late card delivery or a busy ledger is reconciled on tick. */
function withdrawResolvedCards(io: IncidentIo, incidents: readonly Incident[]): void {
  const refs = new Set(incidents
    .filter(i => i.state === 'resolved' && i.meta.cardedAt && !i.meta.foldedInto)
    .map(i => noticeKey(i, i.meta.step)));
  if (!refs.size) return;
  try {
    const { DecisionLedger } = require('../../decisions/decision-ledger.js') as typeof import('../../decisions/decision-ledger.js');
    const ledger = new DecisionLedger({ stateDir: io.stateRoot });
    for (const card of ledger.list({ status: 'open', category: 'scope' })) {
      if (card.raisedBy.agent !== 'incident-kit' || card.refs?.length !== 1 || !refs.has(card.refs[0]!)) continue;
      try {
        ledger.withdraw(card.id, 'Incident resolved. The escalation no longer requires a decision.');
      } catch {
        // A concurrent answer wins under the decision lock. Never overwrite it.
        console.warn('Incident card withdrawal deferred until the next tick', card.id);
      }
    }
  } catch {
    console.warn('Incident card reconciliation deferred until the next tick');
  }
}

/** Hand an open incident back to the owner rung in one serialized ledger append. */
export function changeOwner(io: IncidentIo, key: string, m: { owner: string; deadlineAt: string; by: string; why: string }, now: Date): Incident | null {
  const date = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|([+-])(\d{2}):(\d{2}))$/iu.exec(m.deadlineAt);
  if (!date) return null;
  const year = Number(date[1]); const month = Number(date[2]); const day = Number(date[3]);
  const hour = Number(date[4]); const minute = Number(date[5]); const second = Number(date[6] ?? 0);
  const zoneHour = Number(date[8] ?? 0); const zoneMinute = Number(date[9] ?? 0);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const deadline = Date.parse(m.deadlineAt);
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1]! || hour > 23 || minute > 59 || second > 59 || zoneHour > 14 || zoneMinute > 59 || (zoneHour === 14 && zoneMinute !== 0) || !m.owner.trim() || !m.why.trim() || !Number.isFinite(deadline) || !Number.isFinite(now.getTime()) || deadline <= now.getTime()) return null;
  return transact<Incident | null>(io, (current, append) => {
    const cur = current.find(i => i.key === key);
    if (!cur || (cur.state !== 'detected' && cur.state !== 'acting')) return () => null;
    const at = now.toISOString();
    const why = `owner ${cur.owner} → ${m.owner}: ${m.why}`;
    const handoff = { step: 0, holder: m.owner, deadlineAt: new Date(m.deadlineAt).toISOString(), coordinator: coordinatorOf(io.policy, m.owner), ownerBasis: 'named' as const };
    const notice = noticeFor(io.policy, { ...cur, owner: m.owner, meta: { ...cur.meta, ...handoff } }, 0, false, io.crownDecides);
    const pendingNotices = cur.meta.pendingNotices?.length ? [{ ...notice, dedupeKey: `${notice.dedupeKey}:handoff:${cur.history.length}` }] : [];
    const meta = { ...handoff, pendingNotices };
    const row = append({ id: key, domain: domainOf(io), state: cur.state, at, by: m.by, why, note: true, owner: m.owner, meta });
    return written => written[row] ? { ...cur, owner: m.owner, updatedAt: at, meta: { ...cur.meta, ...meta }, history: [...cur.history, { state: cur.state, at, by: m.by, why, note: true }] } : null;
  }, null);
}

/** Close an incident (its fault is normal again). Unknown / already resolved → null. */
export function resolve(io: IncidentIo, key: string, m: { by: string; why: string }, now: Date): Incident | null {
  const inc = transact<Incident | null>(io, (current, append) => planResolve(io, current.find(i => i.key === key), m, now, append), null);
  if (inc) withdrawResolvedCards(io, [inc]);
  if (inc) try { io.fanout?.({ key, state: 'resolved', owner: inc.owner, detail: m.why, since: inc.detectedAt, severity: inc.meta.severity }); } catch { /* fail-soft */ }
  return inc;
}
function planResolve(io: IncidentIo, cur: Incident | undefined, m: { by: string; why: string }, now: Date, append: (row: CaseRow) => number): (written: readonly boolean[]) => Incident | null {
  if (!cur || cur.state === 'resolved') return () => null;
  const why = typeof m.why === 'string' ? m.why.trim() : '';
  if (!why) return () => null;
  const noAction = /(?:^|[·\n;])\s*(?:행동\s*=\s*)?(?:행동\s*없음|no\s*action|none)\s*(?=$|[·\n;—])/iu.test(why);
  const reason = /(?:^|[·\n;—])\s*(?:사유|reason)\s*[:=]\s*([^·\n;—]+)/iu.exec(why)?.[1]?.trim();
  if (noAction && !reason) return () => null;
  const at = now.toISOString();
  const move = { ...m, why, at, state: 'resolved' as const };
  const meta: Partial<IncidentMeta> = { pendingNotices: [], ...(cur.meta.runningStep ? { runningStep: null } : {}) };
  const row = append({ id: cur.key, domain: domainOf(io), ...move, meta });
  return written => written[row] ? { ...cur, state: move.state, updatedAt: at, meta: { ...cur.meta, ...meta }, history: [...cur.history, move] } : null;
}

export interface PrHeadResult {
  readonly key: string;
  readonly head: string;
  readonly passed: boolean;
  readonly author?: string;
  readonly detail?: string;
  readonly by: string;
}

/** Reconcile an open PR-scoped incident with a head's focused test result.
 *  A new head ends any running step and its own result decides (passed → resolved; still failing → reset on the new head without ever writing resolved). */
export function reconcilePrHead(
  io: IncidentIo,
  input: PrHeadResult,
  now: Date,
): { outcome: 'resolved' | 'reset' | 'unchanged' | 'none'; incident: Incident | null } {
  const head = input.head.trim();
  if (!head) return { outcome: 'none', incident: null };
  const res = transact<{ outcome: 'resolved' | 'reset' | 'unchanged' | 'none'; incident: Incident | null }>(io, (current, append) => {
    const cur = current.find(i => i.key === input.key && i.state !== 'resolved');
    if (!cur) return () => ({ outcome: 'none', incident: null });
    if (input.passed) {
      const finish = planResolve(io, cur, { by: input.by, why: `${cur.meta.head && cur.meta.head !== head ? 'new ' : ''}head ${head.slice(0, 12)} passed focused tests` }, now, append);
      return written => {
        const inc = finish(written);
        return inc ? { outcome: 'resolved', incident: inc } : { outcome: 'none', incident: null };
      };
    }
    if (cur.meta.head === head) return () => ({ outcome: 'unchanged', incident: cur });
    const at = now.toISOString();
    const deadlineAt = iso(now.getTime() + clockFor(io.policy, cur.meta) * 60_000);
    const author = input.author && SEAT_RE.test(input.author.trim()) ? input.author.trim() : cur.meta.author;
    const detail = (input.detail ?? cur.meta.detail).slice(0, 400);
    const meta: IncidentMeta = {
      ...cur.meta,
      step: 0,
      holder: cur.owner,
      deadlineAt,
      head,
      ...(author ? { author } : {}),
      runningStep: null,
      attemptedSteps: [],
      handedToAuthor: false,
      pendingNotices: [],
      detail,
    };
    const why = `new head ${head.slice(0, 12)} still fails focused tests (previous step ended)`;
    const row = append({ id: cur.key, domain: domainOf(io), state: 'detected', at, by: input.by, why, owner: cur.owner, subject: detail.slice(0, 160), meta: { ...meta } });
    return written => written[row]
      ? { outcome: 'reset', incident: { ...cur, state: 'detected', detectedAt: at, updatedAt: at, meta, history: [...cur.history, { state: 'detected', at, by: input.by, why }] } }
      : { outcome: 'none', incident: null };
  }, { outcome: 'none', incident: null });
  if (res.outcome === 'resolved' && res.incident) {
    withdrawResolvedCards(io, [res.incident]);
    try { io.fanout?.({ key: input.key, state: 'resolved', owner: res.incident.owner, detail: res.incident.history.at(-1)?.why ?? 'passed', since: res.incident.detectedAt, severity: res.incident.meta.severity }); } catch { /* fail-soft */ }
  }
  return res;
}

// ── auto-resolve (INCIDENT-CASE-RESOLVE-VERB · 12-11) ─────────────────────────────────────────────────────────────────

export interface SweepResult {
  readonly resolved: readonly AutoResolveStep[];
  /** Open incidents left open (no rule · the fact still holds · the fact is unknown · over max_per_sweep). */
  readonly kept: number;
  /** True when the ledger lock was busy (nothing was read or written). */
  readonly busy?: boolean;
}

/** Close every open incident whose declared cause is gone (policy.auto_resolve rules over `io.facts`) · ≤ max_per_sweep.
 *  `dryRun` plans without writing. Unknown facts never resolve. */
export function autoResolveSweep(io: IncidentIo, now: Date, opts: { dryRun?: boolean } = {}): SweepResult {
  const open = readIncidents(io).filter(i => i.state !== 'resolved').length;
  const plan = planSweep(io);
  if (opts.dryRun) return { resolved: plan, kept: open - plan.length };
  const done = commitSweep(io, plan, now);
  return done ? { resolved: done, kept: open - done.length } : { resolved: [], kept: open, busy: true };
}
/** The plan (no lock · no write): open keys whose declared cause is gone. */
function planSweep(io: IncidentIo): AutoResolveStep[] {
  const p = io.policy.autoResolve; const facts = io.facts;
  if (!p || !facts) return [];
  try { return autoResolvePlan(readIncidents(io).filter(i => i.state !== 'resolved' && i.meta.evidence?.verifier !== 'WATCH').map(asOpen), p, facts); } catch { return []; }
}
const asOpen = (i: Incident): OpenIncident => ({ key: i.key, seenAt: Date.parse(i.meta.lastSeenAt ?? i.updatedAt), by: i.meta.detectors });
/** Recheck each planned key before writing and dispatch the fanout after releasing the ledger. */
function commitSweep(io: IncidentIo, plan: readonly AutoResolveStep[], now: Date): AutoResolveStep[] | null {
  if (!plan.length) return [];
  const rows = transact<{ step: AutoResolveStep; inc: Incident }[] | null>(io, (current, append) => {
    const byKey = new Map(current.map(i => [i.key, i]));
    // `current` is the ledger as it is now: a fault reported again since the plan was made stays open.
    const still = (step: AutoResolveStep): Incident | undefined => { const i = byKey.get(step.key); return i && asOpen(i).seenAt === step.seenAt ? i : undefined; };
    const planned = plan.map(step => ({ step, finish: planResolve(io, still(step), { by: 'incident:auto-resolve', why: step.why }, now, append) }));
    return written => planned.flatMap(({ step, finish }) => {
      const inc = finish(written);
      return inc ? [{ step, inc }] : [];
    });
  }, null);
  if (rows) withdrawResolvedCards(io, rows.map(row => row.inc));
  for (const { step, inc } of rows ?? []) {
    try { io.fanout?.({ key: inc.key, state: 'resolved', owner: inc.owner, detail: step.why, since: inc.detectedAt, severity: inc.meta.severity }); } catch { /* fail-soft */ }
  }
  return rows?.map(({ step }) => step) ?? null;
}

export interface IncidentStats {
  readonly open: number; readonly overdue: number;
  readonly byRole: Readonly<Record<string, number>>;
  /** Detectors that raised ≥ ownerless.demote_at owner-less incidents in the window — alarm-fatigue (demotion) candidates. */
  readonly ownerlessDetectors: readonly { readonly detector: string; readonly n: number }[];
}
export function incidentStats(io: Pick<IncidentIo, 'stateRoot' | 'policy' | 'domain'>, now: Date): IncidentStats {
  const p = io.policy; const all = readIncidents(io); const nowMs = now.getTime();
  const open = all.filter(i => i.state !== 'resolved');
  const byRole: Record<string, number> = {};
  for (const i of open) { const r = p.ladder[i.meta.step] ?? '?'; byRole[r] = (byRole[r] ?? 0) + 1; }
  const since = nowMs - p.ownerless.windowH * 3_600_000; const n = new Map<string, number>();
  for (const i of all) if (i.meta.ownerBasis === 'coordinator-fallback' && Date.parse(i.detectedAt) >= since && !i.key.startsWith('flood:')) n.set(i.meta.detectors[0]!, (n.get(i.meta.detectors[0]!) ?? 0) + 1);
  return { open: open.length, overdue: open.filter(i => i.state !== 'escalated' && Date.parse(i.meta.deadlineAt) <= nowMs).length, byRole,
    ownerlessDetectors: [...n].filter(([, k]) => k >= p.ownerless.demoteAt).map(([detector, k]) => ({ detector, n: k })).sort((a, b) => b.n - a.n || a.detector.localeCompare(b.detector)) };
}

// ── readback (closed loop) ─────────────────────────────────────────────────────────────────────────────────────────

export type ReadbackState = 'pending' | 'met' | 'retry' | 'failed';
export interface Readback {
  readonly id: string;
  /** The check kind: assign (→ claimed) · wake (→ turn opened) · request (→ reply / ack) · any other the caller's probe knows. */
  readonly action: string;
  /** The seat (or cell · mail id) the action went to. */
  readonly target: string;
  /** The issuer (supervisor address) — the readback's owner when `owner` is absent. */
  readonly by: string;
  readonly owner?: string;
  readonly severity: string;
  /** The issuer's own action name and target to re-run on retry (e.g. a loop agent's `assign` on `CELL@SEAT`). */
  readonly act?: string;
  readonly actTarget?: string;
  readonly ref?: string;
  readonly issuedAt: string;
  readonly deadlineAt: string;
  readonly attempt: number;
  readonly state: ReadbackState;
  readonly why?: string;
  /** OUTCOME-CHECK-ONE: the declared expected result (kit/outcome-check contract) — a generic probe answers it, no body TS. */
  readonly expect?: Readonly<Record<string, unknown>>;
  /** Who walks this readback when the issuer is not a loop agent (a CLI door · a trigger node): e.g. `auditor`. */
  readonly checker?: string;
  /** Set on a failed row whose last probe could not read the source — the incident is `unmeasured:<id>`, not `readback:<id>`. */
  readonly unmeasured?: boolean;
  /** The deadline window the row was registered with (minutes) — a retry gets the same window again (a contract's within). */
  readonly windowMin?: number;
}
export const READBACK_SCHEMA = 'incident-readback/1';
export const readbackPath = (stateRoot: string): string => join(stateRoot, 'incidents', 'readbacks.jsonl');

/** Latest row per readback id. */
export function readReadbacks(stateRoot: string, limit = 0): Readback[] { // 0 = every row in the ledger tail (2 MB)
  const by = new Map<string, Readback>();
  for (const r of readAuditTail<Readback>(readbackPath(stateRoot), limit)) if (r && typeof r.id === 'string' && r.state) by.set(r.id, r);
  return [...by.values()];
}
const writeRb = (stateRoot: string, r: Readback): boolean => appendAuditSafe(readbackPath(stateRoot), READBACK_SCHEMA, r as unknown as Record<string, unknown>);

export interface ReadbackInput {
  readonly action: string; readonly target: string; readonly by: string;
  readonly owner?: string; readonly severity?: string; readonly act?: string; readonly actTarget?: string;
  /** The action's own id (mail id · cell id · run id) — one readback per (action · target · ref). */
  readonly ref?: string;
  /** Override the policy deadline (minutes from now). */
  readonly deadlineMin?: number;
  /** OUTCOME-CHECK-ONE: the expected result carried on the row (kit/outcome-check) · the walker of a door issuer. */
  readonly expect?: Readonly<Record<string, unknown>>;
  readonly checker?: string;
}

/** Register the readback an action expects. The same (action · target · ref) while pending is not registered twice. */
export function readback(io: Pick<IncidentIo, 'stateRoot' | 'policy'>, input: ReadbackInput, now: Date): Readback | null {
  const p = io.policy;
  if (!input.action || !input.target || !input.by) return null;
  if (input.deadlineMin !== undefined && !(Number.isFinite(input.deadlineMin) && input.deadlineMin > 0)) return null;
  if (input.severity !== undefined && !(input.severity in p.clockMin)) return null;
  return withLock(ledgerLock(io.stateRoot, 'readbacks'), io.policy, () => readbackLocked(io, input, now), () => null);
}
function readbackLocked(io: Pick<IncidentIo, 'stateRoot' | 'policy'>, input: ReadbackInput, now: Date): Readback | null {
  const p = io.policy;
  const id = `${input.action}:${input.target}:${input.ref ?? now.toISOString()}`;
  const cur = readReadbacks(io.stateRoot).find(r => r.id === id);
  if (cur && (cur.state === 'pending' || cur.state === 'retry')) return cur;
  const min = input.deadlineMin ?? p.readback.deadlineMin[input.action] ?? p.readback.deadlineMin.default!;
  const rb: Readback = { id, action: input.action, target: input.target, by: input.by, ...(input.owner ? { owner: input.owner } : {}), severity: input.severity ?? p.readback.severity,
    ...(input.act ? { act: input.act } : {}), ...(input.actTarget ? { actTarget: input.actTarget } : {}), ...(input.ref ? { ref: input.ref } : {}), issuedAt: now.toISOString(), deadlineAt: iso(now.getTime() + min * 60_000), attempt: 0, state: 'pending', windowMin: min,
    ...(input.expect ? { expect: input.expect } : {}), ...(input.checker ? { checker: input.checker } : {}) };
  return writeRb(io.stateRoot, rb) ? rb : null;
}

/** The predicate a caller answers per readback: true = met · false = not (yet) · null = unknown (cannot read the source). */
export type ReadbackProbe = (rb: Readback) => boolean | null;
export interface ReadbackCheck {
  readonly met: readonly Readback[];
  /** Deadline passed, a retry is left: the caller re-sends the action now (a new deadline is already set). */
  readonly retry: readonly Readback[];
  /** Deadline passed after the last retry: an incident was raised (key `readback:<id>`). */
  readonly failed: readonly Readback[];
  readonly waiting: number;
  readonly incidents: readonly RaiseResult[];
}

/** Walk the pending readbacks (of issuer `by` when given): met → closed · past deadline → retry (≤ policy.readback.retry) →
 *  failed + an incident owned by the readback's owner (else the issuer). An unknown probe never fails a readback before
 *  its deadline, and past the deadline unknown counts as «not met» (an unreadable confirmation is not a confirmation). */
interface ReadbackFilter {
  by?: string;
  where?: (rb: Readback) => boolean;
  evidence?: (rb: Readback) => string | undefined;
}

export function checkReadbacks(io: IncidentIo, now: Date, probe: ReadbackProbe, opts: ReadbackFilter = {}): ReadbackCheck {
  const empty = (): ReadbackCheck => ({ met: [], retry: [], failed: [], waiting: 0, incidents: [] });
  const path = readbackPath(io.stateRoot);
  const initial = fileVersion(path);
  const all = readReadbacks(io.stateRoot);
  const answers: { rb: Readback; ok: boolean | null; evidence?: string }[] = [];
  const priorFails = new Map<string, number>();
  const since = now.getTime() - io.policy.readback.repeatWindowH * 3_600_000;
  const group = (rb: Readback) => JSON.stringify([rb.action, rb.target]);
  for (const rb of all) {
    if (rb.state !== 'failed' || !(Date.parse(rb.deadlineAt) >= since)) continue;
    const key = group(rb);
    priorFails.set(key, (priorFails.get(key) ?? 0) + 1);
  }
  for (const rb of all) {
    if (rb.state !== 'pending' && rb.state !== 'retry') continue;
    if (opts.by && rb.by !== opts.by) continue;
    if (opts.where && !opts.where(rb)) continue;
    let ok: boolean | null;
    try { ok = probe(rb); } catch { ok = null; }
    answers.push({ rb, ok, evidence: ok === true ? opts.evidence?.(rb) : undefined });
  }
  if (!answers.length) return empty();
  // The version check fences changes made by another producer while the probes ran.
  // Delivery can call arbitrary code, so buffer it through both ledger transactions.
  const delivery: (() => void)[] = [];
  const result = withLock(ledgerLock(io.stateRoot, 'readbacks'), io.policy,
    () => fileVersion(path) === initial ? checkLocked(io, now, answers, rb => priorFails.get(group(rb)) ?? 0, send => { delivery.push(send); }) : empty(), empty);
  for (const send of delivery) send();
  return result;
}

function checkLocked(io: IncidentIo, now: Date, answers: readonly { rb: Readback; ok: boolean | null; evidence?: string }[], priorFails: (rb: Readback) => number, deliver: (send: () => void) => void): ReadbackCheck {
  const p = io.policy; const nowMs = now.getTime();
  const met: Readback[] = []; const retry: Readback[] = []; const failed: Readback[] = []; const incidents: RaiseResult[] = []; let waiting = 0;
  for (const { rb, ok, evidence } of answers) {
    if (ok === true) {
      const m: Readback = { ...rb, state: 'met', why: `met at ${now.toISOString()}${evidence ? ` · evidence ${evidence}` : ''}` };
      if (writeRb(io.stateRoot, m)) met.push(m);
      continue;
    }
    if (Date.parse(rb.deadlineAt) > nowMs) { waiting += 1; continue; }
    if (rb.attempt < p.readback.retry) {
      const min = rb.windowMin ?? p.readback.deadlineMin[rb.action] ?? p.readback.deadlineMin.default!;
      const r: Readback = { ...rb, state: 'retry', attempt: rb.attempt + 1, deadlineAt: iso(nowMs + min * 60_000), why: `no readback by ${hhmm(rb.deadlineAt)}Z${ok === null ? ' (unknown)' : ''} · retry ${rb.attempt + 1}/${p.readback.retry}` };
      if (writeRb(io.stateRoot, r)) retry.push(r);
      continue;
    }
    // the incident first: a refused raise (ledger busy · write failed) leaves the readback open, so the next tick raises it again.
    // OUTCOME-CHECK-ONE: an unreadable confirmation is «미측정» (its own key — never folded into «not met») · the same action ·
    // target failing again inside the repeat window goes to the issuer's coordinator (the issuer is the one that keeps failing).
    const unmeasured = ok === null;
    const n = priorFails(rb) + 1;
    const issuer = rb.owner ?? rb.by;
    const up = n >= p.readback.repeatToCoordinator ? coordinatorOf(p, issuer) : null;
    const inc = raiseWithDelivery(io, { key: `${unmeasured ? 'unmeasured' : 'readback'}:${rb.id}`, owner: up ?? issuer, ...(up ? { coordinator: up } : {}), severity: rb.severity, by: rb.by, refs: rb.ref ? [rb.ref] : undefined,
      ...(up ? { why: `repeat ${n}× ${rb.action} → ${rb.target} inside ${p.readback.repeatWindowH}h → coordinator ${up} (issuer ${issuer})` } : {}),
      detail: `${unmeasured ? '미측정 — 확인할 원천을 못 읽음' : '받음 확인 실패'} — ${rb.action} → ${rb.target}${rb.ref ? ` (${rb.ref})` : ''}: ${hhmm(rb.issuedAt)}Z 에 보냈고 재시도 ${rb.attempt}회 뒤에도 확인 없음${up ? ` · 같은 대상 ${n}회째 → 상위 ${up}` : ''}` }, now, deliver);
    if (inc.outcome === 'refused') continue;
    const f: Readback = { ...rb, state: 'failed', why: `no readback by ${hhmm(rb.deadlineAt)}Z after ${rb.attempt} retr${rb.attempt === 1 ? 'y' : 'ies'}${unmeasured ? ' (unknown)' : ''}${up ? ` · repeat ${n} → ${up}` : ''}`, ...(unmeasured ? { unmeasured: true } : {}) };
    writeRb(io.stateRoot, f); // a failed write: the raise above merges next tick (same key) — no second incident
    failed.push(f); incidents.push(inc);
  }
  return { met, retry, failed, waiting, incidents };
}
