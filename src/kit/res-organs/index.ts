// kit/res-organs — the resource body's deterministic organs over the RES lease ledger (GUARDIAN-FULL-ELAN · 대표 12-03 11:5x
// «빠르게 DSP·수호자 풀 엘란으로 업그레이드»). Pure functions + small ledger writers (no CLI · no network here — live.ts).
//
// S: 12-03 the guardian saw nothing while: 18 new hands on VM hosts sat idle > 1 h (the hand pool counted 5 idle · 147 «no pane»);
//    four VM starts failed as «start exit 1» (the cloud credentials were host-local — the reason was never written down); the
//    ready pool started → failed → stopped one cloud host every 4 min for an hour; a «draining» lease with «stop exit 3» stayed live and
//    blocked every new lease on its host; the host catalog still offered a deleted VM.
// C: each fact sat in a ledger (leases.json · receipts.jsonl · host-catalog.json · els panes) — no organ turned it into a row the
//    guardian's detectors and neuron read, so no ladder ran.
// Q: what is the smallest set of organs that turns those ledgers into rows (sense) and declared, reversible effects (act)?
// A: rows: `vm-host` (absent · start-failed:<reason> · flapping · held · ok) · `vm-lease` (draining-stale) · `hand` (the worker
//    census profiles, VM hosts included) · `supply` (ready ÷ the census idle · WORKER-UNIFY: idle = the census) ·
//    `swarm-child` (a child Elan past its TTL). Effects, each with its undo: a host hold (expires) · an absent-host overlay (cleared when the cloud lists it again) ·
//    a lease closed only when the cloud says the VM is not running · a stage clamp (expires) · a burst pick inside the month cap.
// Every number comes from the caller (the agent.yaml policies) — nothing here is a threshold.
//
// 세 얼굴: 관측 = the rows (the guardian's `rows(kind)`) ⊕ <resRoot>/holds.json · host-absent.json · swarm.json ⊕ the
//   guardian's stage-clamp.json / 판단 근거 = agent.yaml subs[vm] resource_check ⊕ subs[neuron] fire / 수복과 인계 = every write
//   records its undo (hold expiry · absent cleared · clamp expiry · lease note) · a cause no port fixes = one first-class card.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Row } from '../../loop-agent/v3/resource-check.js';
import type { WorkerCensus, WorkerKpi } from '../../worker/census.js';
import { bucketOf, isLiveWorker, type WorkerProfilePolicy } from '../../worker/profile.js';

/** The lease shape this kit reads (res-graphs/burst Lease — kept structural so the kit has no runtime import of it). */
export interface LeaseLike {
  readonly id: string; readonly host: string; readonly state: string; readonly requester: string; readonly requestedAt: string;
  readonly startedAt?: string; readonly stoppedAt?: string; readonly endsAt?: string; readonly note?: string; readonly failReason?: string;
  readonly ttlMin: number; readonly ratePerHourUsd?: number | null;
}
export interface CatalogHostLike { readonly host: string; readonly kind: string; readonly leasable?: boolean; readonly notLeasableWhy?: string; readonly ratePerHourUsd: number }
/** One cloud host as its provider lists it now — `absent` = the provider's list (which answered) does not contain it. */
export type CloudState = 'running' | 'stopped' | 'pending' | 'stopping' | 'absent' | 'other';

const readJson = <T>(p: string, fallback: T): T => { try { return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as T : fallback; } catch { return fallback; } };
const writeJson = (p: string, v: unknown): void => { mkdirSync(dirname(p), { recursive: true }); const t = `${p}.${process.pid}.tmp`; writeFileSync(t, `${JSON.stringify(v, null, 1)}\n`); renameSync(t, p); };

// ── start failure reason (classified at the source · res-nodes leaseStart) ─────────────────────────────────────────────
export interface StartFailureRule { readonly reason: string; readonly any: readonly string[] }
/** First rule whose any-substring (case-insensitive) is in the text · `unknown` when none. Pure. */
export function classifyStartFailure(text: string, rules: readonly StartFailureRule[]): string {
  const t = text.toLowerCase();
  return rules.find(r => r.any.some(s => t.includes(s.toLowerCase())))?.reason ?? 'unknown';
}
/** A tail safe to keep in a receipt: access-key ids, long tokens and key=value secrets are masked. Pure. */
export function redactTail(text: string, max = 160): string {
  return text.replace(/\b(AKIA|ASIA)[A-Z0-9]{12,}\b/gu, '$1***')
    .replace(/\b(secret|token|password|key)(\s*[=:]\s*)\S+/giu, '$1$2***')
    .replace(/[A-Za-z0-9+/_-]{32,}/gu, '***').replace(/\s+/gu, ' ').trim().slice(-max);
}

