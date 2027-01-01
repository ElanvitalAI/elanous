// OP-PHASE-LEDGER — live deps (files · agent.yaml phase blocks · incident cards · the v4 job adapter). Never throws on a read: a
// missing / torn ledger or policy = the default phase and the agents' own policies (the v3 behaviour, unchanged).
//
// Writers (all append one row to {stateRoot}/op-phase/ledger.jsonl):
//   `eln phase set` (OP · desired | refusal) · the shared tick hook (observed ⊕ capacity · each subscriber) · GUARDIAN (signature ·
//   on its pulse) · RES-PLANNER (resource-plan · graphs/triggers/res-planner.yaml) · COS (job · calibration · graphs/triggers/
//   op-phase-calibrate.yaml) · `eln phase calibrate --adopt` (OP · desired with knobs ⊕ calibration approved) · COS delegation
//   (desired delegated ⊕ op-card ⊕ verify ⊕ escalation · ./delegate.ts · COS-CALIBRATE-AUTO-ADOPT) · anyone reading the ledger after
//   `until` (expired, once).
import { createHash } from 'node:crypto';
import { withOpsValues } from '../ops-values/reader.js';
import { readJsonlTail, type JsonlTailState } from '../incremental-tail/index.js';
import { eventsSince } from '../gate-desk/events-since.js';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { withFileLockSync } from '../../storage/file-lock.js';
import { spawnElanous } from '../../instance/spawn-elanous.js';
import {
  activePhase, decideSet, type SetRequest, ledgerStanding, deciderTargets, desiredWindow, isResourceKnob, capacityRowFor, isPhaseRow, recoveryHold, type RecoveryHold, divergingActors, lastCompletedCalibration, latestCapacity, latestObserved, observedRowFor, overlayPolicies, parsePhasePolicy, parsePhaseSubscription, pick, rowId,
  unsignedResourcePlans, type ActivePhase, type CalibrationRow, type CapacityField, type DesiredRow, type JobRow, type Measured, type PhasePolicy, type PhaseRow,
  type PhaseSubscription, type PhaseTargets, type ResourcePlanRow, type SignatureRow,
} from './index.js';
import { readAgentYamlSection } from '../agent-yaml-section.js';
import { HOUR_MS } from '../kpi/index.js';
import type { VerdictRow } from './calibrate.js';
import { baselineKpi, cardAnswered, diffSig, kpiIn, predictFloor, routeCalibration, unverifiedDelegations, verifyVerdict, type EscalationRow, type Kpi, type OpCardRow, type Route, type VerifyRow } from './delegate.js';
import { revertEvidence } from './revert-evidence.js';
import { liveCurrentVerdicts } from './current-verdicts.js';

const MIN = 60_000; // not-policy: one minute in ms (unit conversion)
export const repoRoot = (): string => resolve(import.meta.dir, '../../..');
export const phasePolicyPath = (root = repoRoot()): string => join(root, 'graphs', 'policies', 'op-phase.yaml');
export const phaseLedgerPath = (stateRoot = elanousStateRoot()): string => join(stateRoot, 'op-phase', 'ledger.jsonl');
export const phaseJobsDir = (stateRoot = elanousStateRoot()): string => join(stateRoot, 'op-phase', 'jobs');
const agentsDir = (root = repoRoot()): string => join(root, 'graphs', 'loop-agents');

const mtime = (p: string): number => { try { return statSync(p).mtimeMs; } catch { return -1; } };
const memo = new Map<string, { m: number; v: unknown }>();
function cached<T>(key: string, path: string, load: () => T): T {
  const m = mtime(path); const hit = memo.get(key);
  if (hit && hit.m === m) return hit.v as T;
  const v = load(); memo.set(key, { m, v }); return v;
}

export function livePhasePolicy(path = phasePolicyPath()): PhasePolicy {
  return cached(`policy:${path}`, path, () => parsePhasePolicy(parse(readFileSync(path, 'utf8'))));
}

/** Bootstrap numbers (graphs/policies/throughput-targets.yaml targets) — read directly (kit/stage-slots reads this kit). */
export function standingTargets(root = repoRoot()): PhaseTargets {
  const p = join(root, 'graphs', 'policies', 'throughput-targets.yaml');
  return cached(`standing:${p}`, p, () => {
    const t = ((parse(readFileSync(p, 'utf8')) as { targets?: Record<string, unknown> }).targets ?? {});
    const n = (k: string): number => { const v = t[k]; if (typeof v !== 'number' || v <= 0) throw new Error(`throughput-targets policy: invalid targets.${k}`); return v; };
    return { landsPerHour: n('lands_per_hour'), greensPerHour: n('greens_per_hour') };
  });
}

const rowTails = new Map<string, JsonlTailState<PhaseRow>>();
export function readRows(stateRoot = elanousStateRoot()): PhaseRow[] {
  const p = phaseLedgerPath(stateRoot);
  if (!existsSync(p)) return [];
  const previous = rowTails.get(p);
  const read = readJsonlTail(p, previous, { decode: line => { try { return JSON.parse(line) as PhaseRow; } catch { return null; } } });
  if (read.state) rowTails.set(p, read.state);
  // PHASE-ROWS-READ-ONCE: the rows are parsed already. Writing all 55,000 out and parsing them again, for every question, was 29 MB twice (12-29).
  return read.rows.filter(isPhaseRow);
}
export function appendRow(stateRoot: string, row: DesiredRow, mode?: 'renew' | 'shorten'): DesiredRow;
export function appendRow(stateRoot: string, row: PhaseRow): PhaseRow;
export function appendRow(stateRoot: string, entry: PhaseRow, mode?: 'renew' | 'shorten'): PhaseRow {
  const p = phaseLedgerPath(stateRoot);
  mkdirSync(dirname(p), { recursive: true });
  const write = (entry: PhaseRow) => {
    appendFileSync(p, `${JSON.stringify(entry)}\n`);
    memo.delete(`rows:${p}`);
    return entry;
  };
  if (entry.type !== 'desired') return write(entry);

  // A renewal can read the old targets before OP commits a correction. Serialize
  // desired writes and resolve both the predecessor and targets from the same fresh ledger.
  return withFileLockSync(p + '.desired.lock', () => {
    let row = entry;
    memo.delete(`rows:${p}`);
    const rows = readRows(stateRoot);
    const policy = livePhasePolicy();
    const { open } = desiredWindow(rows, Date.parse(row.at));
    const shorter = open && open.phase === row.phase && row.until !== null
      && (open.until === null || Date.parse(row.until) < Date.parse(open.until));
    let priorDesiredId = open?.by === row.by ? open.priorDesiredId : open?.id;
    if (mode === 'shorten') {
      if (!process.stdin.isTTY || row.by !== policy.decider || !row.why.trim()) {
        throw new Error('--shorten requires an interactive decider and a reason (--why)');
      }
      if (!shorter) throw new Error('--shorten requires an earlier end for the active phase');
      // End the displaced chain here, or a different writer's longer pin revives at expiry.
      priorDesiredId = undefined;
      row = { ...row, shortenedFrom: { id: open.id, until: open.until } };
    } else if (shorter) {
      write({ v: 1, type: 'refusal', decision: 'refused', id: rowId('refusal', row.at, row.id),
        at: row.at, by: row.by, why: 'Shortening the active phase requires --shorten', breaches: [],
        request: { phase: row.phase, by: row.by, why: row.why, until: row.until, keptUntil: open.until,
          desiredId: open.id, calibration: row.calibration } });
      // A redundant renewal must not displace the pin or reset its knobs.
      if (mode === 'renew' && row.by !== policy.decider) return open;
      row = { ...row, until: open.until, expiresAt: open.until };
    }
    const targets = row.by === policy.decider ? row.targets
      : policy.phases[row.phase]?.targets ?? deciderTargets(rows, policy) ?? standingTargets();
    return write({ ...row, targets, priorDesiredId });
  }, { breakDeadHolder: true });
}

// ── agent.yaml phase blocks ⊕ every agent's base policies ────────────────────────────────────────────────────────────────

