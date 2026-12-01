// OP-PHASE-LEDGER — live deps (files · agent.yaml phase blocks · incident cards · the v4 job adapter). Never throws on a read: a
// missing / torn ledger or policy = the default phase and the agents' own policies (the v3 behaviour, unchanged).
//
// Writers (all append one row to {stateRoot}/op-phase/ledger.jsonl):
//   `eln phase set` (OP · desired | refusal) · the shared tick hook (observed ⊕ capacity · each subscriber) · GUARDIAN (signature ·
//   on its pulse) · RES-PLANNER (resource-plan · graphs/triggers/res-planner.yaml) · COS (job · calibration · graphs/triggers/
//   op-phase-calibrate.yaml) · `eln phase calibrate --adopt` (OP · desired with knobs ⊕ calibration approved) · anyone reading the
//   ledger after `until` (expired, once).
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { spawnElanous } from '../../instance/spawn-elanous.js';
import {
  activePhase, capacityRowFor, divergingActors, latestCapacity, latestObserved, observedRowFor, overlayPolicies, parseLedger, parsePhasePolicy, parsePhaseSubscription, pick, rowId,
  unsignedResourcePlans, type ActivePhase, type CalibrationRow, type CapacityField, type DesiredRow, type JobRow, type Measured, type PhasePolicy, type PhaseRow,
  type PhaseSubscription, type PhaseTargets, type ResourcePlanRow, type SignatureRow,
} from './index.js';
import type { VerdictRow } from './calibrate.js';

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

/** The standing numbers (graphs/policies/throughput-targets.yaml targets) — read directly (kit/stage-slots reads this kit). */
export function standingTargets(root = repoRoot()): PhaseTargets {
  const p = join(root, 'graphs', 'policies', 'throughput-targets.yaml');
  return cached(`standing:${p}`, p, () => {
    const t = ((parse(readFileSync(p, 'utf8')) as { targets?: Record<string, unknown> }).targets ?? {});
    const n = (k: string): number => { const v = t[k]; if (typeof v !== 'number' || v <= 0) throw new Error(`throughput-targets policy: invalid targets.${k}`); return v; };
    return { landsPerHour: n('lands_per_hour'), greensPerHour: n('greens_per_hour') };
  });
}

export function readRows(stateRoot = elanousStateRoot()): PhaseRow[] {
  const p = phaseLedgerPath(stateRoot);
  return cached(`rows:${p}`, p, () => (existsSync(p) ? parseLedger(readFileSync(p, 'utf8')) : []));
}
export function appendRow(stateRoot: string, row: PhaseRow): void {
  const p = phaseLedgerPath(stateRoot);
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, `${JSON.stringify(row)}\n`);
  memo.delete(`rows:${p}`);
}

// ── agent.yaml phase blocks ⊕ every agent's base policies ────────────────────────────────────────────────────────────────

export interface AgentDefs { readonly subs: readonly PhaseSubscription[]; readonly bases: Record<string, Record<string, number>>; readonly dirOf: Record<string, string>; readonly errors: readonly string[] }
export function liveAgentDefs(policy: PhasePolicy, root = repoRoot()): AgentDefs {
  const dir = agentsDir(root);
  let ids: string[] = [];
  try { ids = readdirSync(dir).filter(d => existsSync(join(dir, d, 'agent.yaml'))); } catch { ids = []; }
  const key = ids.map(d => `${d}:${mtime(join(dir, d, 'agent.yaml'))}`).join('|');
  const hit = memo.get(`agents:${dir}`);
  if (hit && hit.m === key.length && (hit.v as AgentDefs & { key: string }).key === key) return hit.v as AgentDefs;
  const subs: PhaseSubscription[] = []; const bases: Record<string, Record<string, number>> = {}; const dirOf: Record<string, string> = {}; const errors: string[] = [];
  for (const d of ids) {
    try {
      const doc = parse(readFileSync(join(dir, d, 'agent.yaml'), 'utf8')) as Record<string, unknown>;
      const ident = (doc.identity ?? {}) as { id?: string; address?: string };
      const actor = String(ident.address ?? ident.id ?? d).toUpperCase();
      const pol: Record<string, number> = {};
      for (const [k, v] of Object.entries((doc.policies ?? {}) as Record<string, unknown>)) if (typeof v === 'number') pol[k] = v;
      bases[actor] = pol; dirOf[actor] = d;
      const s = parsePhaseSubscription(doc, Object.keys(policy.phases));
      if (s) subs.push(s);
    } catch (e) { errors.push(`${d}: ${e instanceof Error ? e.message : String(e)}`); }
  }
  const v = { subs, bases, dirOf, errors, key };
  memo.set(`agents:${dir}`, { m: key.length, v });
  return v;
}

// ── the phase in force (and its expiry row, once) ──────────────────────────────────────────────────────────────────────────