// ── holds (a host the ready pool / desk must not start for a while) ─────────────────────────────────────────────────────
export interface HostHold { readonly host: string; readonly until: string; readonly why: string; readonly by: string; readonly at: string }
export const holdsPath = (resRoot: string): string => join(resRoot, 'holds.json');
export function readHolds(resRoot: string): HostHold[] { return readJson<HostHold[]>(holdsPath(resRoot), []); }
export function activeHolds(resRoot: string, nowMs: number): Map<string, HostHold> {
  return new Map(readHolds(resRoot).filter(h => Date.parse(h.until) > nowMs).map(h => [h.host, h] as const));
}
/** Hold a host until `untilMs` (replaces its earlier hold · expired holds drop out). Undo = the expiry, or `releaseHold`. */
export function writeHold(resRoot: string, h: Omit<HostHold, 'until'> & { readonly untilMs: number }, nowMs: number): HostHold {
  const row: HostHold = { host: h.host, until: new Date(h.untilMs).toISOString(), why: h.why, by: h.by, at: h.at };
  writeJson(holdsPath(resRoot), [...readHolds(resRoot).filter(x => x.host !== h.host && Date.parse(x.until) > nowMs), row]);
  return row;
}
export function releaseHold(resRoot: string, host: string): boolean {
  const all = readHolds(resRoot); const keep = all.filter(x => x.host !== host);
  if (keep.length === all.length) return false;
  writeJson(holdsPath(resRoot), keep); return true;
}

// ── absent-host overlay (the catalog keeps offering a host the cloud no longer has) ─────────────────────────────────────
export interface AbsentHost { readonly host: string; readonly since: string; readonly why: string }
export const absentPath = (resRoot: string): string => join(resRoot, 'host-absent.json');
export function readAbsent(resRoot: string): AbsentHost[] { return readJson<AbsentHost[]>(absentPath(resRoot), []); }
export function setAbsent(resRoot: string, host: string, why: string, at: string): AbsentHost {
  const prev = readAbsent(resRoot).find(a => a.host === host);
  const row = prev ?? { host, since: at, why };
  if (!prev) writeJson(absentPath(resRoot), [...readAbsent(resRoot), row]);
  return row;
}
/** The cloud lists the host again → the overlay line goes (the catalog offers it again). */
export function clearAbsent(resRoot: string, host: string): boolean {
  const all = readAbsent(resRoot); const keep = all.filter(a => a.host !== host);
  if (keep.length === all.length) return false;
  writeJson(absentPath(resRoot), keep); return true;
}
/** The catalog with the overlay applied (absent → leasable false with the why). Pure over its inputs. */
export function withAbsentOverlay<T extends CatalogHostLike>(catalog: readonly T[], absent: readonly AbsentHost[]): T[] {
  const by = new Map(absent.map(a => [a.host, a] as const));
  return catalog.map(h => { const a = by.get(h.host); return a ? { ...h, leasable: false, notLeasableWhy: `absent from the cloud list since ${a.since} (${a.why})` } : h; });
}

// ── rows ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface VmOrgansPolicy {
  /** failed leases on one host inside this window … */
  readonly flapWindowMin: number;
  /** … at least this many = flapping (start → fail → stop loop) */
  readonly flapFails: number;
  /** the newest failed start inside this window decides the host's start-failed reason */
  readonly startFailWindowMin: number;
  /** a draining lease older than this (since its last state move) is stale */
  readonly drainStaleMin: number;
}
const failedAt = (l: LeaseLike): number => Date.parse(l.stoppedAt ?? l.startedAt ?? l.requestedAt);
const reasonOf = (l: LeaseLike): string | null => l.failReason ?? (/\(([a-z-]+)\)\s*$/u.exec(l.note ?? '')?.[1] ?? null);

