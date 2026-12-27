// kit/elan-organ/stage-jam-live — the writer half of TC-STAGE-JAM-PRESCRIBE (pure judge = stage-jam.ts · table =
// graphs/policies/tc-stage-jam.yaml). Called once per organ tick from coordinator-observe (the elan-organ.observe code node).
//   inputs  = the stage facts (the bottleneck doctor's last observation `metrics` · scenes inject) ⊕ the targets in force (phase ledger)
//   step    = head state (one Rx per stage · cause · head) · the per-stage / per-hour cap · the runaway stop (act 0 ⊕ one OP line) ·
//             owner liveness on facts (organ_stalled:<ADDRESS> → liaison-map deputy → up) ⊕ the organ's liveness gate · one wake line
//             to the owner per written row (once per key).
// 세 얼굴: 관측 = organ-observe.json `stageJam` ⊕ <state>/elan/organs/<organ>/stage-jam.json / 판단 근거 = the table ⊕ the phase
//   targets / 수복과 인계 = the Rx row (sweep: verified · owner → COS → OP) ⊕ the OP runaway line.
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { appendRxOnce, readRx, rxRow, type ElanLedgerPolicy } from '../elan-ledger/index.js';
import type { OrganMailPort } from './coordinator-observe.js';
import type { OrganSpec } from './spec.js';
import { stageMeterLogPath } from '../stage-meter/paths.js';
import { emptyStageJamState, judgeStageJam, loadStageJamPolicy, type StageFacts, type StageJamPolicy, type StageJamState, type StageTargets } from './stage-jam.js';

const MIN_MS = 60_000; // not-policy: unit conversion
const HOUR_MS = 60 * MIN_MS; // not-policy: «per hour» = 60 min

export interface StageJamInputs { readonly policy: StageJamPolicy; readonly facts: StageFacts | null; readonly targets: StageTargets; readonly factsWhy: string | null }
export interface StageJamObservation {
  readonly stage: string | null; readonly cause: string | null; readonly owner: string | null; readonly verify: string | null;
  readonly evidence: readonly string[]; readonly unmeasured: readonly string[];
  /** written = a new Rx this tick · held = the head already has its row · capped / runaway = no row (why) · none = no short stage */
  readonly result: 'written' | 'held' | 'capped' | 'runaway' | 'none' | 'unmeasured';
  readonly row: string | null; readonly why: string;
  readonly targets: Readonly<Record<string, number | null>>;
}

/** The last JSON row of a jsonl file (tail read · null = none). */
function lastRow(path: string, bytes = 262_144): Record<string, unknown> | null { // not-policy: one doctor row is ≪ 256 KB
  if (!existsSync(path)) return null;
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size; const len = Math.min(size, bytes); const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n').filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) { try { const v = JSON.parse(lines[i]!); if (v && typeof v === 'object') return v as Record<string, unknown>; } catch { /* a torn line */ } }
    return null;
  } finally { closeSync(fd); }
}

/** Live facts: the doctor's last observation metrics (numbers only) ⊕ its age · null = unreadable (the reason rides `why`). */
export function liveStageFacts(stateRoot: string, now: Date): { facts: StageFacts | null; ageMin: number | null; why: string | null } {
  const row = lastRow(stageMeterLogPath(stateRoot)); // TC stage meter (대표 12-21 · absorbed the doctor's observation)
  const m = row?.metrics;
  if (!m || typeof m !== 'object') return { facts: null, ageMin: null, why: 'stage-meter observation unreadable' };
  const at = typeof row?.at === 'string' ? Date.parse(row.at) : NaN;
  return { facts: Object.fromEntries(Object.entries(m as Record<string, unknown>).filter(([, v]) => typeof v === 'number' && Number.isFinite(v)) as [string, number][]),
    // an observation with no time is as good as stale (unknown age is never fresh)
    ageMin: Number.isFinite(at) ? Math.max(0, (now.getTime() - at) / MIN_MS) : Number.POSITIVE_INFINITY, why: null };
}

/** Live targets: the phase ledger in force (ACCEL land 30 …) — never a YAML copy. */
export function liveStageTargets(stateRoot: string, now: Date): StageTargets {
  const { liveTargetsInForce, standingTargets } = require('../op-phase/live.js') as typeof import('../op-phase/live.js');
  try {
    const t = liveTargetsInForce(standingTargets(), stateRoot, now.getTime());
    return { lands_per_hour: t.landsPerHour, ready_to_claim_per_hour: t.landsPerHour, greens_per_hour: t.greensPerHour };
  } catch { return {}; }
}