export function liveActive(stateRoot = elanousStateRoot(), now = Date.now(), opts: { write?: boolean } = {}): { policy: PhasePolicy; active: ActivePhase; rows: PhaseRow[] } {
  const policy = livePhasePolicy();
  const rows = readRows(stateRoot);
  const active = activePhase(rows, policy, standingTargets(), now);
  if (active.toExpire && opts.write !== false) {
    const at = new Date(now).toISOString();
    const rc = active.toExpire.recovery;
    const retro = rc ? ` · 회고: 원인 ${rc.cause} ${rc.count}건(주인 ${rc.owner}) — 해소 행 없이 창 만료 · 다시 늘면 런 닥터가 재진입` : '';
    appendRow(stateRoot, { v: 1, id: rowId('expired', at), type: 'expired', at, by: 'GUARDIAN', why: `국면 ${active.toExpire.phase} until ${active.toExpire.until} 지남 — ${policy.defaultPhase} 복귀${retro}`, decision: 'expired', of: active.toExpire.id, phase: active.toExpire.phase });
    return { policy, active: { ...active, toExpire: null }, rows: readRows(stateRoot) };
  }
  return { policy, active, rows };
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

export function liveCaps(policy: PhasePolicy, root = repoRoot()): Record<string, { value: number | null; source: string }> {
  const out: Record<string, { value: number | null; source: string }> = {};
  for (const c of policy.budgetCaps) {
    const source = `${c.file} ${c.path.join('.')}`;
    try { out[c.key] = { value: pick(parse(readFileSync(join(root, c.file), 'utf8')), c.path), source }; } catch { out[c.key] = { value: null, source: `${source} (못 읽음)` }; }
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
    try { const r = JSON.parse(l) as Record<string, unknown>; if (typeof r.verdict === 'string' && typeof r.at === 'string') out.push({ at: r.at, verdict: r.verdict, lands: typeof r.lands === 'number' ? r.lands : null, greens: typeof r.greens === 'number' ? r.greens : null }); } catch { /* torn */ }
  }
  return out.slice(-max);
}
export function measuredOf(v: readonly VerdictRow[]): Measured {
  const l = v.at(-1);
  return l ? { lands: l.lands, greens: l.greens, verdict: l.verdict, at: l.at } : { lands: null, greens: null, verdict: null, at: null };
}

// ── the shared tick hook: overlay → (tick) → observed ⊕ capacity rows ──────────────────────────────────────────────────────

export function readCapacityFields(sub: PhaseSubscription, stateRoot: string): Partial<Record<CapacityField, number | null>> {
  const out: Partial<Record<CapacityField, number | null>> = {};
  for (const [f, src] of Object.entries(sub.capacity) as [CapacityField, NonNullable<PhaseSubscription['capacity'][CapacityField]>][]) {
    const p = src.file.replace('{stateRoot}', stateRoot);
    try {
      const text = readFileSync(p, 'utf8');
      const doc = src.jsonl ? (() => { const ls = text.trim().split('\n'); for (let i = ls.length - 1; i >= 0; i--) { try { const r = JSON.parse(ls[i]!) as unknown; if (pick(r, src.path, src.sum) !== null) return r; } catch { /* torn */ } } return null; })() : JSON.parse(text) as unknown;
      out[f] = pick(doc, src.path, src.sum);
    } catch { out[f] = null; }
  }
  return out;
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
          const c = capacityRowFor(sub, active.phase, readCapacityFields(sub, stateRoot), policies, latestCapacity(rows, sub.actor), policy.observed.everyMin, now);
          if (c) appendRow(stateRoot, c);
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

// ── cards (incident kit · owner OP → the crown ladder) ─────────────────────────────────────────────────────────────────────

export function raiseCard(stateRoot: string, key: string, owner: string, by: string, detail: string, now: Date): string {
  try {
    const k = require('../incident/index.js') as typeof import('../incident/index.js');
    const live = require('../incident/live.js') as typeof import('../incident/live.js');
    const io = live.liveIncidentIo(stateRoot, live.msgStoreMail(by));
    if (!io) return '사건 정책 없음 — 카드 미발행';
    const r = k.raise(io, { key, owner, by, detail }, now);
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
  const caps = liveCaps(policy);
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
  const at = now.toISOString();
  const missing = Object.entries(capacity).filter(([, v]) => v === null).length;
  return { v: 1, id: rowId('resource-plan', at), type: 'resource-plan', at, by: policy.resource.planner, why: `capacity 이동평균 ${policy.resource.avgRows}행${missing ? ` (빈 값 ${missing})` : ''} ⊕ 예산 상한 · 국면별 자원 손잡이 상한 = 수호자 phase 표`,
    phase: active.phase, horizonH: policy.resource.horizonH, capacity, cost, plans, sim: null, refusals };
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
  const last = [...rows].reverse().find((r): r is CalibrationRow => r.type === 'calibration' && r.decision === 'recommended');
  if (!last) return '첫 보정';
  const lastDesired = rows.filter(r => r.type === 'desired').at(-1);
  if (lastDesired && lastDesired.at > last.at && !(lastDesired as DesiredRow).calibration) return `국면 바뀜 ${lastDesired.at.slice(11, 16)}Z`;
  const gap = measured.lands !== null && active.targets.landsPerHour > 0 ? Math.round((1 - measured.lands / active.targets.landsPerHour) * 100) : null;
  if (gap !== null && gap > policy.calibration.gapBigPct && now - Date.parse(last.at) > policy.observed.everyMin * MIN) return `격차 ${gap}% > ${policy.calibration.gapBigPct}%`;
  if (now - Date.parse(last.at) >= policy.calibration.everyMin * MIN) return `${policy.calibration.everyMin}분 지남`;
  return null;
}

export interface CosTickDeps { readonly spawnJob?: (key: string) => void }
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
      appendRow(stateRoot, rec.row);
      const at = now.toISOString();
      appendRow(stateRoot, { v: 1, id: rowId('job', at, key.slice(0, 6)), type: 'job', at, by: policy.calibrator, why: `거둠 → ${rec.row.id}`, kind: 'phase-dryrun', launchKey: key, state: 'collected', of: rec.row.id, receipt: jobFile(stateRoot, key) });
      lines.push(raiseCard(stateRoot, `op-phase-calibration:${rec.row.id}`, policy.decider, policy.calibrator, `[COS 보정 기안 → OP 결정] ${rec.row.why}\n${rec.table}`, now));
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
  // ④ submit when due (fire & forget)
  const measured = measuredOf(liveVerdicts(stateRoot));
  const due = calibrationDue(readRows(stateRoot), active, policy, measured, now.getTime());
  let submitted: string | null = null;
  if (due) {
    const key = launchKeyOf([active.phase, active.desiredId ?? 'default', JSON.stringify(active.knobs), measured.at ?? '-', String(Math.floor(now.getTime() / (policy.calibration.everyMin * MIN)))]);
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
    const out = calibrate({ policy, active, rows, subs: defs.subs, bases: defs.bases, verdicts: liveVerdicts(stateRoot), now, sources: { verdicts: '{stateRoot}/loops/throughput-controller.jsonl', ledger: '{stateRoot}/op-phase/ledger.jsonl' }, ...(sim ? { sim } : {}) });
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
export function adoptCalibration(stateRoot: string, id: string, by: string, now: Date): DesiredRow {
  const { policy, active, rows } = liveActive(stateRoot, now.getTime());
  const rec = rows.find((r): r is CalibrationRow => r.type === 'calibration' && r.id === id && r.decision === 'recommended');
  if (!rec) throw new Error(`보정 ${id} 없음(recommended 행)`);
  const best = rec.plans?.find(p => p.name === rec.best);
  if (!best) throw new Error(`보정 ${id} 에 최선안 없음`);
  const at = now.toISOString();
  appendRow(stateRoot, { v: 1, id: rowId('calibration', at, 'ok'), type: 'calibration', at, by, why: `채택 ${id}`, decision: 'approved', phase: rec.phase, of: id });
  const knobs: Record<string, Record<string, number>> = {};
  for (const [a, kv] of Object.entries(rec.diff ?? {})) for (const [k, v] of Object.entries(kv)) (knobs[a] ??= {})[k] = v.to;
  for (const [a, kv] of Object.entries(active.knobs)) for (const [k, v] of Object.entries(kv)) if (knobs[a]?.[k] === undefined) (knobs[a] ??= {})[k] = v;
  const row: DesiredRow = { v: 1, id: rowId('desired', at, 'cal'), type: 'desired', at, by, why: `보정 ${id} 채택 — ${rec.why}`.slice(0, 600), phase: active.phase, targets: rec.targets ?? active.targets,
    budgets: active.budgets, until: active.until, expiresAt: active.until, knobs, decision: 'approved', calibration: id };
  appendRow(stateRoot, row);
  void policy;
  return row;
}

export function rejectCalibration(stateRoot: string, id: string, by: string, why: string, now: Date): void {
  const at = now.toISOString();
  appendRow(stateRoot, { v: 1, id: rowId('calibration', at, 'no'), type: 'calibration', at, by, why, decision: 'refused', phase: liveActive(stateRoot, now.getTime(), { write: false }).active.phase, of: id });
}

// ── RECOVERY — the emergency path (대표 12-01 22:1x · pre-approved · skips the COS loop) ─────────────────────────────────────

export interface RecoveryRequest { readonly cause: string; readonly count: number; readonly hands: readonly string[]; readonly owner: string; readonly kinds: readonly string[]; readonly by?: string; readonly why?: string }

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
  const recovery = { cause: req.cause, count: req.count, hands: req.hands, owner: req.owner.toUpperCase(), kinds: req.kinds, incidentId: incident.id };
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
  appendRow(stateRoot, { v: 1, id: rowId('desired', at, 'end'), type: 'desired', at, by: by.toUpperCase(), why: `수습 해제 — 원인 ${cause} 해소 ${mins}분 · 회고: ${why}`, phase: def.name, targets: def.targets ?? standingTargets(), budgets: {}, until: null, expiresAt: null, decision: 'approved' });
  return `수습 해제 ${mins}분 → ${def.name}`;
}