/** `vm-host` rows — one per cloud catalog host. Status priority: absent | retired › returned › held › start-failed › flapping › ok. Pure. */
export function vmHostRows(input: {
  readonly catalog: readonly CatalogHostLike[]; readonly leases: readonly LeaseLike[]; readonly holds: ReadonlyMap<string, HostHold>;
  readonly absent: readonly AbsentHost[]; readonly cloud: ReadonlyMap<string, CloudState> | null; readonly nowMs: number; readonly policy: VmOrgansPolicy;
}): Row[] {
  const { nowMs, policy } = input; const absentSet = new Map(input.absent.map(a => [a.host, a] as const));
  return input.catalog.filter(h => h.kind === 'cloud').map((h): Row => {
    const mine = input.leases.filter(l => l.host === h.host);
    const failed = mine.filter(l => l.state === 'failed' && Number.isFinite(failedAt(l)));
    const inFlap = failed.filter(l => nowMs - failedAt(l) <= policy.flapWindowMin * 60_000);
    const newestStartFail = failed.filter(l => /^start exit/u.test(l.note ?? '') && nowMs - failedAt(l) <= policy.startFailWindowMin * 60_000)
      .sort((a, b) => failedAt(b) - failedAt(a))[0];
    const cloud = input.cloud?.get(h.host) ?? null;
    const hold = input.holds.get(h.host) ?? null;
    const gone = cloud === 'absent' || (cloud === null && absentSet.has(h.host));
    // listed again while the overlay still hides it → `returned` (the overlay line goes) · a hold outranks a new failure: the
    // host is already parked, a fresh hold would only extend it
    const returned = cloud !== null && cloud !== 'absent' && absentSet.has(h.host);
    // gone with the overlay already written = `retired` (handled · normal) — only a gone host the catalog still offers is `absent`
    const status = gone ? (absentSet.has(h.host) ? 'retired' : 'absent') : returned ? 'returned' : hold ? 'held' : newestStartFail ? 'start-failed' : inFlap.length >= policy.flapFails ? 'flapping' : 'ok';
    return { kind: 'vm-host', id: h.host, owner: null, status, facts: {
      cloud, overlay: absentSet.has(h.host), listed: cloud !== null && cloud !== 'absent',
      reason: newestStartFail ? (reasonOf(newestStartFail) ?? 'unknown') : null, fails: inFlap.length, windowMin: policy.flapWindowMin,
      requesters: [...new Set(inFlap.map(l => l.requester))], heldUntil: hold?.until ?? null, lastFail: failed.length ? new Date(Math.max(...failed.map(failedAt))).toISOString() : null,
    } };
  });
}

/** `vm-lease` rows — every draining lease (stale past drainStaleMin since its last move) · the cloud state of its host. Pure. */
export function vmLeaseRows(leases: readonly LeaseLike[], cloud: ReadonlyMap<string, CloudState> | null, nowMs: number, policy: Pick<VmOrgansPolicy, 'drainStaleMin'>): Row[] {
  return leases.filter(l => l.state === 'draining').map((l): Row => {
    const since = Date.parse(l.startedAt ?? l.requestedAt);
    const ageMin = Number.isFinite(since) ? Math.round((nowMs - since) / 60_000) : null;
    const stale = ageMin !== null && ageMin >= policy.drainStaleMin;
    return { kind: 'vm-lease', id: l.id, owner: l.requester, status: stale ? 'draining-stale' : 'draining', facts: { host: l.host, ageMin, note: l.note ?? null, cloud: cloud?.get(l.host) ?? null } };
  });
}

/** Close a stale draining lease as stopped — only when the cloud says the VM is not running (stopped · absent). Returns the
 *  undo line (the old state) or null when refused. The caller writes the ledger (burst.updateLease under its lock). Pure. */
export function closeVerdict(row: Row): { ok: true; note: string; undo: string } | { ok: false; why: string } {
  const c = row.facts.cloud as CloudState | null;
  if (c === 'stopped' || c === 'absent') return { ok: true, note: `auto-closed by the guardian: cloud says ${c} (was draining ${String(row.facts.ageMin)}m · ${String(row.facts.note ?? '-')})`, undo: `lease ${row.id} back to draining (the cloud said ${c})` };
  return { ok: false, why: c === null ? 'cloud state unknown — the lease stays draining (never closed blind)' : `cloud says ${c} — the VM still runs (stop again or the owner)` };
}