export interface AgentDefs { readonly subs: readonly PhaseSubscription[]; readonly bases: Record<string, Record<string, number>>; readonly dirOf: Record<string, string>; readonly errors: readonly string[] }
export function liveAgentDefs(policy: PhasePolicy, root = repoRoot()): AgentDefs {
  const dir = agentsDir(root);
  let ids: string[] = [];
  try { ids = readdirSync(dir).filter(d => existsSync(join(dir, d, 'agent.yaml'))); } catch { ids = []; }
  const key = ids.map(d => `${d}:${mtime(join(dir, d, 'agent.yaml'))}`).join('|');
  const hit = memo.get(`agents:${dir}`)?.v as ({ defs: AgentDefs; key: string; modules: Map<string, number> }) | undefined;
  if (hit?.key === key && [...hit.modules].every(([file, stamp]) => mtime(file) === stamp)) return hit.defs;
  const modules = new Map<string, number>();
  const subs: PhaseSubscription[] = []; const bases: Record<string, Record<string, number>> = {}; const dirOf: Record<string, string> = {}; const errors: string[] = [];
  for (const d of ids) {
    try {
      const doc = parse(readFileSync(join(dir, d, 'agent.yaml'), 'utf8')) as Record<string, unknown>;
      const ident = (doc.identity ?? {}) as { id?: string; address?: string };
      const actor = String(ident.address ?? ident.id ?? d).toUpperCase();
      const pol: Record<string, number> = {};
      for (const [k, v] of Object.entries((doc.policies ?? {}) as Record<string, unknown>)) if (typeof v === 'number') pol[k] = v;
      bases[actor] = pol; dirOf[actor] = d;
      const phase = readAgentYamlSection(doc.phase, join(dir, d), 'phase', file => modules.set(file, mtime(file)));
      const s = parsePhaseSubscription({ ...doc, phase }, Object.keys(policy.phases));
      if (s) subs.push(s);
    } catch (e) { errors.push(`${d}: ${e instanceof Error ? e.message : String(e)}`); }
  }
  const defs = { subs, bases, dirOf, errors };
  memo.set(`agents:${dir}`, { m: key.length, v: { defs, key, modules } });
  return defs;
}

// ── the phase in force (and its expiry row, once) ──────────────────────────────────────────────────────────────────────────

// Calibration may replace the desired row while preserving the same expiry.
const expiryKey = (phase: string, until: string): string => `op-phase-expiry:${phase}:${until}`;

export function liveActive(stateRoot = elanousStateRoot(), now = Date.now(), opts: { write?: boolean; mail?: CosTickDeps['mail'] } = {}): { policy: PhasePolicy; active: ActivePhase; rows: PhaseRow[] } {
  const policy = livePhasePolicy();
  const rows = readRows(stateRoot);
  const active = activePhase(rows, policy, standingTargets(), now);
  // PHASE-ACCEL-EXPIRY-SILENT: a read (phaseValue / phasePolicies) used to return the post-expiry
  // NORMAL phase with no decision row, so the gate ceiling and judge parallelism dropped 27→8 and
  // 12→8 with nobody notified. An expired window is recorded on the read path too. ELANOUS_PHASE_EXPIRY_SILENT=1
  // keeps the old quiet read (the cell's repair-off RED). A plain read with nothing expired still returns
  // without the expiry lock — taking that lock on every read hung the first post-expiry call.
  const recordOnRead = !!active.toExpire && process.env.ELANOUS_PHASE_EXPIRY_SILENT !== '1';
  if (opts.write === false && !recordOnRead) return { policy, active, rows };
  const due = (a: ActivePhase) => a.until && Date.parse(a.until) - now <= policy.expiryWarningMin * MIN;
  if (!active.toExpire && (!due(active) || rows.some(r => r.type === 'op-card' && r.key === expiryKey(active.phase, active.until!)))) {
    return { policy, active, rows };
  }

  // Subscribers can tick together. Recheck the window under lock before recording either transition.
  return withFileLockSync(phaseLedgerPath(stateRoot) + '.expiry.lock', () => {
    memo.delete('rows:' + phaseLedgerPath(stateRoot));
    const rows = readRows(stateRoot);
    const active = activePhase(rows, policy, standingTargets(), now);
    const at = new Date(now).toISOString();
    const warn = (phase: string, until: string, of: string) => {
      const key = expiryKey(phase, until);
      const why = `${phase} ${now >= Date.parse(until) ? 'expired' : 'expires'} at ${until}. Check eln phase show or renew with eln phase set ${phase} --until <ISO> --why "<reason>".`;
      if (!rows.some(r => r.type === 'expiry-warning' && r.phase === phase && r.until === until)) {
        appendRow(stateRoot, { v: 1, type: 'expiry-warning', id: rowId('expiry-warning', at, of), at,
          by: policy.calibrator, decision: 'expiring', phase, until, of, why });
      }
      // Write the info card without re-entering liveActive (which would deadlock on this same expiry lock).
      writeOpCard(stateRoot, policy, rows, { kind: 'info', of, key, sig: null, body: why, refs: [`op-phase:${of}`] }, new Date(now), { mail: opts.mail });
    };
    // Catch up a missed warning before recording expiry, including when a prior window resumes.
    if (active.toExpire?.until) warn(active.toExpire.phase, active.toExpire.until, active.toExpire.id);
    if (due(active) && active.until && active.desiredId) warn(active.phase, active.until, active.desiredId);
    if (active.toExpire) {
      const rc = active.toExpire.recovery;
      const retro = rc ? ` · 회고: 원인 ${rc.cause} ${rc.count}건(주인 ${rc.owner}) — 해소 행 없이 창 만료 · 다시 늘면 런 닥터가 재진입` : '';
      appendRow(stateRoot, { v: 1, id: rowId('expired', at), type: 'expired', at, by: 'GUARDIAN', why: `국면 ${active.toExpire.phase} until ${active.toExpire.until} 지남 — ${active.phase} 복귀 (by ${active.by})${retro}`, decision: 'expired', of: active.toExpire.id, phase: active.toExpire.phase });
    }
    return { policy, active: { ...active, toExpire: null }, rows: readRows(stateRoot) };
  }, { breakDeadHolder: true });
}

/** Resolve both CLI writers against the same ledger snapshot. */
export function liveSet(stateRoot: string, req: SetRequest, now: Date) {
  const policy = livePhasePolicy();
  const rows = readRows(stateRoot);
  const standing = ledgerStanding(rows, policy) ?? standingTargets();
  return decideSet(req, policy, standing, liveCaps(policy), now, deciderTargets(rows, policy));
}

/** PHASE-TARGET-CARRY: the decider's last standing-phase targets on the live ledger · null = none / unreadable (never throws). */
export function liveDeciderTargets(stateRoot = elanousStateRoot()): PhaseTargets | null {
  try { return deciderTargets(readRows(stateRoot), livePhasePolicy()); } catch { return null; }
}

/** kit/stage-slots: the hourly targets in force (the phase's, else the standing numbers) · never throws. */
export function liveTargetsInForce(standing: PhaseTargets, stateRoot = elanousStateRoot(), now = Date.now()): PhaseTargets {
  try { return liveActive(stateRoot, now).active.targets; } catch { return standing; }
}

/** kit/stage-slots: the FAST window a phase opens (fast: true) · null = none. The window ends with the phase. */
export function liveFastFromPhase(stateRoot = elanousStateRoot(), now = Date.now()): { at: string; until: string; by: string; why: string; windowMin: number } | null {
  try {
    const { active, rows } = liveActive(stateRoot, now);
    if (!active.fast || !active.until) return null;
    const d = rows.find(r => r.id === active.desiredId);
    const at = d?.at ?? new Date(now).toISOString();
    return { at, until: active.until, by: `${active.by}·${active.phase}`, why: active.why, windowMin: Math.round((Date.parse(active.until) - Date.parse(at)) / MIN) };
  } catch { return null; }
}

// ── budget caps (the human-owned files) ──────────────────────────────────────────────────────────────────────────────────

export function liveCaps(policy: PhasePolicy, root = repoRoot(), stateRoot?: string): Record<string, { value: number | null; source: string }> {
  const out: Record<string, { value: number | null; source: string }> = {};
  for (const c of policy.budgetCaps) {
    const source = `${c.file} ${c.path.join('.')}`;
    try { out[c.key] = { value: pick(withOpsValues(c.file.replace('graphs/policies/', ''), parse(readFileSync(join(root, c.file), 'utf8')), { stateRoot }), c.path), source }; } catch { out[c.key] = { value: null, source: `${source} (못 읽음)` }; }
  }
  return out;
}

// ── measured (the throughput controller's hourly verdict rows) ─────────────────────────────────────────────────────────────

export const verdictPath = (stateRoot = elanousStateRoot()): string => join(stateRoot, 'loops', 'throughput-controller.jsonl');
export function liveVerdicts(stateRoot = elanousStateRoot(), max = 200): VerdictRow[] {
  const p = verdictPath(stateRoot);
  if (!existsSync(p)) return [];
  const out: VerdictRow[] = [];
  for (const l of readFileSync(p, 'utf8').trim().split('\n').slice(-2000)) {
    try { const r = JSON.parse(l) as Record<string, unknown>; if (typeof r.verdict === 'string' && typeof r.at === 'string') out.push({ at: r.at, verdict: r.verdict, landedByLane: r.landedByLane as VerdictRow['landedByLane'], lands: typeof r.lands === 'number' ? r.lands : null, greens: typeof r.greens === 'number' ? r.greens : null }); } catch { /* torn */ }
  }
  // Do not average legacy PR-only counts into the first corrected calibration.
  const first = out.findIndex(v => v.landedByLane);
  if (first >= 0) {
    for (let i = 0; i < first; i++) out[i] = { ...out[i]!, lands: null };
  }
  return out.slice(-max);
}
/** The rows a decision reads: the ledger while it is fresh, else the primary sources (./current-verdicts.ts). */
export const verdictsNow = (stateRoot: string, now: number, policy = livePhasePolicy()): readonly VerdictRow[] => liveCurrentVerdicts(stateRoot, now, policy, liveVerdicts(stateRoot));
export function measuredOf(v: readonly VerdictRow[]): Measured {
  const l = v.at(-1);
  return l ? { landedByLane: l.landedByLane, lands: l.lands, greens: l.greens, verdict: l.verdict, at: l.at, ...(l.source ? { source: l.source } : {}) } : { lands: null, greens: null, verdict: null, at: null };
}