/** The facts port a scene injects: the facts ⊕ their age (null = fresh by construction) · null = unreadable. */
export type StageFactsPort = () => { readonly facts: StageFacts; readonly ageMin: number | null } | null;

/** null = this organ declares no stage table (UX · MK). Facts older than facts_max_age_min become null (unmeasured · r1 m1) — the
 *  writer makes no row on them and the sweep reads no number from them (no «verified» on a stale recovery). */
export function stageJamInputs(organ: string, stateRoot: string, now: Date, facts?: StageFactsPort, targets?: (now: Date) => StageTargets): StageJamInputs | null {
  const policy = loadStageJamPolicy(organ);
  if (!policy) return null;
  const f = facts ? (() => { const r = facts(); return r ? { facts: r.facts, ageMin: r.ageMin, why: null } : { facts: null, ageMin: null, why: 'stage facts unreadable' }; })() : liveStageFacts(stateRoot, now);
  const stale = f.facts && f.ageMin !== null && f.ageMin > policy.factsMaxAgeMin;
  return { policy, facts: stale ? null : f.facts,
    factsWhy: stale ? `stage facts stale: ${Number.isFinite(f.ageMin!) ? Math.round(f.ageMin!) : '?'} min > ${policy.factsMaxAgeMin}` : f.facts ? null : f.why ?? 'stage facts unreadable',
    targets: targets ? targets(now) : liveStageTargets(stateRoot, now) };
}

const statePath = (rxFile: string): string => join(dirname(rxFile), 'stage-jam.json');
function readState(path: string): StageJamState {
  try { const s = JSON.parse(readFileSync(path, 'utf8')) as StageJamState; return { heads: s.heads ?? {}, pending: s.pending ?? {}, attempts: s.attempts ?? {}, unsent: s.unsent ?? [], ...(s.runawayNotified ? { runawayNotified: s.runawayNotified } : {}) }; }
  catch { return emptyStageJamState(); }
}
function writeState(path: string, s: StageJamState): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(s)); renameSync(tmp, path);
}

/** Owner liveness on the facts the organ already reads: a sub-coordinator whose loop body stalled past the table's bound is silent →
 *  liaison-map deputy, then up (the organ itself is never returned). The organ's own liveness gate (`ownerOf`) runs after. */
export function liveOnFacts(owner: string, p: StageJamPolicy, facts: StageFacts, link: (a: string) => { deputy: string | null; up: string | null }): { owner: string; why: string | null } {
  const stalled = (a: string): number | null => { const v = facts[`organ_stalled:${a}`]; return typeof v === 'number' && Number.isFinite(v) ? v : null; };
  const self = p.organ.toUpperCase(); const seen = new Set<string>(); const notes: string[] = [];
  let cur = owner.toUpperCase();
  for (let i = 0; i < 8; i++) { // not-policy: a chain bound
    seen.add(cur);
    const age = stalled(cur);
    if (cur !== self && (age === null || age < p.ownerStalledMaxMin)) return { owner: cur, why: notes.length ? notes.join(' · ') : null };
    const l = link(cur);
    const next = [l.deputy, l.up].find((a): a is string => !!a && !seen.has(a.toUpperCase())) ?? null;
    notes.push(cur === self ? `${cur} is the organ itself → ${next ?? 'none'}` : `${cur} tick stalled ${Math.round(age!)} min ≥ ${p.ownerStalledMaxMin} → ${next ?? 'none'}`);
    if (!next) break;
    cur = next.toUpperCase();
  }
  return { owner: owner.toUpperCase(), why: `${notes.join(' · ')} · no live owner — kept` };
}

export function liaisonLink(): (a: string) => { deputy: string | null; up: string | null } {
  const { loadLiaisonMap } = require('../liaison/index.js') as typeof import('../liaison/index.js');
  const map = loadLiaisonMap();
  return a => ({ deputy: map?.actors.get(a)?.deputy ?? null, up: map?.actors.get(a)?.up ?? null });
}