// ── hands (the ONE worker census — src/worker/census.ts · WORKER-UNIFY: idle = the census · never a second count) ────────
/** `hand` rows from the census profiles of body hand (pool hands ⊕ VM hands the census folded from discovery) · its host (VM = a
 *  cloud catalog host) · brain family · status = the census bucket (idle ONLY by isIdleWorker · working · stalled · parked = idle
 *  with a cell) · idle minutes from the profile since (else its heartbeat) · a host whose panes were not listed = `unobserved` (never idle). Pure. */
export function censusHandRows(census: Pick<WorkerCensus, 'profiles' | 'unobserved'>, policy: Pick<WorkerProfilePolicy, 'assignable'> | null, cloudHosts: ReadonlySet<string>, nowMs: number): Row[] {
  return [
    ...census.profiles.filter(p => p.body === 'hand' && isLiveWorker(p)).map((p): Row => {
      const status = bucketOf(p, policy);
      const idleFrom = p.since ?? p.heartbeatAt;
      return { kind: 'hand', id: p.id, owner: null, status, facts: { host: p.host, vm: p.host !== null && cloudHosts.has(p.host), brain: p.brain?.family ?? null,
        idleMin: status === 'idle' && idleFrom !== null ? Math.max(0, Math.round((nowMs - idleFrom) / 60_000)) : 0 } };
    }),
    ...census.unobserved.map((u): Row => ({ kind: 'hand', id: u.seat, owner: null, status: 'unobserved', facts: { host: u.host, vm: cloudHosts.has(u.host), brain: null, idleMin: 0 } })),
  ].sort((x, y) => x.id.localeCompare(y.id));
}
/** The `supply` row the neuron reads: ready cells ÷ idle workers, idle = the census kpi.idle (WORKER-UNIFY: idle = the census —
 *  no max with a pool snapshot) · idleVm from the hand rows. null ready / null kpi = unknown (no row value). Pure. */
export function supplyRow(ready: number | null, kpi: Pick<WorkerKpi, 'idle'> | null, hands: readonly Row[]): Row {
  const idle = kpi ? kpi.idle : null;
  return { kind: 'supply', id: 'land', owner: null, status: ready === null || idle === null ? 'unknown' : 'ok', facts: {
    ready, idle, idleVm: hands.filter(h => h.status === 'idle' && h.facts.vm === true).length,
    readyPerIdle: ready === null || idle === null || idle === 0 ? null : Math.round((ready / idle) * 100) / 100,   // no idle hand = no «ready below idle» question
  } };
}

// ── stage clamp (ladder ② input cut — the stage allocator's ceiling, lowered for a while) ────────────────────────────────
/** `knob` = the GUARDIAN knob-ledger row id of this clamp (kit/elan-ledger) — a reverted / frozen knob lifts the clamp at the read. */
export interface StageClamp { readonly stage: string; readonly cap: number; readonly until: string; readonly why: string; readonly at: string; readonly from: number | null; readonly knob?: string }
export const stageClampPath = (stateRoot: string): string => join(stateRoot, 'loop-agents', 'guardian', 'stage-clamp.json');
export function readClamps(stateRoot: string): StageClamp[] { return readJson<StageClamp[]>(stageClampPath(stateRoot), []); }
export function activeClamps(stateRoot: string, nowMs: number, lifted: (knob: string) => boolean = () => false): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of readClamps(stateRoot)) if (Date.parse(c.until) > nowMs && !(c.knob && lifted(c.knob))) out[c.stage] = Math.min(out[c.stage] ?? Infinity, c.cap);
  return out;
}
/** One step down from the stage's current cap (never below `floor` · default 1) until `untilMs`. A tighter live clamp is kept. Pure decision + write. */
export function writeClamp(stateRoot: string, input: { stage: string; current: number | null; step: number; untilMs: number; why: string; at: string; floor?: number; knob?: string }, nowMs: number): StageClamp {
  const live = readClamps(stateRoot).filter(c => Date.parse(c.until) > nowMs);
  const prev = live.find(c => c.stage === input.stage);
  const base = prev ? prev.cap : input.current;
  const cap = Math.max(Math.max(1, input.floor ?? 1), (base ?? 1 + input.step) - input.step);
  const row: StageClamp = { stage: input.stage, cap, until: new Date(input.untilMs).toISOString(), why: input.why, at: input.at, from: prev?.from ?? input.current, ...(input.knob ? { knob: input.knob } : {}) };
  writeJson(stageClampPath(stateRoot), [...live.filter(c => c.stage !== input.stage), row]);
  return row;
}