// ── the shared tick hook: overlay → (tick) → observed ⊕ capacity rows ──────────────────────────────────────────────────────

export function readCapacityFields(sub: PhaseSubscription, stateRoot: string, now = Date.now(), stale: string[] = []): Partial<Record<CapacityField, number | null>> {
  const out: Partial<Record<CapacityField, number | null>> = {};
  const fields = Object.entries(sub.capacity) as [CapacityField, NonNullable<PhaseSubscription['capacity'][CapacityField]>][];
  // Counts of one file share one read of its end, as far back as the widest window. Three counts of an hour each read all of the desk's
  // event file, 1.1 GB, on every pass: 6.9 GB at the peak. `eventsSince` goes back past a row older than the window, and countRecent
  // stops at the newest such row, so the answer is that of the whole file.
  const ends = new Map<string, string>();
  const endOf = (file: string, path: string): string => {
    let text = ends.get(file);
    if (text === undefined) ends.set(file, text = eventsSince(path, now - Math.max(...fields.map(([, s]) => s.file === file && s.count ? s.count.windowMin : 0)) * MIN));
    return text;
  };
  for (const [f, src] of fields) {
    const p = src.file.replace('{stateRoot}', stateRoot);
    try {
      if (src.count) { out[f] = countRecent(endOf(src.file, p), src.count.where, now - src.count.windowMin * MIN, now); continue; }
      const text = readFileSync(p, 'utf8');
      const doc = src.jsonl ? (() => { const ls = text.trim().split('\n'); for (let i = ls.length - 1; i >= 0; i--) { try { const r = JSON.parse(ls[i]!) as unknown; if (pick(r, src.path, src.sum) !== null) return r; } catch { /* torn */ } } return null; })() : JSON.parse(text) as unknown;
      if (src.staleAfterMin !== undefined) {
        const at = doc && typeof doc === 'object' ? (doc as Record<string, unknown>).at : undefined;
        const time = typeof at === 'string' ? Date.parse(at) : NaN;
        if (Number.isFinite(time) && now - time > src.staleAfterMin * MIN) {
          out[f] = null; stale.push(`${f} at=${at} stale_after_min=${src.staleAfterMin}`); continue;
        }
      }
      out[f] = pick(doc, src.path, src.sum);
    } catch { out[f] = null; }
  }
  return out;
}

/** Rows of a JSONL text whose fields equal `where` with `at` in [from, now] (newest-first scan · stops at the window start). */
export function countRecent(text: string, where: Readonly<Record<string, string>>, from: number, now: number): number {
  const ls = text.trim().split('\n'); let n = 0;
  for (let i = ls.length - 1; i >= 0; i--) {
    let r: Record<string, unknown>;
    try { r = JSON.parse(ls[i]!) as Record<string, unknown>; } catch { continue; }
    const t = typeof r.at === 'string' ? Date.parse(r.at) : NaN;
    if (!Number.isFinite(t)) continue;
    if (t < from) break;
    if (t <= now && Object.entries(where).every(([k, v]) => r[k] === v)) n++;
  }
  return n;
}

export interface PhaseTickHandle { readonly policies: Record<string, number>; readonly sub: PhaseSubscription | null; finish(opts?: { dissent?: string }): void }

/** Called by the v3 supervisor tick and the guardian pulse: the policies to run with, then (after the tick) one observed ⊕ capacity
 *  row. A non-subscriber gets its own policies back and writes nothing. Fail-open: any error = the base policies, no row. */