/** The creation time of a stage row: its id ends `@<ISO>` (the write time) — status changes never move it (r1 m4). */
const createdAt = (id: string): number => Date.parse(id.slice(id.lastIndexOf('@') + 1));

export function stageJamStep(o: { tablePublished?: boolean; spec: OrganSpec; stateRoot: string; now: Date; rxFile: string; inputs: StageJamInputs;
  ownerOf: (a: string) => { owner: string; why: string | null }; mail?: OrganMailPort; ledger: ElanLedgerPolicy;
  link?: (a: string) => { deputy: string | null; up: string | null } }): StageJamObservation {
  const { policy: p, facts, targets } = o.inputs;
  const tgt = Object.fromEntries(Object.entries(targets).map(([k, v]) => [k, typeof v === 'number' ? v : null]));
  const sp = statePath(o.rxFile);
  const st = readState(sp);
  const pending = (st.pending ??= {}); const unsent = (st.unsent ??= []);
  const nowMs = o.now.getTime(); const at = o.now.toISOString();
  const self = o.spec.id.toUpperCase();
  // one wake line · a post that throws is kept and retried on the next tick (the key dedupes a line that did land · r1 should-2)
  const post = (to: string, body: string, key: string): void => {
    try { o.mail?.notify?.(to, self, body, key); } catch { if (!unsent.some(u => u.key === key)) unsent.push({ to, body, key }); }
  };
  const flush = (): void => {
    for (const u of unsent.splice(0)) post(u.to, u.body, u.key);
  };
  const j = facts ? judgeStageJam(p, facts, targets) : null;
  const done = (r: { owner: string | null; result: StageJamObservation['result']; row: string | null; why: string }, opts: { flush?: boolean } = {}): StageJamObservation => {
    if (opts.flush !== false) flush();
    writeState(sp, st);
    return { targets: tgt, stage: j?.stage ?? null, cause: j?.cause?.id ?? null, verify: j?.verify ?? null, evidence: j?.evidence ?? [], unmeasured: j?.unmeasured ?? [], ...r };
  };
  // stale or unreadable facts: no judgement, no head change (a stale tick says nothing about recovery)
  if (!j) return done({ owner: null, result: 'unmeasured', row: null, why: o.inputs.factsWhy ?? 'stage facts unreadable' });
  // a head (written or held back) lives while its stage stays short on the same cause and verify bound — a recovered, moved or
  // retargeted stage opens a fresh head next time (S13 · a phase retarget is a new number for the owner)
  const same = (h: { cause: string; verify?: string | null } | undefined, s: string) => !!h && s === j.stage && h.cause === j.cause?.id && (h.verify ?? null) === j.verify;
  for (const s of Object.keys(st.heads)) if (!same(st.heads[s], s)) delete st.heads[s];
  for (const s of Object.keys(pending)) if (!same(pending[s], s)) delete pending[s];
  for (const s of Object.keys(st.attempts)) { st.attempts[s] = st.attempts[s]!.filter(t => nowMs - Date.parse(t) < HOUR_MS); if (!st.attempts[s]!.length) delete st.attempts[s]; }
  if (!j.stage || !j.cause) return done({ owner: null, result: j.unmeasured.length ? 'unmeasured' : 'none', row: null, why: j.unmeasured.length ? `no short stage measured · unmeasured: ${j.unmeasured.join(' · ')}` : 'no short stage' });
  if (st.heads[j.stage]) return done({ owner: j.cause.owner, result: 'held', row: null, why: `${j.stage} head since ${st.heads[j.stage]!.since} already prescribed` });
  if (!j.verify) return done({ owner: j.cause.owner, result: 'unmeasured', row: null, why: `${j.cause.verify.value} not in force — no machine verify, no row` });
  // a new head counts one attempt (a held-back head re-checks the cap on later ticks without a new attempt · r1 m3)
  const fresh = !pending[j.stage];
  if (fresh) { (st.attempts[j.stage] ??= []).push(at); pending[j.stage] = { cause: j.cause.id, since: at, verify: j.verify }; }
  const tries = st.attempts[j.stage] ?? [];
  const runawayAt = p.perStageHourMax * p.runawayFactor;
  // only the tick that makes the attempt halts (a held-back head that stays short is the cap's, not a runaway every tick)
  if (fresh && tries.length >= runawayAt) {
    // S7 / r1 m5: the stage flaps past twice the cap — the whole organ tick acts 0 (the caller halts) ⊕ one OP line.
    // r1b: at most ONE halt tick per hour — a cause that keeps alternating (A↔B) would otherwise halt every tick and starve the mail
    // intake · act door · sweep. A later runaway attempt in the same hour is capped (stage row 0) and the rest of the tick runs.
    const hour = at.slice(0, 13);
    if (st.runawayNotified === hour) return done({ owner: j.cause.owner, result: 'capped', row: null, why: `${j.stage} attempts ${tries.length}/h ≥ ${runawayAt} — this hour already halted once · stage row 0 · the rest of the tick runs` });
    st.runawayNotified = hour;
    post(p.notifyTo, `[${self} 기관 · 폭주 정지] 단계 ${j.stage} 새 처방 시도 ${tries.length}회/시간 ≥ 상한 ${p.perStageHourMax}×${p.runawayFactor} — 이 틱 행동 0(이 시간 정지는 이 1틱 · 남은 시도는 상한) · 단계가 깜빡인다(측정원·문턱 확인) · TC-STAGE-JAM-PRESCRIBE`, `stage-jam:runaway:${o.spec.id}:${hour}`);
    return done({ owner: j.cause.owner, result: 'runaway', row: null, why: `${j.stage} attempts ${tries.length}/h ≥ ${runawayAt} — act 0 this tick` }, { flush: false });
  }
  // Judge has no capacity-table stage. Keep that independent evidence door.
  if (o.tablePublished && j.stage !== 'judge') return done({ owner: j.cause.owner, result: 'held', row: null, why: 'TC conductor owns stage orders' });
  // r1 m4: the caps count every row CREATED in the last hour (any status — a verified or handed-off row still spent the hour)
  const created = readRx(o.rxFile).filter(r => r.id.startsWith(`${o.spec.id}:stage-jam:`) && nowMs - createdAt(r.id) < HOUR_MS);
  const onStage = created.filter(r => r.id.startsWith(`${o.spec.id}:stage-jam:${j.stage}:`)).length;
  if (onStage >= p.perStageHourMax || created.length >= p.perHourMax) return done({ owner: j.cause.owner, result: 'capped', row: null, why: `cap: ${j.stage} ${onStage}/${p.perStageHourMax} rows per stage · organ ${created.length}/${p.perHourMax} rows per hour — held until the hour has room` });
  // owner: a stalled sub-coordinator hands the row to its deputy / up (facts) · then the organ's own liveness gate
  const onFacts = liveOnFacts(j.cause.owner, p, facts!, o.link ?? liaisonLink());
  const gate = o.ownerOf(onFacts.owner);
  const owner = gate.owner; const handed = [onFacts.why, gate.why].filter(Boolean).join(' · ');
  const id = `${o.spec.id}:stage-jam:${j.stage}:${j.cause.id}@${at}`;
  const row = rxRow({ id, elan: self, kpi: j.cause.verify.metric,
    symptom: `[${j.cause.triage}] first short stage ${j.stage} · cause ${j.cause.id} — ${j.evidence.join(' · ')}${handed ? ` · [책임 승계] ${handed}` : ''}`,
    actor: owner, door: j.cause.door, due: new Date(nowMs + p.dueMin * MIN_MS).toISOString(), verify: j.verify,
    // SUPER-COORDINATOR-COVERS-SUBS: the stage owner's super (liaison up) is the first successor, then the policy chain (COS → OP)
    succession: (require('./super-cover.js') as typeof import('./super-cover.js')).superFirstSuccession(p.succession, (o.link ?? liaisonLink())(j.cause.owner).up, owner) }, o.now, o.ledger);
  appendRxOnce(o.rxFile, [row], () => ({ organ: o.spec.id, unit: `stage-jam:${j.stage}`, since: at, owner }));
  st.heads[j.stage] = { cause: j.cause.id, since: at, verify: j.verify }; delete pending[j.stage];
  post(owner, `[${self} 처방 · 단계 정체] ${j.stage} → ${j.cause.id}: ${j.evidence.join(' · ')} · 문 ${j.cause.door} · 기한 ${row.due} · 검증 ${row.verify} · 원장 ${id}`, `stage-jam:${id}`);
  return done({ owner, result: 'written', row: id, why: `${j.stage} → ${j.cause.id} → ${owner}` });
}