// ── host clamp (GUARDIAN-CLAMP-PER-HOST · 12-09 19:46 KST 출처: one overloaded lane host — load 60 on 18 cores — clamped the WHOLE
//    test stage 6→4 for an hour while the other lane hosts and the spots sat idle). An overloaded host closes ITS lane room for a
//    while (the stage-slots allocator reads it as not routable and opens a spare host · the consumer read drops it from the host
//    order at once); the stage cap is cut only when every lane host is clamped. Expiry is the undo; a reverted knob lifts it.
export interface HostClamp { readonly stage: string; readonly host: string; readonly until: string; readonly why: string; readonly at: string; readonly knob?: string }
export const hostClampPath = (stateRoot: string): string => join(stateRoot, 'loop-agents', 'guardian', 'host-clamp.json');
export function readHostClamps(stateRoot: string): HostClamp[] { return readJson<HostClamp[]>(hostClampPath(stateRoot), []); }
/** stage → the hosts clamped now (a lifted knob = not clamped). */
export function activeHostClamps(stateRoot: string, nowMs: number, lifted: (knob: string) => boolean = () => false): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const c of readHostClamps(stateRoot)) if (Date.parse(c.until) > nowMs && !(c.knob && lifted(c.knob))) (out[c.stage] ??= []).includes(c.host) || out[c.stage]!.push(c.host);
  return out;
}
/** Close one host's room in one stage's lane until `untilMs` (a live row of the same stage ⊕ host is renewed). Pure decision + write. */
export function writeHostClamp(stateRoot: string, input: { stage: string; host: string; untilMs: number; why: string; at: string; knob?: string }, nowMs: number): HostClamp {
  const live = readHostClamps(stateRoot).filter(c => Date.parse(c.until) > nowMs);
  const row: HostClamp = { stage: input.stage, host: input.host, until: new Date(input.untilMs).toISOString(), why: input.why, at: input.at, ...(input.knob ? { knob: input.knob } : {}) };
  writeJson(hostClampPath(stateRoot), [...live.filter(c => !(c.stage === input.stage && c.host === input.host)), row]);
  return row;
}
/** Lift the stage clamps that `owns` says this writer holds (GUARDIAN-LOAD-ACT-BODY release) · the rest stay. Returns the stages lifted. */
export function releaseStageClamps(stateRoot: string, owns: (c: StageClamp) => boolean): string[] {
  const all = readClamps(stateRoot);
  const gone = all.filter(owns);
  if (!gone.length) return [];
  writeJson(stageClampPath(stateRoot), all.filter(c => !gone.includes(c)));
  return gone.map(c => c.stage);
}
/** Lift one host's clamps that `owns` says this writer holds (GUARDIAN-LOAD-ACT-BODY release) · the rest stay. Returns the stages lifted. */
export function releaseHostClamps(stateRoot: string, host: string, owns: (c: HostClamp) => boolean): string[] {
  const all = readHostClamps(stateRoot);
  const gone = all.filter(c => c.host === host && owns(c));
  if (!gone.length) return [];
  writeJson(hostClampPath(stateRoot), all.filter(c => !gone.includes(c)));
  return gone.map(c => c.stage);
}
/** Pure: the consumer read under the host clamps — the clamped hosts leave the host order and take their slots with them, never
 *  below `floor`. Every lane host clamped → the read is unchanged (nowhere else to route · the stage clamp is the cut then). */