export function phaseTickBegin(actorOrId: string, base: Readonly<Record<string, number>>, opts: { stateRoot?: string; now?: Date } = {}): PhaseTickHandle {
  const stateRoot = opts.stateRoot ?? elanousStateRoot();
  const now = opts.now ?? new Date();
  try {
    const { policy, active } = liveActive(stateRoot, now.getTime());
    const defs = liveAgentDefs(policy);
    const want = actorOrId.toUpperCase();
    const sub = defs.subs.find(s => s.actor === want || s.agentId === actorOrId) ?? null;
    if (!sub) return { policies: { ...base }, sub: null, finish: () => {} };
    const policies = overlayPolicies(base, sub, active);
    return {
      policies, sub,
      finish: (f = {}) => {
        try {
          const rows = readRows(stateRoot);
          const o = observedRowFor(sub, active, base, policies, latestObserved(rows, sub.actor), policy.observed.everyMin, now, f.dissent);
          if (o) appendRow(stateRoot, o);
          const stale: string[] = [];
          const fields = readCapacityFields(sub, stateRoot, now.getTime(), stale);
          const c = capacityRowFor(sub, active.phase, fields, policies, latestCapacity(rows, sub.actor), policy.observed.everyMin, now, stale);
          if (c) {
            appendRow(stateRoot, c);
            if (stale.length) {
              try { (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('op-phase.capacity', 'stale-source', { actor: sub.actor, reason: c.why }); } catch { /* logging must not block the tick */ }
            }
          }
          if (sub.actor === policy.resource.signer) signResourcePlans(stateRoot, now);
        } catch { /* fail-open: the show table marks the actor stale */ }
      },
    };
  } catch { return { policies: { ...base }, sub: null, finish: () => {} }; }
}

/** guardian-agent/def.ts gp(): the guardian's policy value in force (phase knob overlay) · never throws (base on any error). */
export function phaseValue(actor: string, name: string, base: number, stateRoot?: string): number {
  try {
    const root = stateRoot ?? elanousStateRoot();
    const { policy, active } = liveActive(root, Date.now(), { write: false });
    const sub = liveAgentDefs(policy).subs.find(s => s.actor === actor);
    if (!sub) return base;
    return overlayPolicies({ [name]: base }, sub, active)[name] ?? base;
  } catch { return base; }
}

/** The actor's policies in force (agent.yaml base ⊕ phase overlay) — for a reader outside the tick (the desk pass · the scale-out
 *  dispatch). A non-subscriber / any error = the base values passed (fail-open). */
export function phasePolicies(actor: string, base: Readonly<Record<string, number>> | null = null, stateRoot?: string, now = Date.now()): Record<string, number> {
  try {
    const { policy, active } = liveActive(stateRoot ?? elanousStateRoot(), now, { write: false });
    const defs = liveAgentDefs(policy);
    const b = base ?? defs.bases[actor.toUpperCase()] ?? {};
    const sub = defs.subs.find(s => s.actor === actor.toUpperCase());
    return sub ? overlayPolicies(b, sub, active) : { ...b };
  } catch { return { ...(base ?? {}) }; }
}

/** ORGAN-TARGET-FROM-PHASE-LEDGER (대표 12-17 13:1x «파이프라인별 압력 · 시간당 착지 30» · 13:2x «얼라인 방법»): the ONE reader every
 *  organ's KPI target goes through — the policy its KPI names (`$policies.<key>`), overlaid by the OP phase ledger in force
 *  (`eln phase set ACCEL --land 30` → 30 for a policy bound by `phase.targets`). The YAML number is only the base; a 12-17 13:1x
 *  measurement had TRAIN-MANAGER report «target ≥ 50» and BRD's report line ≥ 50 while the phase said 30 (three target sources).
 *  null = the key is not a number in the base · any error = the base value (fail-open — never blocks a tick). */
export function organTargetInForce(actor: string, key: string, base: Readonly<Record<string, number>>, stateRoot?: string, now = Date.now()): number | null {
  const b = base[key];
  if (typeof b !== 'number' || !Number.isFinite(b)) return null;
  const v = phasePolicies(actor, base, stateRoot, now)[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : b;
}

/** The RECOVERY hold in force (DSP · JUDGE-BUTLER · GATE-DESK) · null = none or unreadable (fail-open: nothing held). */
export function liveRecoveryHold(stateRoot?: string, now = Date.now()): RecoveryHold | null {
  try { return recoveryHold(liveActive(stateRoot ?? elanousStateRoot(), now, { write: false }).active); } catch { return null; }
}

// ── cards (incident kit · owner OP → the crown ladder) ─────────────────────────────────────────────────────────────────────

export function raiseCard(
  stateRoot: string,
  key: string,
  owner: string,
  by: string,
  detail: string,
  now: Date,
  postMail?: (from: string, key: string, to: string, body: string) => unknown,
  coordinator?: string,
): string {
  try {
    const k = require('../incident/index.js') as typeof import('../incident/index.js');
    const live = require('../incident/live.js') as typeof import('../incident/live.js');
    const mail = postMail
      ? (mailKey: string, to: string, body: string) => postMail(by, mailKey, to, body)
      : live.msgStoreMail(by);
    const io = live.liveIncidentIo(stateRoot, mail, { preserveRecipient: coordinator === 'OP', now: () => now });
    if (!io) return '사건 정책 없음 — 카드 미발행';
    const r = k.raise(io, { key, owner, by, detail, ...(coordinator ? { coordinator } : {}) }, now);
    return `카드 ${key} ${r.outcome}`;
  } catch (e) { return `카드 실패: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`; }
}

// ── RES-PLANNER (수호자 산하 자원 계획관) ⊕ GUARDIAN signature ────────────────────────────────────────────────────────────────

/** One resource plan: capacity = moving average of the resource actors' capacity rows · cost = the budget caps (spend forecast
 *  unmeasured here → null, said so) · per phase: each resource actor's phase-table knob values as the caps COS may plan up to. */
export function resourcePlanRow(stateRoot: string, now: Date): ResourcePlanRow {
  const { policy, active, rows } = liveActive(stateRoot, now.getTime());
  const defs = liveAgentDefs(policy);
  const capacity: Record<string, number | null> = {};
  for (const a of policy.resource.actors) {
    const cs = rows.filter(r => r.type === 'capacity' && r.actor === a).slice(-policy.resource.avgRows);
    for (const f of ['rate_per_h', 'room', 'queue', 'queue_age_min', 'ceiling'] as const) {
      const xs = cs.map(c => (c.type === 'capacity' ? c.fields[f] : null)).filter((x): x is number => typeof x === 'number');
      capacity[`${a}.${f}`] = xs.length ? Math.round(xs.reduce((s, x) => s + x, 0) / xs.length * 10) / 10 : null;
    }
  }
  const caps = liveCaps(policy, repoRoot(), stateRoot);
  const cost: Record<string, number | string | null> = {};
  for (const [k, c] of Object.entries(caps)) { cost[`${k}_cap`] = c.value; cost[`${k}_ask`] = (active.budgets as Record<string, number | undefined>)[k] ?? null; }
  cost.spend_forecast = null; // 후속: res spend / OR 사용 원장 이동평균 (정교화는 후속 칸)
  const refusals: string[] = [];
  for (const [k, c] of Object.entries(caps)) { const ask = (active.budgets as Record<string, number | undefined>)[k]; if (typeof ask === 'number' && c.value !== null && ask > c.value) refusals.push(`${k} ${ask} > ${c.value} (${c.source})`); }
  const plans: Record<string, Record<string, Record<string, number>>> = {};
  for (const ph of Object.keys(policy.phases)) {
    for (const a of policy.resource.actors) {
      const sub = defs.subs.find(s => s.actor === a);
      if (!sub) continue;
      for (const [knob, tbl] of Object.entries(sub.knobs)) { const v = tbl[ph] ?? defs.bases[a]?.[knob]; if (typeof v === 'number') ((plans[ph] ??= {})[a] ??= {})[knob] = v; }
    }
  }
  // COS-CALIBRATE-AUTO-ADOPT: every other sim knob's cap (op-phase.yaml sim_knobs max) rides the same signature
  const simCaps: Record<string, Record<string, Record<string, number>>> = {};
  for (const ph of Object.keys(policy.phases)) for (const k of policy.simKnobs) if (!isResourceKnob(policy, k.owner, k.knob)) ((simCaps[ph] ??= {})[k.owner] ??= {})[k.knob] = k.max;
  // PIPELINE-RNR-ONE-STREAM: each pipeline stage's capacity knob max (graphs/contracts/pipeline.yaml · not a resource actor's) rides the same
  // signature — COS raises a saturated stage only up to a signed cap (resource actors' knobs stay the plans above)
  try {
    const pc = (require('../pipeline/live.js') as typeof import('../pipeline/live.js')).loadPipelineContract();
    if (pc) for (const ph of Object.keys(policy.phases)) for (const s of pc.stages.values()) if (s.knob && s.knob.max !== null && !policy.resource.actors.includes(s.knob.actor)) ((simCaps[ph] ??= {})[s.knob.actor] ??= {})[s.knob.name] = s.knob.max;
  } catch { /* no contract → no pipeline caps signed (COS sends those knobs to OP) */ }
  const at = now.toISOString();
  const missing = Object.entries(capacity).filter(([, v]) => v === null).map(([k]) => k);
  return { v: 1, id: rowId('resource-plan', at), type: 'resource-plan', at, by: policy.resource.planner, why: `capacity 이동평균 ${policy.resource.avgRows}행${missing.length ? ` (빈 값 ${missing.length}: ${missing.join(' ')})` : ''} ⊕ 예산 상한 · 국면별 자원 손잡이 상한 = 수호자 phase 표 · 그 밖 sim 손잡이 상한 = sim_knobs max`,
    phase: active.phase, horizonH: policy.resource.horizonH, capacity, cost, plans, simCaps, sim: null, refusals };
}

/** GUARDIAN signs every unsigned plan: refusals (budget over a human cap) → refused + one card · else approved. */
export function signResourcePlans(stateRoot: string, now: Date): SignatureRow[] {
  const { policy, rows } = liveActive(stateRoot, now.getTime(), { write: false });
  const out: SignatureRow[] = [];
  for (const p of unsignedResourcePlans(rows)) {
    const at = now.toISOString();
    const ok = p.refusals.length === 0;
    const row: SignatureRow = { v: 1, id: rowId('signature', at, p.id.slice(-6)), type: 'signature', at, by: policy.resource.signer, why: ok ? '예산 상한 안 · 서명' : `예산 거부 — ${p.refusals.join(' · ')}`, of: p.id, decision: ok ? 'approved' : 'refused' };
    appendRow(stateRoot, row); out.push(row);
    if (!ok) raiseCard(stateRoot, `op-phase-budget:${p.id}`, 'OP', policy.resource.signer, `[수호자 · 자원 계획 거부] ${p.id} — ${p.refusals.join(' · ')} · 사람 한도(예산 YAML) 밖 → 대표 결정`, now);
  }
  return out;
}

// ── COS (v4: the tick decides · the dry-run is a job · the next tick collects) ────────────────────────────────────────────

export const launchKeyOf = (parts: readonly string[]): string => createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 16);
export const jobFile = (stateRoot: string, key: string): string => join(phaseJobsDir(stateRoot), `${key}.json`);

/** Why COS should calibrate now · null = not due. */
export function calibrationDue(rows: readonly PhaseRow[], active: ActivePhase, policy: PhasePolicy, measured: Measured, now: number): string | null {
  const last = lastCompletedCalibration(rows);
  if (!last) return '첫 보정';
  const lastDesired = rows.filter(r => r.type === 'desired').at(-1);
  if (lastDesired && lastDesired.at > last.at && !(lastDesired as DesiredRow).calibration) return `국면 바뀜 ${lastDesired.at.slice(11, 16)}Z`;
  const gap = measured.lands !== null && active.targets.landsPerHour > 0 ? Math.round((1 - measured.lands / active.targets.landsPerHour) * 100) : null;
  if (gap !== null && gap > policy.calibration.gapBigPct && now - Date.parse(last.at) > policy.observed.everyMin * MIN) return `격차 ${gap}% > ${policy.calibration.gapBigPct}%`;
  if (now - Date.parse(last.at) >= policy.calibration.everyMin * MIN) return `${policy.calibration.everyMin}분 지남`;
  return null;
}

/** One COS → OP card mail (first-class decision: intent decision · needsAck · deadline · or an info card). */
export interface OpMail { readonly key: string; readonly to: string; readonly body: string; readonly decision: boolean; readonly deadlineAt: string | null; readonly refs: readonly string[] }
/** One CEO card (decisions raise · telegram). */
export interface CrownCard { readonly key: string; readonly title: string; readonly body: string; readonly dueH: number }
export interface CosTickDeps {
  readonly spawnJob?: (key: string) => void;
  /** Test seam: the OP card mail · returns the mail id (null = deduped / failed). Default = the msg store of the state root. */
  readonly mail?: (m: OpMail) => number | null;
  /** Test seam: the CEO card · returns a receipt line. Default = `eln decisions raise` (detached). */
  readonly escalate?: (c: CrownCard) => string;
}
export interface CosTickOut { readonly lines: string[]; readonly submitted: string | null; readonly collected: string[] }

/** The COS calibration tick (graphs/triggers/op-phase-calibrate.yaml): collect done jobs → recommended row + OP card · watch the
 *  supervisors (diverging → incident) · auto-adopt when policy says · submit a new dry-run job when due. Never runs the sim itself. */
export function cosTick(stateRoot: string, now: Date, deps: CosTickDeps = {}): CosTickOut {
  const lines: string[] = []; const collected: string[] = [];
  const { policy, active, rows } = liveActive(stateRoot, now.getTime());
  const jobs = rows.filter((r): r is JobRow => r.type === 'job');
  const stateOf = (key: string): JobRow['state'] | null => jobs.filter(j => j.launchKey === key).at(-1)?.state ?? null;
  // ① collect
  for (const key of new Set(jobs.map(j => j.launchKey))) {
    if (stateOf(key) !== 'done') continue;
    try {
      const rec = JSON.parse(readFileSync(jobFile(stateRoot, key), 'utf8')) as { row: CalibrationRow; table: string };
      if (rec.row.decision === 'suppressed') {
        appendRow(stateRoot, rec.row);
        const at = now.toISOString();
        appendRow(stateRoot, { v: 1, id: rowId('job', at, key.slice(0, 6)), type: 'job', at, by: policy.calibrator, why: `suppressed ${rec.row.id}`, kind: 'phase-dryrun', launchKey: key, state: 'collected', of: rec.row.id, receipt: jobFile(stateRoot, key) });
        lines.push(`보정 ${rec.row.id} → suppressed(${rec.row.facts?.find(f => f.name === 'suppressed')?.value ?? 'no reason'})`);
        collected.push(rec.row.id);
        continue;
      }
      // COS-CALIBRATE-AUTO-ADOPT ①: route at collection — delegate (adoptAt = now + reject window) · op (one decision card) · noop
      const route = routeCalibration(rec.row, readRows(stateRoot), policy, active, baselineKpi(verdictsNow(stateRoot, now.getTime(), policy), policy, now.getTime()), now.getTime());
      const adoptAt = route.kind === 'delegate' ? new Date(now.getTime() + policy.delegation.rejectWindowMin * MIN).toISOString() : null;
      const row: CalibrationRow = { ...rec.row, route: route.kind, routeWhy: route.why, adoptAt };
      appendRow(stateRoot, row);
      const at = now.toISOString();
      appendRow(stateRoot, { v: 1, id: rowId('job', at, key.slice(0, 6)), type: 'job', at, by: policy.calibrator, why: `거둠 → ${rec.row.id}`, kind: 'phase-dryrun', launchKey: key, state: 'collected', of: rec.row.id, receipt: jobFile(stateRoot, key) });
      if (route.kind === 'op') lines.push(opDecisionCard(stateRoot, row, route, `${rec.table}`, now, deps));
      else lines.push(`보정 ${row.id} → ${route.kind}${adoptAt ? ` · ${adoptAt.slice(11, 16)}Z 자동 적용(그 전 기각: eln phase calibrate --reject ${row.id})` : ''} · ${route.why}`);
      collected.push(rec.row.id);
    } catch (e) { lines.push(`거둠 실패 ${key}: ${(e instanceof Error ? e.message : String(e)).slice(0, 100)}`); }
  }
  // ② observe the supervisors: decision vs actual
  for (const d of divergingActors(readRows(stateRoot), policy.observed.divergeTicks))
    lines.push(raiseCard(stateRoot, `op-phase-diverge:${d.actor}:${d.desiredId ?? 'default'}`, d.actor, policy.calibrator, `[COS 관찰] ${d.actor} 이 결정값으로 수렴 안 함 ${policy.observed.divergeTicks}틱(${d.since} 부터) — ${d.knobs.join(' · ')} · eln phase explain ${d.actor}`, now));
  // ③ auto-adopt (policy · default off)
  if (policy.calibration.autoAdoptAfterMin > 0) {
    const cur = readRows(stateRoot);
    const answered = new Set(cur.filter((r): r is CalibrationRow => r.type === 'calibration' && r.decision !== 'recommended').map(r => r.of));
    const open = cur.filter((r): r is CalibrationRow => r.type === 'calibration' && r.decision === 'recommended' && !answered.has(r.id) && now.getTime() - Date.parse(r.at) >= policy.calibration.autoAdoptAfterMin * MIN).at(-1);
    if (open) { adoptCalibration(stateRoot, open.id, `${policy.decider}(auto ${policy.calibration.autoAdoptAfterMin}분)`, now); lines.push(`자동 채택 ${open.id}`); }
  }
  // ③a–③d COS-CALIBRATE-AUTO-ADOPT: adopt inside the signed caps · verify → revert · escalate unanswered OP cards · clear the folded cards
  lines.push(...delegationStep(stateRoot, now, deps));
  // ③e PIPELINE-RNR-ONE-STREAM (대표 12-02 16:5x «COS 도 잘 통합»): the pipeline board → a saturated stage's knob one step inside the signed cap ·
  // outside → one OP first-class card · failing / waiting / silent → the stage A (the knob holds) — kit/pipeline
  try { lines.push(...(require('../pipeline/live.js') as typeof import('../pipeline/live.js')).stageCapacityStep(stateRoot, now, deps.mail ? { mail: deps.mail } : {})); }
  catch (e) { lines.push(`단계 상한 단계 실패: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`); }
  // ④ submit when due (fire & forget)
  const measured = measuredOf(verdictsNow(stateRoot, now.getTime(), policy));
  const due = calibrationDue(readRows(stateRoot), active, policy, measured, now.getTime());
  let submitted: string | null = null;
  if (due) {
    const key = launchKeyOf([active.phase, active.desiredId ?? 'default', JSON.stringify(active.knobs), measured.source ?? measured.at ?? '-', /* a rebuilt row is stamped «now»: its time would make every tick a new job */ String(Math.floor(now.getTime() / (policy.calibration.everyMin * MIN)))]);
    const st = stateOf(key);
    if (st === null) {
      const at = now.toISOString();
      appendRow(stateRoot, { v: 1, id: rowId('job', at, key.slice(0, 6)), type: 'job', at, by: policy.calibrator, why: due, kind: 'phase-dryrun', launchKey: key, state: 'queued' });
      (deps.spawnJob ?? ((k: string) => spawnJobDetached(k, stateRoot)))(key);
      submitted = key; lines.push(`의뢰 phase-dryrun ${key} (${due})`);
    } else lines.push(`의뢰 있음 ${key} (${st})`);
  }
  return { lines, submitted, collected };
}

function spawnJobDetached(key: string, stateRoot: string): void {
  const child = spawnElanous(['phase', 'job', 'run', key], { stateDir: stateRoot, detached: true, stdio: 'ignore' });
  child.unref();
}

/** The job body (`eln phase job run <key>` · a separate process): the sim-world dry-run → receipt file → job row done. */
export async function runDryrunJob(stateRoot: string, key: string, now: Date, sim?: Parameters<typeof import('./calibrate.js').calibrate>[0]['sim']): Promise<CalibrationRow> {
  const { calibrate } = await import('./calibrate.js');
  const { policy, active, rows } = liveActive(stateRoot, now.getTime());
  const defs = liveAgentDefs(policy);
  const at0 = now.toISOString();
  appendRow(stateRoot, { v: 1, id: rowId('job', at0, key.slice(0, 6)), type: 'job', at: at0, by: policy.calibrator, why: 'running', kind: 'phase-dryrun', launchKey: key, state: 'running' });
  try {
    const out = calibrate({ policy, active, rows, subs: defs.subs, bases: defs.bases, verdicts: verdictsNow(stateRoot, now.getTime(), policy), now, sources: { verdicts: 'throughput rows (kit/op-phase/current-verdicts)', ledger: '{stateRoot}/op-phase/ledger.jsonl' }, ...(sim ? { sim } : {}) });
    const p = jobFile(stateRoot, key);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(`${p}.tmp`, JSON.stringify(out)); renameSync(`${p}.tmp`, p);
    const at = new Date().toISOString();
    appendRow(stateRoot, { v: 1, id: rowId('job', at, key.slice(0, 6)), type: 'job', at, by: policy.calibrator, why: `done ${out.row.best ?? '-'}`, kind: 'phase-dryrun', launchKey: key, state: 'done', receipt: p });
    return out.row;
  } catch (e) {
    const at = new Date().toISOString();
    appendRow(stateRoot, { v: 1, id: rowId('job', at, key.slice(0, 6)), type: 'job', at, by: policy.calibrator, why: (e instanceof Error ? e.message : String(e)).slice(0, 300), kind: 'phase-dryrun', launchKey: key, state: 'failed' });
    throw e;
  }
}

/** OP adopts a recommended calibration: one `approved` calibration row ⊕ one desired row (same phase · until kept · the best plan's
 *  knobs · the realistic targets) — the supervisors converge on their next tick. */
const knobsAfter = (rec: CalibrationRow, active: ActivePhase): Record<string, Record<string, number>> => {
  const knobs: Record<string, Record<string, number>> = {};
  for (const [a, kv] of Object.entries(rec.diff ?? {})) for (const [k, v] of Object.entries(kv)) (knobs[a] ??= {})[k] = v.to;
  for (const [a, kv] of Object.entries(active.knobs)) for (const [k, v] of Object.entries(kv)) if (knobs[a]?.[k] === undefined) (knobs[a] ??= {})[k] = v;
  return knobs;
};

export function adoptCalibration(stateRoot: string, id: string, by: string, now: Date): DesiredRow {
  const { active, rows } = liveActive(stateRoot, now.getTime());
  const rec = rows.find((r): r is CalibrationRow => r.type === 'calibration' && r.id === id && r.decision === 'recommended');
  if (!rec) throw new Error(`보정 ${id} 없음(recommended 행)`);
  const best = rec.plans?.find(p => p.name === rec.best);
  if (!best) throw new Error(`보정 ${id} 에 최선안 없음`);
  const at = now.toISOString();
  appendRow(stateRoot, { v: 1, id: rowId('calibration', at, 'ok'), type: 'calibration', at, by, why: `채택 ${id}`, decision: 'approved', phase: rec.phase, of: id });
  const knobs = knobsAfter(rec, active);
  const row: DesiredRow = { v: 1, id: rowId('desired', at, 'cal'), type: 'desired', at, by, why: `보정 ${id} 채택 — ${rec.why}`.slice(0, 600), phase: active.phase, targets: active.targets, // a calibration moves knobs: its own forecast never becomes the target
    budgets: active.budgets, until: active.until, expiresAt: active.until, knobs, decision: 'approved', calibration: id };
  return appendRow(stateRoot, row);
}

/** OP rejects a calibration. Inside the reject window → COS never adopts it · after a delegated adoption of it is in force → the
 *  prior knobs come back (one revert desired ⊕ verify «reverted»). Returns what it did. */
export function rejectCalibration(stateRoot: string, id: string, by: string, why: string, now: Date): string {
  const at = now.toISOString();
  const { active, rows } = liveActive(stateRoot, now.getTime(), { write: false });
  appendRow(stateRoot, { v: 1, id: rowId('calibration', at, 'no'), type: 'calibration', at, by, why, decision: 'refused', phase: active.phase, of: id });
  const d = rows.find((r): r is DesiredRow => r.type === 'desired' && r.id === active.desiredId);
  if (d?.delegated && d.of === id) { revertDelegated(stateRoot, d, by, `${by} 기각 — ${why}`, null, now); return `기각 ${id} · 자동 적용 되돌림(직전 손잡이)`; }
  return `기각 ${id}`;
}

// ── COS-CALIBRATE-AUTO-ADOPT (CEO 12-02 14:1x · 14:2x) — adopt inside the signed caps · verify · revert · first-class OP cards ──

const OP_DB = (stateRoot: string): string => join(stateRoot, 'msg', 'messages.db');

/** The live OP card mail: one deduped message per key (provenance) · decision = intent decision ⊕ request ⊕ needsAck ⊕ deadline ·
 *  info = intent info ⊕ event. intent decision is the seat-mail first-class path (delivered past the digest · steer offer). */
export function liveOpMail(stateRoot: string, from: string): (m: OpMail) => number | null {
  return (m) => {
    try {
      const ms = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
      const { appendOnce } = require('../../msg/hand-raise-ladder.js') as typeof import('../../msg/hand-raise-ladder.js');
      const store = ms.openMsgStore(OP_DB(stateRoot));
      try {
        const w = appendOnce(store, m.key, () => ({ from, to: m.to, body: m.body, kind: m.decision ? 'request' : 'event', intent: m.decision ? 'decision' : 'info',
          ...(m.decision ? { needsAck: true, priority: 1 } : {}), ...(m.deadlineAt ? { deadlineAt: m.deadlineAt } : {}), refs: [...m.refs], correlationId: m.key }));
        return w.fresh ? w.mail.id : null;
      } finally { try { (store as { close(): void }).close(); } catch { /* closed */ } }
    } catch { return null; }
  };
}

/** The live CEO card: `eln decisions raise` (the decision-card loop carries it to telegram) · detached · fail-soft. */
export function liveCrownCard(stateRoot: string): (c: CrownCard) => string {
  return (c) => {
    const args = ['decisions', 'raise', '--title', c.title.slice(0, 120), '--category', 'scope', '--s', c.body.slice(0, 600), '--c', `${c.key} · OP 기한 넘김`,
      '--pending-question', 'Why: OP did not decide a COS calibration outside the signed caps before its deadline\nWhat changes: the knobs move (adopt) or stay (reject)\nDefault: the knobs stay as they are',
      '--option', 'adopt=Adopt:apply the calibration (eln phase calibrate --adopt)', '--option', 'reject=Reject:keep the knobs', '--option', 'other=Another way:the CEO directs',
      '--skip-recommend', 'OP deadline passed', '--no-xcheck', 'op-phase escalation', '--agent', 'op-phase-cos', '--due', `+${c.dueH}h`];
    try { const child = spawnElanous(args, { stateDir: stateRoot, detached: true, stdio: 'ignore' }); child.on('error', () => { /* the escalation row is the record */ }); child.unref(); return `CEO 카드 의뢰 ${c.key}`; }
    catch (e) { return `CEO 카드 실패: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`; }
  };
}

const fmtDiff = (rec: CalibrationRow): string => Object.entries(rec.diff ?? {}).flatMap(([a, kv]) => Object.entries(kv).map(([k, v]) => `${a}.${k} ${v.from}→${v.to}`)).join(' · ') || '없음';
const predLine = (rec: CalibrationRow): string => { const b = rec.plans?.find(p => p.name === rec.best); return b ? `«${b.name}» 착지 ${b.lands.mean}±${b.lands.sd} · 초록 ${b.greens.mean}±${b.greens.sd}(sim-world 시드 ${b.seeds.join(',')})` : '없음'; };

function writeOpCard(
  stateRoot: string,
  policy: PhasePolicy,
  rows: readonly PhaseRow[],
  c: { kind: 'decision' | 'info'; of: string; key: string; sig: string | null; body: string; refs: readonly string[] },
  now: Date,
  deps: CosTickDeps,
): string {
  if (rows.some(r => r.type === 'op-card' && r.key === c.key)) return `카드 있음 ${c.key}`;
  const deadlineAt = c.kind === 'decision' ? new Date(now.getTime() + policy.opCard.deadlineMin * MIN).toISOString() : null;
  const mailId = (deps.mail ?? liveOpMail(stateRoot, policy.calibrator))({ key: c.key, to: policy.decider, body: c.body, decision: c.kind === 'decision', deadlineAt, refs: [...c.refs, c.key] });
  const at = now.toISOString();
  const row: OpCardRow = { v: 1, id: rowId('op-card', at, c.key.replace(/[^a-z0-9]/giu, '').slice(-8).toLowerCase()), type: 'op-card', at, by: policy.calibrator, why: c.body.split('\n')[0]!.slice(0, 200), kind: c.kind, of: c.of, key: c.key, sig: c.sig, mailId, deadlineAt };
  appendRow(stateRoot, row);
  return `${c.kind === 'decision' ? 'OP 결정 카드' : 'OP 정보 카드'} ${c.key}${mailId === null ? ' (우편 없음)' : ` 우편 #${mailId}`}${deadlineAt ? ` · 기한 ${deadlineAt.slice(11, 16)}Z` : ''}`;
}

export function opCard(stateRoot: string, c: { kind: 'decision' | 'info'; of: string; key: string; sig: string | null; body: string; refs: readonly string[] }, now: Date, deps: CosTickDeps): string {
  return writeOpCard(stateRoot, livePhasePolicy(), readRows(stateRoot), c, now, deps);
}

/** An OP decision card for a calibration outside the delegation · deduped by the diff (an open unanswered card of the same diff = no second card). */
function opDecisionCard(stateRoot: string, rec: CalibrationRow, route: Route, table: string, now: Date, deps: CosTickDeps): string {
  const { policy, rows } = liveActive(stateRoot, now.getTime(), { write: false });
  const sig = diffSig(rec);
  const open = rows.find((r): r is OpCardRow => r.type === 'op-card' && r.kind === 'decision' && r.sig === sig && !cardAnswered(r, rows, policy.decider));
  if (open) return `같은 보정안 카드 열림 ${open.key} — 새 카드 없음(${rec.id})`;
  const body = `🔴 [OP 일급 결정 · COS 보정] ${rec.id} — 왜 OP 몫: ${route.why}\n무엇: ${fmtDiff(rec)}\n왜: ${rec.why.slice(0, 300)}\n시뮬 예측: ${predLine(rec)}\n결정: eln phase calibrate --adopt ${rec.id} · 기각: eln phase calibrate --reject ${rec.id} --why "<이유>" · 기한 ${policy.opCard.deadlineMin}분 넘기면 CEO 카드\n${table.slice(0, 1500)}`;
  return opCard(stateRoot, { kind: 'decision', of: rec.id, key: `op-phase-decide:${rec.id}`, sig, body, refs: [`op-phase:${rec.id}`] }, now, deps);
}

/** COS adopts inside the signed caps: calibration approved (COS · delegated) ⊕ desired (COS · delegated · of · revert · predicted floor) ⊕ one info card. */
export function adoptDelegated(stateRoot: string, rec: CalibrationRow, route: Route, baseline: Kpi, now: Date, deps: CosTickDeps = {}): DesiredRow {
  const { policy, active } = liveActive(stateRoot, now.getTime());
  const at = now.toISOString();
  const floor = predictFloor(rec, baseline, policy);
  const best = rec.plans?.find(p => p.name === rec.best);
  const revert = `eln phase calibrate --reject ${rec.id} --why "<이유>"`;
  appendRow(stateRoot, { v: 1, id: rowId('calibration', at, 'auto'), type: 'calibration', at, by: policy.calibrator, why: `위임 채택 ${rec.id} — ${route.why}`, decision: 'approved', phase: rec.phase, of: rec.id });
  const verifyAt = new Date(now.getTime() + policy.delegation.verifyAfterMin * MIN).toISOString();
  const row: DesiredRow = { v: 1, id: rowId('desired', at, 'auto'), type: 'desired', at, by: policy.calibrator, why: `보정 ${rec.id} 위임 채택(CEO 12-02 서명 상한 안) — ${route.why} · ${rec.why}`.slice(0, 600),
    phase: active.phase, targets: active.targets, budgets: active.budgets, until: active.until, expiresAt: active.until, knobs: knobsAfter(rec, active), decision: 'approved', calibration: rec.id,
    delegated: true, of: rec.id, revert, priorKnobs: active.knobs, predict: { baseline, floor, verifyAt, bestLands: best?.lands.mean ?? null, bestGreens: best?.greens.mean ?? null } };
  const committed = appendRow(stateRoot, row);
  const body = `ℹ [COS 보정 자동 적용 · 정보 · 회신 불필요] ${rec.id} → ${row.id}\n무엇: ${fmtDiff(rec)}\n왜: ${route.why} · ${rec.why.slice(0, 240)}\n시뮬 예측: ${predLine(rec)} · 실측 기준 착지 ${baseline.lands ?? '?'} 초록 ${baseline.greens ?? '?'} → 하한 착지 ${floor.lands ?? '-'} 초록 ${floor.greens ?? '-'}(${verifyAt.slice(11, 16)}Z 검증 · 하한 미달 시 교란 요인 확인 후 되돌림 또는 재측정)\n되돌리기: ${revert}`;
  opCard(stateRoot, { kind: 'info', of: rec.id, key: `op-phase-adopted:${rec.id}`, sig: diffSig(rec), body, refs: [`op-phase:${rec.id}`, `op-phase:${row.id}`] }, now, deps);
  return committed;
}

/** Undo one delegated adoption: the prior knobs (same phase · targets · until) by `by` ⊕ verify «reverted». */
function revertDelegated(stateRoot: string, d: DesiredRow, by: string, why: string, after: Kpi | null, now: Date): DesiredRow {
  const at = now.toISOString();
  const row: DesiredRow = { v: 1, id: rowId('desired', at, 'rev'), type: 'desired', at, by, why: `되돌림 ${d.id}(보정 ${d.of}) — ${why}`.slice(0, 600), phase: d.phase, targets: d.targets, budgets: d.budgets,
    until: d.until, expiresAt: d.until, knobs: d.priorKnobs ?? {}, decision: 'approved', ...(d.of ? { calibration: d.of } : {}), revertOf: d.id };
  const committed = appendRow(stateRoot, row);
  const rec = readRows(stateRoot).find((r): r is CalibrationRow => r.type === 'calibration' && r.id === d.of);
  const v: VerifyRow = { v: 1, id: rowId('verify', at, 'rev'), type: 'verify', at, by, why, of: d.id, calibration: d.of ?? '', sig: rec ? diffSig(rec) : '', verdict: 'reverted', after: after ?? { lands: null, greens: null }, floor: d.predict?.floor ?? { lands: null, greens: null } };
  appendRow(stateRoot, v);
  return committed;
}

/** One pass of the delegation duties (called from cosTick · never throws past a line). */
export function delegationStep(stateRoot: string, now: Date, deps: CosTickDeps = {}): string[] {
  const lines: string[] = [];
  try {
    const { policy, active, rows } = liveActive(stateRoot, now.getTime());
    const verdicts = verdictsNow(stateRoot, now.getTime(), policy);
    const t = now.getTime();
    // ③a adopt: the newest recommended calibration, unanswered, routed delegate (or wait), its reject window over
    const answered = new Set(rows.filter((r): r is CalibrationRow => r.type === 'calibration' && r.decision !== 'recommended').map(r => r.of));
    const newest = [...rows].reverse().find((r): r is CalibrationRow => r.type === 'calibration' && r.decision === 'recommended');
    if (newest && !answered.has(newest.id) && (newest.route === 'delegate' || newest.route === 'wait')) {
      const adoptAt = newest.adoptAt ? Date.parse(newest.adoptAt) : Date.parse(newest.at) + policy.delegation.rejectWindowMin * MIN;
      if (t >= adoptAt) {
        const baseline = baselineKpi(verdicts, policy, t);
        const route = routeCalibration(newest, rows, policy, active, baseline, t);
        if (route.kind === 'delegate') { const d = adoptDelegated(stateRoot, newest, route, baseline, now, deps); lines.push(`위임 채택 ${newest.id} → ${d.id} · 검증 ${d.predict!.verifyAt.slice(11, 16)}Z`); }
        else if (route.kind === 'op') lines.push(opDecisionCard(stateRoot, newest, route, '', now, deps));
        else lines.push(`위임 보류 ${newest.id} — ${route.kind}: ${route.why}`);
      } else lines.push(`위임 대기 ${newest.id} — ${new Date(adoptAt).toISOString().slice(11, 16)}Z(기각 창)`);
    }
    // ③b verify: delegated adoptions past verifyAt → ok · defer · revert (+ incident + OP decision card) · unknown
    for (const d of unverifiedDelegations(readRows(stateRoot))) {
      const p = d.predict;
      if (!p) continue;
      const cur = liveActive(stateRoot, t, { write: false });
      const deferred = cur.rows.filter(r => r.type === 'verify' && r.of === d.id && r.verdict === 'deferred').at(-1);
      const remeasure = deferred?.type === 'verify' && deferred.verdict === 'deferred' ? deferred.remeasure : null;
      const from = Date.parse(remeasure?.from ?? d.at);
      if (t < Date.parse(remeasure?.verifyAt ?? p.verifyAt)) continue;
      const at = now.toISOString();
      const rec = readRows(stateRoot).find((r): r is CalibrationRow => r.type === 'calibration' && r.id === d.of);
      const sig = rec ? diffSig(rec) : '';
      if (cur.active.desiredId !== d.id) { appendRow(stateRoot, { v: 1, id: rowId('verify', at, 'sup'), type: 'verify', at, by: policy.calibrator, why: `검증 전 다른 결정(${cur.active.desiredId ?? '기본 국면'})이 덮음`, of: d.id, calibration: d.of ?? '', sig, verdict: 'unknown', after: { lands: null, greens: null }, floor: p.floor }); continue; }
      const to = t + 1;
      // Throughput verdicts contain trailing-hour counts. A fresh verdict must
      // also have a fresh lookback before it can justify automatic rollback.
      const measurementStart = remeasure ? from + HOUR_MS : from;
      const after = kpiIn(verdicts, measurementStart, to);
      const v = verifyVerdict(after, p.floor);
      if (v === null) {
        if (to - measurementStart >= policy.delegation.verifyWaitMaxMin * MIN) { appendRow(stateRoot, { v: 1, id: rowId('verify', at, 'unk'), type: 'verify', at, by: policy.calibrator, why: `측정 창 실측 ${policy.delegation.verifyWaitMaxMin}분 없음 — 유지`, of: d.id, calibration: d.of ?? '', sig, verdict: 'unknown', after, floor: p.floor }); lines.push(`검증 모름 ${d.id}`); }
        else lines.push(`검증 대기 ${d.id} — 측정 창 실측 없음`);
        continue;
      }
      if (!v.worse) { appendRow(stateRoot, { v: 1, id: rowId('verify', at, 'ok'), type: 'verify', at, by: policy.calibrator, why: v.why, of: d.id, calibration: d.of ?? '', sig, verdict: 'ok', after, floor: p.floor }); lines.push(`검증 통과 ${d.id} — ${v.why}`); continue; }
      // Keep checking through this tick and include the lookback of every row
      // that supplied a KPI count, even if it started before adoption.
      const evidenceFrom = verdicts.reduce((start, row) => {
        const measuredAt = Date.parse(row.at);
        if (!(measuredAt >= measurementStart && measuredAt < to) || (row.lands === null && row.greens === null)) return start;
        return Math.min(start, measuredAt - HOUR_MS);
      }, from);
      const confounders = revertEvidence(stateRoot, verdicts, policy, evidenceFrom, to);
      if (confounders.length) {
        const next = { from: new Date(to).toISOString(), verifyAt: new Date(to + Math.max(HOUR_MS, policy.delegation.verifyAfterMin * MIN)).toISOString() };
        appendRow(stateRoot, { v: 1, id: rowId('verify', at, 'defer'), type: 'verify', at, by: policy.calibrator, why: v.why,
          of: d.id, calibration: d.of ?? '', sig, verdict: 'deferred', after, floor: p.floor,
          window: { from: new Date(evidenceFrom).toISOString(), to: next.from }, remeasure: next, confounders });
        lines.push(`되돌림 보류 ${d.id} — ${confounders.join(' · ')} · 재측정 ${next.from} → ${next.verifyAt}`);
        continue;
      }
      const r = revertDelegated(stateRoot, d, policy.calibrator, `KPI 하한 밑 — ${v.why}`, after, now);
      lines.push(`자동 되돌림 ${d.id} → ${r.id} — ${v.why}`);
      lines.push(raiseCard(stateRoot, `op-phase-revert:${d.of}`, policy.decider, policy.calibrator, `[COS 자동 되돌림] 보정 ${d.of} 적용(${d.id}) 뒤 ${v.why} → 직전 손잡이로 되돌림(${r.id})`, now));
      lines.push(opCard(stateRoot, { kind: 'decision', of: d.of ?? d.id, key: `op-phase-reverted:${d.id}`, sig: null, refs: [`op-phase:${d.id}`, `op-phase:${r.id}`],
        body: `🔴 [OP 일급 결정 · COS 자동 되돌림] 보정 ${d.of} → ${d.id} 적용 뒤 ${v.why} — 직전 손잡이로 되돌렸다(${r.id})\n무엇: ${rec ? fmtDiff(rec) : '-'} 취소\n예측 하한: 착지 ${p.floor.lands ?? '-'} 초록 ${p.floor.greens ?? '-'} · 실측 착지 ${after.lands ?? '?'} 초록 ${after.greens ?? '?'}\n결정: 그대로 두기 = 아무것도 안 함(같은 보정은 ${policy.delegation.revertedCooldownH}시간 OP 몫) · 다시 적용 = eln phase calibrate --adopt ${d.of} · 국면 바꾸기 = eln phase set …` }, now, deps));
    }
    // ③c escalate: the newest OP decision card unanswered past its deadline → one CEO card
    if (policy.opCard.escalate) {
      const cur = readRows(stateRoot);
      const card = [...cur].reverse().find((r): r is OpCardRow => r.type === 'op-card' && r.kind === 'decision');
      if (card && card.deadlineAt && t >= Date.parse(card.deadlineAt) && !cardAnswered(card, cur, policy.decider) && !cur.some(r => r.type === 'escalation' && r.of === card.id)) {
        const receipt = (deps.escalate ?? liveCrownCard(stateRoot))({ key: card.key, title: `[OP 미결정 ${policy.opCard.deadlineMin}분] COS 보정 ${card.of}`, body: card.why, dueH: policy.opCard.crownDueH });
        const at = now.toISOString();
        const row: EscalationRow = { v: 1, id: rowId('escalation', at), type: 'escalation', at, by: policy.calibrator, why: `OP 카드 ${card.key} 기한 ${card.deadlineAt.slice(11, 16)}Z 넘김`, of: card.id, to: 'CROWN', receipt };
        appendRow(stateRoot, row);
        lines.push(`CEO 에스컬레이션 ${card.key} — ${receipt}`);
      }
    }
    // ③d the old incident cards (one per calibration id → flood:COS after 12 open) are superseded by the OP cards above
    lines.push(...clearFoldedCalibrationIncidents(stateRoot, policy.calibrator, now));
  } catch (e) { lines.push(`위임 단계 실패: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`); }
  return lines;
}

/** Resolve the open per-calibration incidents and the COS flood roll-up (they hid every card since 12-01 21:06Z) · once (none open = no-op). */
export function clearFoldedCalibrationIncidents(stateRoot: string, by: string, now: Date): string[] {
  try {
    const k = require('../incident/index.js') as typeof import('../incident/index.js');
    const live = require('../incident/live.js') as typeof import('../incident/live.js');
    const io = live.liveIncidentIo(stateRoot, () => null);
    if (!io) return [];
    const open = k.readIncidents(io).filter(i => i.state !== 'resolved' && (i.key.startsWith('op-phase-calibration:') || i.key === `flood:${by}`));
    for (const i of open) k.resolve(io, i.key, { by, why: 'COS-CALIBRATE-AUTO-ADOPT — 보정 카드는 OP 일급 결정 우편(op-card)으로 이관 · 묶인 사건 정리' }, now);
    return open.length ? [`묶인 보정 사건 ${open.length}건 정리(flood:${by} 포함)`] : [];
  } catch { return []; }
}

// ── RECOVERY — the emergency path (대표 12-01 22:1x · pre-approved · skips the COS loop) ─────────────────────────────────────

export interface RecoveryRequest { readonly cause: string; readonly count: number; readonly hands: readonly string[]; readonly owner: string; readonly kinds: readonly string[]; readonly cells?: readonly string[]; readonly prs?: readonly number[]; readonly by?: string; readonly why?: string }

/** The run doctor's cluster: one incident row ⊕ one phase-request row · auto_enter → the RECOVERY desired row at once + an OP card
 *  it can cancel. A RECOVERY already open for the same cause → only the incident row (no second phase). */
export function requestRecovery(stateRoot: string, req: RecoveryRequest, now: Date): { incident: string; desired: string | null; line: string } {
  const { policy, active } = liveActive(stateRoot, now.getTime());
  const by = (req.by ?? policy.recovery.requester).toUpperCase();
  const at = now.toISOString();
  const incident = { v: 1 as const, id: rowId('incident', at, req.cause.replace(/[^a-z0-9]/giu, '').slice(0, 12).toLowerCase()), type: 'incident' as const, at, by, why: req.why ?? `같은 원인 ${req.count}건`, cause: req.cause, count: req.count, hands: req.hands, owner: req.owner.toUpperCase(), kinds: req.kinds };
  appendRow(stateRoot, incident);
  if (active.phase === 'RECOVERY' && active.recovery?.cause === req.cause) return { incident: incident.id, desired: active.desiredId, line: `수습 국면 이미 열림(${req.cause}) — 사건 행만` };
  if (!policy.recovery.autoEnter || !policy.phases.RECOVERY) {
    appendRow(stateRoot, { v: 1, id: rowId('phase-request', at), type: 'phase-request', at, by, why: 'auto_enter 꺼짐 — OP 결정 대기', phase: 'RECOVERY', of: incident.id, cause: req.cause, decision: 'refused', desiredId: null });
    raiseCard(stateRoot, `op-phase-recovery:${req.cause}`, policy.recovery.notify, by, `[${by} → OP · 수습 국면 요청] 원인 ${req.cause} ${req.count}건 · 손 ${req.hands.join(',') || '-'} · 주인 ${req.owner} — auto_enter 꺼짐 · 진입: eln phase set RECOVERY --why "<원인>"`, now);
    return { incident: incident.id, desired: null, line: 'auto_enter 꺼짐 — OP 카드' };
  }
  const until = new Date(now.getTime() + policy.recovery.windowMin * MIN).toISOString();
  const recovery = { cause: req.cause, count: req.count, hands: req.hands, owner: req.owner.toUpperCase(), kinds: req.kinds, incidentId: incident.id, ...(req.cells?.length ? { cells: req.cells } : {}), ...(req.prs?.length ? { prs: req.prs } : {}) };
  const desired: DesiredRow = { v: 1, id: rowId('desired', at, 'rcv'), type: 'desired', at, by, why: `수습 — 원인 ${req.cause} ${req.count}건 (사전 승인 국면 · COS 보정 건너뜀)`, phase: 'RECOVERY', targets: active.targets, budgets: {}, until, expiresAt: until, decision: 'approved', recovery };
  appendRow(stateRoot, { v: 1, id: rowId('phase-request', at), type: 'phase-request', at, by, why: 'auto_enter', phase: 'RECOVERY', of: incident.id, cause: req.cause, decision: 'approved', desiredId: desired.id });
  appendRow(stateRoot, desired);
  raiseCard(stateRoot, `op-phase-recovery:${req.cause}`, policy.recovery.notify, by, `[${by} → OP · 수습 국면 자동 진입] 원인 ${req.cause} ${req.count}건 · 손 ${req.hands.join(',') || '-'} · 주인 ${req.owner} · kind ${req.kinds.join(',') || '-'} · ~${until.slice(11, 16)}Z · 취소: eln phase set ${policy.defaultPhase} --why "수습 취소"`, now);
  return { incident: incident.id, desired: desired.id, line: `수습 국면 진입 ${desired.id} ~${until}` };
}

/** The run doctor's «원인 해소»: one resolved row · the RECOVERY of that cause closes → the default phase + one retro line. */
export function resolveRecovery(stateRoot: string, cause: string, by: string, why: string, now: Date): string {
  const { policy, active, rows } = liveActive(stateRoot, now.getTime());
  const at = now.toISOString();
  const inc = [...rows].reverse().find(r => r.type === 'incident' && r.cause === cause);
  appendRow(stateRoot, { v: 1, id: rowId('resolved', at), type: 'resolved', at, by: by.toUpperCase(), why, cause, of: inc?.id ?? null });
  if (active.phase !== 'RECOVERY' || active.recovery?.cause !== cause) return `해소 행만(수습 국면 아님 · 지금 ${active.phase})`;
  const mins = Math.round((now.getTime() - Date.parse(rows.find(r => r.id === active.desiredId)?.at ?? at)) / MIN);
  const def = policy.phases[policy.defaultPhase]!;
  appendRow(stateRoot, { v: 1, id: rowId('desired', at, 'end'), type: 'desired', at, by: by.toUpperCase(), why: `수습 해제 — 원인 ${cause} 해소 ${mins}분 · 회고: ${why}`, phase: def.name, targets: def.targets ?? ledgerStanding(rows, policy) ?? standingTargets(), budgets: {}, until: null, expiresAt: null, decision: 'approved' });
  return `수습 해제 ${mins}분 → ${def.name}`;
}