export function applyHostClamps<T extends { cap: number; hostOrder: string[]; why: string }>(slots: T, clamped: readonly string[], floor: number): T {
  if (!clamped.length || !slots.hostOrder.length) return slots;
  const left = slots.hostOrder.filter(h => !clamped.includes(h));
  if (left.length === slots.hostOrder.length || !left.length) return slots;
  const gone = [...new Set(slots.hostOrder.filter(h => clamped.includes(h)))];
  // the clamped hosts' share of the slots (the host order lists a host once per slot it gives · a shorter list = an even share)
  const share = Math.round(slots.cap * (slots.hostOrder.length - left.length) / slots.hostOrder.length);
  const cap = Math.max(Math.min(slots.cap, floor), slots.cap - share);
  return { ...slots, cap, hostOrder: left, why: `${slots.why} · 수호자 호스트 닫기 ${gone.join('·')}${cap < slots.cap ? ` ${slots.cap}→${cap}` : ''}` };
}
/** The ceilings with the clamps applied (min). Pure. */
export function clampCeilings<T extends string>(ceilings: Partial<Record<T, number>>, clamps: Readonly<Record<string, number>>): Partial<Record<T, number>> {
  const out: Partial<Record<T, number>> = { ...ceilings };
  for (const [stage, cap] of Object.entries(clamps)) { const c = out[stage as T]; out[stage as T] = c === undefined ? cap : Math.min(c, cap); }
  return out;
}

// ── ladder ③ VM burst (inside the month cap · the per-day count) ─────────────────────────────────────────────────────────
export interface BurstPolicy { readonly ttlMin: number; readonly perDayMax: number }
/** Pick one cloud host to burst: leasable · not held · no live lease · not failed inside the flap window · cheapest first. The
 *  month estimate plus this burst's full TTL must stay under the cap; today's guardian bursts under perDayMax. Pure. */
export function pickBurst(input: {
  readonly catalog: readonly CatalogHostLike[]; readonly leases: readonly LeaseLike[]; readonly hostRows: readonly Row[];
  readonly spend: { readonly estKrw: number; readonly capKrw: number | null; readonly usdKrw: number | null }; readonly nowMs: number; readonly policy: BurstPolicy; readonly requester: string;
}): { host: string; rateUsd: number; costKrw: number } | { refused: 'budget' | 'per-day' | 'no-host'; why: string } {
  const day = new Date(input.nowMs).toISOString().slice(0, 10);
  const today = input.leases.filter(l => l.requester === input.requester && l.requestedAt.slice(0, 10) === day).length;
  if (today >= input.policy.perDayMax) return { refused: 'per-day', why: `오늘 수호자 버스트 ${today}/${input.policy.perDayMax}` };
  const live = new Set(input.leases.filter(l => l.state === 'requested' || l.state === 'active' || l.state === 'draining').map(l => l.host));
  const okRow = new Set(input.hostRows.filter(r => r.status === 'ok').map(r => r.id));
  const cands = input.catalog.filter(h => h.kind === 'cloud' && h.leasable !== false && !live.has(h.host) && okRow.has(h.host) && h.ratePerHourUsd > 0)
    .sort((a, b) => a.ratePerHourUsd - b.ratePerHourUsd || a.host.localeCompare(b.host));
  if (!cands.length) return { refused: 'no-host', why: '버스트할 수 있는 클라우드 호스트 없음(보류 · 실패 · 없음 · 임대 중)' };
  const h = cands[0]!;
  if (input.spend.capKrw === null || input.spend.usdKrw === null) return { refused: 'budget', why: '월 예산(res-budget.yaml)을 읽지 못함 — 돈은 모르면 켜지 않는다' };
  const costKrw = Math.round(h.ratePerHourUsd * (input.policy.ttlMin / 60) * input.spend.usdKrw);
  if (input.spend.estKrw + costKrw > input.spend.capKrw) return { refused: 'budget', why: `이번 달 추정 ₩${input.spend.estKrw} + 이 버스트 ₩${costKrw} > 상한 ₩${input.spend.capKrw}` };
  return { host: h.host, rateUsd: h.ratePerHourUsd, costKrw };
}

// ── swarm (child Elans the guardian started · reclaimed at TTL whatever the child did) ──────────────────────────────────
export interface SwarmChild { readonly id: string; readonly template: string; readonly host: string; readonly lease: string; readonly startedAt: string; readonly ttlMin: number; readonly spawn: string; reclaimedAt?: string; reclaim?: string }
export const swarmPath = (stateRoot: string): string => join(stateRoot, 'loop-agents', 'guardian', 'swarm.json');
export function readSwarm(stateRoot: string): SwarmChild[] { return readJson<SwarmChild[]>(swarmPath(stateRoot), []); }
export function recordChild(stateRoot: string, c: SwarmChild): void { writeJson(swarmPath(stateRoot), [...readSwarm(stateRoot).slice(-49), c]); }
export function markReclaimed(stateRoot: string, id: string, line: string, at: string): void {
  writeJson(swarmPath(stateRoot), readSwarm(stateRoot).map(c => (c.id === id ? { ...c, reclaimedAt: at, reclaim: line } : c)));
}
/** `swarm-child` rows: open children · past TTL + grace with their lease still live = `overdue` (reclaim). Pure. */
export function swarmRows(children: readonly SwarmChild[], leases: readonly LeaseLike[], nowMs: number, graceMin: number): Row[] {
  return children.filter(c => !c.reclaimedAt).map((c): Row => {
    const lease = leases.find(l => l.id === c.lease);
    const leaseLive = !!lease && (lease.state === 'requested' || lease.state === 'active');
    const ends = Date.parse(c.startedAt) + (c.ttlMin + graceMin) * 60_000;
    const status = !leaseLive ? 'done' : nowMs >= ends ? 'overdue' : 'running';
    return { kind: 'swarm-child', id: c.id, owner: null, status, facts: { template: c.template, host: c.host, lease: c.lease, leaseState: lease?.state ?? 'gone', ttlMin: c.ttlMin, startedAt: c.startedAt } };
  });
}

// ── resident Elan facet (kit/elan-resident withElanOrgans · ELAN.md §0i) ─────────────────────────────────────────────────
/** The facet a resource body reports for the shared self-check ⊕ brain: demand = the world problems its sub KPIs do not count
 *  (hands idle past the alarm while cells are ready · cloud hosts gone/flapping/failed and unheld · stale draining leases ·
 *  children past TTL) · choices = the body's own (action, target) on exactly those rows. Pure. */
export function resourceFacet(input: {
  readonly hands: readonly Row[] | null; readonly supply: Row | null; readonly vmHosts: readonly Row[] | null; readonly vmLeases: readonly Row[] | null;
  readonly swarm: readonly Row[] | null; readonly idleAlarmMin: number;
}): { demand: number; demandLine: string; choices: Array<{ action: string; target: string; why: string }> } {
  const ready = typeof input.supply?.facts.ready === 'number' ? input.supply.facts.ready as number : 0;
  const idleLong = (input.hands ?? []).filter(h => h.status === 'idle' && Number(h.facts.idleMin) >= input.idleAlarmMin);
  const handDemand = ready > 0 ? Math.min(idleLong.length, ready) : 0;
  const hostBad = (input.vmHosts ?? []).filter(h => ['absent', 'returned', 'flapping', 'start-failed'].includes(h.status));
  const drains = (input.vmLeases ?? []).filter(l => l.status === 'draining-stale');
  const overdue = (input.swarm ?? []).filter(c => c.status === 'overdue');
  const choices = [
    ...(handDemand ? [{ action: 'assign-proposal', target: 'supply:land', why: `쉬는 손 ${idleLong.length}(VM ${idleLong.filter(h => h.facts.vm === true).length}) ${input.idleAlarmMin}분+ · 준비 ${ready}` }] : []),
    ...hostBad.map(h => (h.status === 'absent' || h.status === 'returned'
      ? { action: 'catalog-mark', target: h.id, why: `${h.id} ${h.status} (클라우드 ${String(h.facts.cloud)})` }
      : { action: 'flap-hold', target: h.id, why: `${h.id} ${h.status}${h.facts.reason ? ` ${String(h.facts.reason)}` : ` 실패 ${String(h.facts.fails)}`}` })),
    ...drains.map(l => ({ action: 'lease-close', target: l.id, why: `${String(l.facts.host)} draining ${String(l.facts.ageMin)}분 · 클라우드 ${String(l.facts.cloud ?? '모름')}` })),
    ...overdue.map(c => ({ action: 'swarm-reclaim', target: c.id, why: `${String(c.facts.template)} ${String(c.facts.host)} TTL 지남` })),
  ];
  const demand = handDemand + hostBad.length + drains.length + overdue.length;
  return { demand, demandLine: `쉬는 손(${input.idleAlarmMin}분+) ${idleLong.length}/준비 ${ready} · VM 손볼 것 ${hostBad.length} · 낡은 draining ${drains.length} · TTL 지난 자식 ${overdue.length}`, choices };
}
