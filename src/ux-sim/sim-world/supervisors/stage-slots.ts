// SIM-WORLD supervisors · STAGE-SLOTS-BY-PRESSURE (대표 11-29 21:1x «각 단계 부하에 따라 조절하면 된다» · 21:2x «수호자가 랜딩 슬롯부터» ·
// 21:3x «하나하나 늘려 나가자»). The shipped policy (graphs/policies/stage-slots.yaml) and the shipped graph
// (graphs/triggers/stage-slots.yaml · supervisors primary loop:guardian@1) over a 5-minute tick world: the land graph writes
// one signal row per tick (waiting for a slot · refusals · landed), three placeholder lane hosts stand for the registry's tsc
// hosts with their RES host-slot leases. Only the outside is faked (clock · hosts · signal rows); the fold, the lane and the
// cap are the product's kit (src/kit/stage-slots) — the same stageSlotsTick the live node runs.
// LAND-SLOTS-NO-FIXED-BOUNDS (대표 12-01 10:3x «제약은 기본적으로 없애주세요»): no ceiling · no fixed step · floor 1 · one 5-min signal
// period · each placeholder host's room is MEASURED (⌊ncpu × the shipped guardian scale_headroom − load1⌋ · ncpu 10 load 2 → 4).
//   STAGE-SLOTS  U   waiting 40 ÷ 4 slots for one period → one jump to ⌈waiting ÷ 2⌉ → bound by the lane's measured room 12
//                C   same-file conflict refusals 50 % → cap × (1 − 0.5) each period → floor 1
//                Q147 the 10:02 queue 147 on three big hosts (room 30 each) → 4 → 74 in two ticks · conflicts 50 % → 37 at once ·
//                    the GitHub budget at 10 % → the jump never happens (gh-budget)
//                H   the first lane host's leases fill (the old msb1 pile-up) → the lane closes it, the checks spread to the
//                    next host, the cap drops to the room left, one dropped row (incident) · leases free → reopens, no drop
//                D   an open lane host dies (unhealthy) → closed at once, cap bound to the rest, one dropped row
//                R   every lane host gone → cap 0 (no land without a host to check it) · no ratchet host
//                B   the land lane's GitHub budget under gh_min_share_left → no step up (blocked gh-budget)
//                F   the first tick (no snapshot) keeps the land graph's own count, not the policy start
//                N   no fresh signal → the cap stays (blocked no-signal)
//                SIL no row at cap 1 → start 4 (never the floor) · 15 min silence = incident flag (train manager) · rows back → cleared
//                BUSY a 40-min land holds the lock → carried rows every 5 min → never «no-signal» · the cap still climbs
//                TGT lands/h 5 of 20 · waiting 6 at 1 → 6 in one jump (target link) · on target the same queue stops at 3
//                REV review waiting 8 · both halves free → 2 → 4 · one half blocked → bound 4 · overload > 30 % → −2
//                L   the land graph's read: fresh snapshot → cap ⊕ ratchet order · stale → null (config fallback) · ratchetEnv
//                S   the land signal counts this tick's own rows only (a sticky refusal is not re-counted)
//                G   the graph names the guardian primary · the registry parses it · no legacy · the guardian supervises it
//                    with land_slot_wait_p50 · stages release/impl/test parse «미배선» · land target 20 (throughput-targets.yaml)
// Literal expectations (OPS-RULES 11) · placeholder hosts only · LLM 0 · no ssh · no mail.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { ratchetEnv } from '../../../cli/land-graph-cli.js';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { parseHandPoolScalePolicy, tickFrom } from '../../../kit/hand-pool-scale/index.js';
import { parseThroughputTargets, withGuardianHeadroom } from '../../../kit/stage-slots/live.js';
import { carriedSignalOf, implSignalOf, implSlotsFrom, landSignalOf, landSmartMergeSignalOf, landSlotsFrom, parseStageSlotsPolicy, releaseSignalOf, releaseSlotsFrom, reviewSignalOf, reviewSlotsFrom, stageSlotsTick, stageWaitP50Map, testSignalOf, testSlotsFrom, type LaneHost, type StageSlotsSnapshot, type StageSlotsSnapshotLand, type StageSlotsSnapshotReview, type StageSlotsSnapshotStage } from '../../../kit/stage-slots/index.js';
import { readTriggerDecl } from '../../../loops/trigger-registry.js';
import { createRun, partitionReleaseRuns } from '../../../release-loop/release-graph-exec.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

/** The shipped guardian scale_headroom (graphs/loop-agents/guardian/agent.yaml) — the live side fills the lane with it the same way. */
export const HEADROOM = (parse(readFileSync(join(repo, 'graphs/loop-agents/guardian/agent.yaml'), 'utf8')) as { policies: { scale_headroom: number } }).policies.scale_headroom;
// LAND-SLOTS-CAPACITY-ROOM (12-07): the shipped land lane counts capacity under the guardian overload line; these scenes pin the
// fold's free-cores arithmetic (no overload line → the free rule) — the capacity basis has its own scenes
// (src/ux-sim/sim-world/supervisors/land-slots-capacity.sim.test.ts).
export const policy = withGuardianHeadroom(parseStageSlotsPolicy(parse(readFileSync(join(repo, 'graphs/policies/stage-slots.yaml'), 'utf8'))), () => HEADROOM, () => { throw new Error('free-rule scenes'); });
export const T0 = new Date(2026, 10, 29, 21, 0).getTime();
/** The shipped hourly land target (graphs/policies/throughput-targets.yaml). */
export const TARGET_LANDS = parseThroughputTargets(parse(readFileSync(join(repo, 'graphs/policies/throughput-targets.yaml'), 'utf8'))).landsPerHour;
/** Lands/h just under the target (not behind: ≥ target × gap_ratio 0.5) · far under it (behind) — relative to the shipped target. */
const ON_TARGET = TARGET_LANDS - 1;
const FAR_BEHIND = Math.floor(TARGET_LANDS / 5);
export const MIN = 60_000; // 출처: one minute in ms (scenario clock unit, not a bound)
const iso = (t: number) => new Date(t).toISOString();

/** Placeholder lane hosts (the registry's tsc hosts in priority order): name → { ok · why · capacity · active }. */
const host = (name: string, over: Partial<LaneHost> = {}): LaneHost => ({ host: name, ok: true, why: 'role gate · healthy · registry', capacity: null, active: 0, ncpu: 10, load1: 2, ...over });

/** A tiny world: the signal rows, the lane hosts, the guardian's last snapshot, a clock. */
export class StageSlotsWorld {
  rows: unknown[] = [];
  snapshot: StageSlotsSnapshot | null = null;
  gh: number | null = null;
  constructor(public hosts: LaneHost[] = [host('gate-a'), host('gate-b'), host('gate-c')], public now = T0) {}
  land(): StageSlotsSnapshotLand { return this.snapshot!.stages.land as StageSlotsSnapshotLand; }
  cap(): number { return this.snapshot ? this.land().cap : policy.stages.land!.start; }
  /** The land graph's tick: one signal row with the cap it ran with. */
  signal(waiting: number, done = 0, refused: Record<string, number> = {}) { this.rows.push({ at: iso(this.now), stage: 'land', waiting, cap: this.cap(), done, refused }); }
  /** The guardian's tick: the product's fold over this world. */
  /** Measured lands/h against the policy target (null = unmeasured) · the review halves not blocked (null = unmeasured). */
  lands: number | null = null;
  reviewers: string[] | null = null;
  tick() {
    this.snapshot = stageSlotsTick({ now: this.now, policy, signalRows: this.rows, prev: this.snapshot, hosts: this.hosts, ghShareLeft: this.gh,
      ...(this.lands !== null ? { throughput: { lands_per_hour: { measured: this.lands, target: TARGET_LANDS } } } : {}), review: this.reviewers === null ? null : { unblocked: this.reviewers } }).snapshot;
    return this.land();
  }
  review(): StageSlotsSnapshotReview { return this.snapshot!.stages.review as StageSlotsSnapshotReview; }
  /** The allocator's review row (waiting · in flight at the cap in force · done · overload deaths). */
  reviewSignal(waiting: number, done = 1, overload = 0) { const cap = this.snapshot ? this.review().cap : policy.stages.review!.start; this.rows.push(reviewSignalOf({ waiting, inflight: cap, cap, done, overload }, new Date(this.now))); }
  /** Seed a previous snapshot with this cap and these open hosts (a running allocator). */
  seed(cap: number, open: string[]) {
    const lane = { open: open.map((h) => ({ host: h, room: 4 })), room: open.length * 4, roomAll: open.length * 4, closed: [], dropped: [] };
    const off = { wired: false, waitP50Min: null } as const;
    this.snapshot = { at: iso(this.now), line: '', stages: { review: off, release: off, impl: off, test: off, author: off,
      'fleet-impl': off, judge: off, repair: off, 'cheap-check': off, cleanup: off, gate: off, rail: off,
      land: { waitP50Min: null, cap, prev: cap, delta: 0, blocked: null, why: 'seed', changedAt: null, lastGoodCap: cap, silence: { min: 0, incident: false, owner: 'TRAIN-MANAGER', severity: 'P2' },
        kpi: { waitP50: null, waitPerSlot: null, conflictRate: null }, lane, ratchetHosts: [] } } };
  }
  step(min: number) { this.now += min * MIN; }
}

async function stageSlots(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const extra = Math.floor(ctx.random() * 20); // seeded: the queue length varies, the outcome must not
  // G — the shipped graph: the registry accepts it, the guardian is primary and supervises it, the other stages are «미배선».
  const decl = readTriggerDecl(join('graphs', 'triggers', 'stage-slots.yaml'), repo);
  const text = oldFormText(readFileSync(join(repo, 'graphs', 'triggers', 'stage-slots.yaml'), 'utf8'), join(repo, 'graphs', 'triggers', 'stage-slots.yaml'));
  const sup = (parse(text) as { supervisors: Array<{ ref: string; role: string }> }).supervisors.map((s) => `${s.ref} ${s.role}`).join(' · ');
  if (!decl.cron || sup !== 'loop:guardian@1 primary') return fail('G-graph', { cron: decl.cron ?? null, sup });
  const parsed = parseGraphTemplateYaml(text, 'stage-slots.yaml');
  if (parsed.errors.length) return fail('G2-register-validation', parsed.errors);
  if (decl.legacy !== undefined) return fail('G3-live-from-register', 'a legacy block makes the registry start it in shadow');
  const guardian = parse(readFileSync(join(repo, 'graphs/loop-agents/guardian/agent.yaml'), 'utf8')) as { supervises: Array<{ graph: string; kpis: string[] }>; kpis: Array<{ name: string; from?: { file: string; path: string } }> };
  const pair = guardian.supervises.find((s) => s.graph === 'stage-slots');
  const wantKpis = ['land_slot_wait_p50', 'test_slot_wait_p50', 'impl_slot_wait_p50', 'review_slot_wait_p50', 'release_slot_wait_p50'];
  const kpiPaths = wantKpis.map((name) => { const k = guardian.kpis.find((x) => x.name === name); return `${k?.from?.file} ${k?.from?.path}`; });
  const wantPaths = ['land', 'test', 'impl', 'review', 'release'].map((st) => `stage-slots.json stages.${st}.kpi.waitP50`);
  if (pair?.kpis.join(',') !== wantKpis.join(',') || kpiPaths.join('|') !== wantPaths.join('|')) return fail('G4-guardian-pair', { pair, kpiPaths });
  const unwired = Object.entries(policy.stages).filter(([, v]) => v === null).map(([k]) => k).join(',');
  if (unwired !== '') return fail('G5-all-wired', unwired);
  // 대표 12-06 12:1x · 12-07 00:0x «시간당 50 착지» (graphs/policies/throughput-targets.yaml lands_per_hour) — the scenes below read
  // «on target» / «far behind» relative to this number (ON_TARGET · FAR_BEHIND), never the old literal 20.
  if (TARGET_LANDS !== 50) return fail('G6-target', TARGET_LANDS);
  if (HEADROOM !== 0.6) return fail('G7-headroom', HEADROOM);

  // U — the queue waits one period: one jump to ⌈waiting ÷ 2⌉, bound by the measured lane room 3 × 4 = 12 (no fixed ceiling).
  const u = new StageSlotsWorld();
  const caps: string[] = []; const opens: string[] = [];
  for (let m = 0; m <= 50; m += 5) { u.signal(40 + extra); const l = u.tick(); caps.push(`${m}:${l.cap}`); opens.push(`${m}:${l.lane.open.length}`); u.step(5); }
  if (caps.join(' ') !== '0:4 5:12 10:12 15:12 20:12 25:12 30:12 35:12 40:12 45:12 50:12' || u.land().blocked !== 'host-room') return fail('U-up', { caps, blocked: u.land().blocked });
  if (opens.join(' ') !== '0:1 5:3 10:3 15:3 20:3 25:3 30:3 35:3 40:3 45:3 50:3') return fail('U-lane-opens', opens);
  const mid = new StageSlotsWorld(); mid.seed(6, ['gate-a', 'gate-b']); mid.signal(0); const ml = mid.tick();
  if (ml.ratchetHosts.join(',') !== 'gate-a,gate-b,gate-a,gate-b,gate-a,gate-b') return fail('U-ratchet-spread', ml.ratchetHosts);

  // C — losses (conflicts smart-merge could not merge) climb to 50 %: the cap halves each period (8 → 4 → 2 → 1) to the floor 1.
  const c = new StageSlotsWorld(); c.seed(8, ['gate-a', 'gate-b']);
  const down: string[] = [];
  for (let m = 0; m <= 40; m += 5) { c.signal(extra, 2, { 'unmerged-conflict': 2 }); const l = c.tick(); down.push(`${m}:${l.cap}`); c.step(5); }
  if (down.join(' ') !== '0:4 5:2 10:1 15:1 20:1 25:1 30:1 35:1 40:1' || c.land().blocked !== 'floor') return fail('C-down', { down, blocked: c.land().blocked });

  // Q147 — the 10:02 picture (147 waiting): three big hosts (ncpu 64 · load 8 → room ⌊64 × 0.6 − 8⌋ = 30 each · 90 in all).
  const big = () => [host('gate-a', { ncpu: 64, load1: 8 }), host('gate-b', { ncpu: 64, load1: 8 }), host('gate-c', { ncpu: 64, load1: 8 })];
  const q = new StageSlotsWorld(big());
  const qCaps: string[] = [];
  for (let m = 0; m <= 5; m += 5) { q.signal(147); const l = q.tick(); qCaps.push(`${m}:${l.cap}`); q.step(5); }
  // the lands that slot count runs now collide on the same files: 10 landed · 10 losses smart-merge could not merge → 50 % → 74 × 0.5 = 37 at once
  q.signal(147, 10, { 'unmerged-conflict': 10 }); const qd = q.tick(); qCaps.push(`10:${qd.cap}`);
  if (qCaps.join(' ') !== '0:4 5:74 10:37' || qd.kpi.conflictRate !== 0.5 || q.land().lane.open.length !== 2) return fail('Q147-track-and-loss', { qCaps, kpi: qd.kpi, open: q.land().lane.open });
  // the GitHub budget floor: 10 % left (under gh_min_share_left 20 %) → the queue does not move the cap
  const qg = new StageSlotsWorld(big()); qg.gh = 0.1;
  for (let m = 0; m <= 10; m += 5) { qg.signal(147); qg.tick(); if (m < 10) qg.step(5); }
  if (qg.land().cap !== 4 || qg.land().blocked !== 'gh-budget') return fail('Q147-gh-budget', qg.land());
  // a host over the guardian headroom gives no room (overload = a loss signal) — the lane closes it, the cap follows the room left
  const qo = new StageSlotsWorld([host('gate-a', { ncpu: 64, load1: 8 }), host('gate-b', { ncpu: 64, load1: 60 })]); qo.seed(40, ['gate-a', 'gate-b']); qo.signal(147 % 3); const qol = qo.tick();
  if (qol.cap !== 30 || qol.blocked !== 'host-room' || qol.lane.dropped.map((x) => `${x.host} ${x.why}`).join(',') !== 'gate-b host load 60/64 over the headroom') return fail('Q147-overload', qol);

  // H — the first lane host's leases fill: closed, checks spread to the next host, cap drops to the room left, one drop.
  const h = new StageSlotsWorld([host('gate-a', { capacity: 4, active: 4 }), host('gate-b')]); h.seed(8, ['gate-a', 'gate-b']);
  h.signal(extra % 3); const hl = h.tick();
  if (hl.cap !== 4 || hl.blocked !== 'host-room' || hl.lane.open.map((o) => o.host).join(',') !== 'gate-b' || hl.ratchetHosts.join(',') !== 'gate-b,gate-b,gate-b,gate-b'
    || hl.lane.dropped.map((d) => `${d.host} ${d.why}`).join(',') !== 'gate-a host-slot leases full (4/4)') return fail('H-saturated', hl);
  h.hosts = [host('gate-a', { capacity: 4, active: 1 }), host('gate-b')]; h.step(5); h.signal(extra % 3); const hr = h.tick();
  if (hr.lane.open.map((o) => `${o.host}:${o.room}`).join(',') !== 'gate-b:4' || hr.lane.dropped.length !== 0 || hr.cap !== 4) return fail('H-recovered', hr);

  // D — an open lane host dies: closed at once, one drop, cap bound to the rest.
  const d = new StageSlotsWorld([host('gate-a'), host('gate-b', { ok: false, why: 'unhealthy (ssh down)' })]); d.seed(8, ['gate-a', 'gate-b']);
  d.signal(extra); const dl = d.tick();
  if (dl.cap !== 4 || dl.lane.dropped.map((x) => `${x.host} ${x.why}`).join(',') !== 'gate-b unhealthy (ssh down)' || dl.lane.open.map((o) => o.host).join(',') !== 'gate-a') return fail('D-host-died', dl);

  // R — no lane host at all: no land slot (nothing can check the merge result).
  const r = new StageSlotsWorld([host('gate-a', { ok: false, why: 'reserved (maintenance)' })]); r.seed(4, ['gate-a']);
  r.signal(extra); const rl = r.tick();
  if (rl.cap !== 0 || rl.blocked !== 'host-room' || rl.ratchetHosts.length !== 0 || rl.lane.dropped.length !== 1) return fail('R-no-host', rl);

  // B — the GitHub budget: no step up under gh_min_share_left.
  const b = new StageSlotsWorld(); b.gh = 0.1;
  for (let m = 0; m <= 10; m += 5) { b.signal(40 + extra); b.tick(); if (m < 10) b.step(5); }
  if (b.land().cap !== 4 || b.land().blocked !== 'gh-budget') return fail('B-gh-budget', b.land());

  // F — the allocator's first tick keeps the count the land graph ran with (8 by hand at 20:59), not the policy start.
  const f = new StageSlotsWorld(); f.rows.push({ at: iso(f.now), stage: 'land', waiting: extra % 3, cap: 8, done: 1, refused: {} }); const fl = f.tick();
  if (fl.cap !== 8 || fl.prev !== 8) return fail('F-first-tick', fl);

  // N — no fresh signal: the cap stays.
  const n = new StageSlotsWorld(); n.seed(6, ['gate-a', 'gate-b']); n.signal(40); n.step(13); const nl = n.tick();
  if (nl.cap !== 6 || nl.blocked !== 'no-signal') return fail('N-no-signal', nl);

  // SIL — STAGE-SLOTS-AUTO ②: the land graph stops writing rows at cap 1 (the 11-30 17:43 picture) → the cap goes to start 4, not
  // the floor · 15 min of silence = the incident flag for the train manager · rows back → judged again, flag cleared.
  const sil = new StageSlotsWorld(); sil.seed(1, ['gate-a']); sil.rows.push({ at: iso(sil.now), stage: 'land', waiting: 6 + extra, cap: 1, done: 0, refused: {} });
  sil.step(13); const s13 = sil.tick(); sil.step(5); const s18 = sil.tick();
  if (s13.cap !== 4 || s13.blocked !== 'no-signal' || s13.silence.incident || s18.cap !== 4 || !s18.silence.incident || s18.silence.owner !== 'TRAIN-MANAGER') return fail('SIL-silence', { s13, s18 });
  sil.signal(0); const sBack = sil.tick();
  if (sBack.silence.incident || sBack.blocked === 'no-signal') return fail('SIL-back', sBack);

  // BUSY — STAGE-SLOTS-AUTO ①: a 40-min live land holds the lock · the allocator writes a carried row every 5 min → never silent,
  // and the sustained run holds (waiting 6 ÷ 1 carried) → the cap still climbs while the tick is busy.
  const busy = new StageSlotsWorld(); busy.seed(1, ['gate-a']); busy.signal(6);
  const busyCaps: number[] = [];
  for (let m = 5; m <= 40; m += 5) { busy.step(5); const c = carriedSignalOf(busy.rows, 'land', new Date(busy.now), 'land tick holds the lock'); if (c) busy.rows.push(c); const l = busy.tick(); busyCaps.push(l.cap); if (l.blocked === 'no-signal') return fail('BUSY-silent', { m, l }); }
  if (busyCaps[busyCaps.length - 1]! <= 1) return fail('BUSY-climb', busyCaps);

  // TGT — STAGE-SLOTS-AUTO ④: lands/h 5 of 20 (behind) · waiting 6 at slot 1 → one period → ⌈6 ÷ 1⌉ = 6 in one jump, then +1 per queued period (step_up_on_queue) · on target the
  // plain bar 2 → ⌈6 ÷ 2⌉ = 3 and there it stops (6 ÷ 3 = 2 is not over 2).
  const tgtRun = (lands: number) => { const w = new StageSlotsWorld(); w.seed(1, ['gate-a', 'gate-b']); w.lands = lands; const at: string[] = [];
    for (let m = 0; m <= 20; m += 5) { w.signal(6); const l = w.tick(); at.push(`${m}:${l.cap}`); w.step(5); } return at.join(' '); };
  const behindCaps = tgtRun(FAR_BEHIND); const onCaps = tgtRun(ON_TARGET);
  if (behindCaps !== '0:1 5:6 10:7 15:8 20:9' || onCaps !== '0:1 5:3 10:3 15:3 20:3') return fail('TGT-target-link', { behindCaps, onCaps });

  // REV — STAGE-SLOTS-AUTO ③: review waiting 8 · both halves free → 2 → 4 · one half blocked → bound 4 · overload deaths > 30 % → −2.
  const rev = new StageSlotsWorld(); rev.reviewers = ['terra', 'claude-acp'];
  const revCaps: string[] = [];
  for (let m = 0; m <= 10; m += 5) { rev.signal(0); rev.reviewSignal(8); rev.tick(); revCaps.push(`${m}:${rev.review().cap}`); if (m < 10) rev.step(5); }
  if (revCaps.join(' ') !== '0:2 5:2 10:4' || rev.review().room !== 8) return fail('REV-up', { revCaps, room: rev.review().room });
  if (reviewSlotsFrom(rev.snapshot, rev.now, policy.snapshotMaxAgeMin)?.cap !== 4) return fail('REV-consumer-read', rev.review());
  const half = new StageSlotsWorld(); half.reviewers = ['claude-acp'];
  for (let m = 0; m <= 30; m += 5) { half.signal(0); half.reviewSignal(40 + extra); half.tick(); if (m < 30) half.step(5); }
  if (half.review().cap !== 4 || half.review().blocked !== 'reviewer-slots' || !half.review().why.includes('리뷰어 1 × 리뷰어당 4')) return fail('REV-account-bound', half.review());
  const ov = new StageSlotsWorld(); ov.reviewers = ['terra', 'claude-acp'];
  for (let m = 0; m <= 20; m += 5) { ov.signal(0); ov.reviewSignal(9); ov.tick(); if (m < 20) ov.step(5); }
  const ovUp = ov.review().cap; ov.step(10);
  for (let m = 0; m <= 10; m += 5) { ov.signal(0); ov.reviewSignal(9, 1, 2); ov.tick(); if (m < 10) ov.step(5); }
  if (!(ovUp > 2) || ov.review().cap !== ovUp - 2) return fail('REV-overload-down', { ovUp, now: ov.review() });

  // L — the land graph's read and its ratchet env.
  const fresh = landSlotsFrom(u.snapshot, u.now, policy.snapshotMaxAgeMin);
  const stale = landSlotsFrom(u.snapshot, u.now + 16 * MIN, policy.snapshotMaxAgeMin);
  if (fresh?.cap !== 12 || fresh.ratchetHosts.length !== 12 || stale !== null) return fail('L-read', { fresh, stale });
  const env = [ratchetEnv(['gate-a', 'gate-b'], 0), ratchetEnv(['gate-a', 'gate-b'], 1), ratchetEnv(['gate-b'], 0), ratchetEnv([], 0)].map((e) => JSON.stringify(e)).join(' ');
  if (env !== '{"LAND_RATCHET_HOST":"gate-a","LAND_RATCHET_FALLBACK":"gate-b"} {"LAND_RATCHET_HOST":"gate-b","LAND_RATCHET_FALLBACK":"gate-a"} {"LAND_RATCHET_HOST":"gate-b"} {}') return fail('L-ratchet-env', env);

  // S — the land signal: this tick's waits and its own rows only.
  const start = new Date(T0);
  const sig = landSignalOf({ landed: [101, 102], decisions: [{ action: 'wait', why: 'slots 2 full' }, { action: 'wait', why: 'slots 2 full' }, { action: 'refuse', cls: 'tsc', why: 'gate refused this head: tsc' }, { action: 'wait', cls: 'main-moved-overlap', why: 'same files landed this tick' }] },
    // LAND-TICK-CEILING: a conflict counts only for a PR that took a slot (#7 landing → refused) — #8's pre-slot conflict and
    // #9's overlap wait are the backlog / the file serializer, not colliding lands.
    [{ at: iso(T0 - 5 * MIN), event: 'refused', cls: 'merge-conflict', pr: 7 }, { at: iso(T0), event: 'landing', pr: 7 }, { at: iso(T0), event: 'refused', cls: 'stale-base-revert', pr: 7 },
      { at: iso(T0), event: 'refused', cls: 'merge-conflict', pr: 8 }, { at: iso(T0), event: 'decision', action: 'wait', cls: 'main-moved-overlap', pr: 9 }, { at: iso(T0), event: 'landed', pr: 101 }], 2, start, start);
  if (JSON.stringify(sig) !== JSON.stringify({ at: iso(T0), stage: 'land', waiting: 2, cap: 2, done: 2, refused: { 'unmerged-conflict': 1 }, reviewWaiting: 0 })) return fail('S-signal', sig);

  // ALL5 — test · impl · release live: queue surge -> step up, failure surge -> step down, host/gh bounds, consumer reads & per-stage waitP50.
  const allRows: unknown[] = [];
  let allSnap: StageSlotsSnapshot | null = null;
  // test-lane room = cores ÷ cores_per_slot (PREGATE-CEILING-FROM-DEMAND-V2 cc52fc44): 16 cores → 4 slots a host, so 2 hosts leave room for the step to 8
  const gateHosts = [host('gate-a', { ncpu: 16 }), host('gate-b', { ncpu: 16 })];
  const mkHandHost = (name: string, capacity: number) => host(name, { capacity, active: 0 });
  const handHosts = [mkHandHost('hand-a', 6), mkHandHost('hand-b', 6)];
  const mkLandRow = (atMs: number, waiting: number, cap: number, done: number) => ({ at: iso(atMs), stage: 'land', waiting, cap, done, refused: {} });
  const mkTestRow = (atD: Date, waiting: number, cap: number, done: number, refused?: Record<string, number>) => testSignalOf({ waiting, cap, done, ...(refused ? { refused } : {}) }, atD);
  const mkImplRow = (atD: Date, waiting: number, cap: number, done: number, refused?: Record<string, number>) => implSignalOf({ waiting, cap, done, ...(refused ? { refused } : {}) }, atD);
  const mkRevRow = (atD: Date, waiting: number, cap: number, done: number) => reviewSignalOf({ waiting, inflight: cap, cap, done, overload: 0 }, atD);
  const mkRelRow = (atD: Date, waiting: number, cap: number, done: number, refused?: Record<string, number>) => releaseSignalOf({ waiting, cap, done, ...(refused ? { refused } : {}) }, atD);
  for (let m = 0; m <= 10; m += 5) {
    const atMs = T0 + m * MIN;
    const atD = new Date(atMs);
    allRows.push(
      mkLandRow(atMs, 2, 4, 2),
      mkTestRow(atD, 10 + extra, 4, 2),
      mkImplRow(atD, 12 + extra, 4, 2),
      mkRevRow(atD, 3, 2, 2),
      mkRelRow(atD, 3 + (extra % 4), 1, 1),
    );
    allSnap = stageSlotsTick({ now: atMs, policy, signalRows: allRows, prev: allSnap, hosts: gateHosts, testHosts: gateHosts.map(h => ({ ...h, ncpu: 16 })), implHosts: handHosts, ghShareLeft: 0.8, review: { unblocked: ['terra', 'claude-acp'] } }).snapshot;
  }
  const stTest = allSnap!.stages.test as StageSlotsSnapshotStage;
  const stImpl = allSnap!.stages.impl as StageSlotsSnapshotStage;
  const stRel = allSnap!.stages.release as StageSlotsSnapshotStage;
  // test starts at its floor 6 (#44766 baf19339 · LAND-30-RECEIPT-SUPPLY) → one sustained step +2 = 8 (was 1 → 6)
  if (stTest.cap !== 8 || stImpl.cap !== 6 || stRel.cap !== 2) return fail('ALL5-up', { test: stTest.cap, impl: stImpl.cap, rel: stRel.cap });
  if (testSlotsFrom(allSnap, T0 + 11 * MIN, policy.snapshotMaxAgeMin)?.cap !== 8 || implSlotsFrom(allSnap, T0 + 11 * MIN, policy.snapshotMaxAgeMin)?.cap !== 6 || releaseSlotsFrom(allSnap, T0 + 11 * MIN, policy.snapshotMaxAgeMin)?.cap !== 2) return fail('ALL5-consumer-read', allSnap);
  const p50s = stageWaitP50Map(allSnap!);
  if (p50s.land !== 2 || p50s.test !== 10 + extra || p50s.impl !== 12 + extra || p50s.review !== 3 || p50s.release !== 3 + (extra % 4)) return fail('ALL5-wait-p50', p50s);
  // Failure surge steps down test, impl, release
  const failRows: unknown[] = [];
  for (let m = 20; m <= 30; m += 5) {
    const atD = new Date(T0 + m * MIN);
    failRows.push(
      mkTestRow(atD, 10, 6, 1, { 'pregate-timeout': 2 }),
      mkImplRow(atD, 12, 6, 1, { 'first-turn-fail': 2 }),
      mkRelRow(atD, 3, 2, 1, { 'rehearsal-red': 1 }),
    );
  }
  const downAll = stageSlotsTick({ now: T0 + 30 * MIN, policy, signalRows: failRows, prev: allSnap, hosts: gateHosts, testHosts: gateHosts.map(h => ({ ...h, ncpu: 16 })), implHosts: handHosts, ghShareLeft: 0.8, review: { unblocked: ['terra', 'claude-acp'] } }).snapshot;
  // test steps down 8 → 6 and stops at its floor 6 (#44766) · impl 6 → 4 · release 2 → 1
  if ((downAll.stages.test as StageSlotsSnapshotStage).cap !== 6 || (downAll.stages.impl as StageSlotsSnapshotStage).cap !== 4 || (downAll.stages.release as StageSlotsSnapshotStage).cap !== 1) return fail('ALL5-down', downAll);
  // Release stage respects gh_min_share_left (0.1)
  const relGhRows = [0, 5, 10].map((m) => mkRelRow(new Date(T0 + m * MIN), 4, 1, 1));
  const relGh = stageSlotsTick({ now: T0 + 10 * MIN, policy, signalRows: relGhRows, prev: null, hosts: gateHosts, ghShareLeft: 0.05 }).snapshot.stages.release as StageSlotsSnapshotStage;
  if (relGh.cap !== 1 || relGh.blocked !== 'gh-budget') return fail('ALL5-rel-gh-budget', relGh);

  // ALL5-CONSUMERS — live consumers (test desk · impl hand-pool · release trains) enforce the downAll snapshot caps.
  const downTest = testSlotsFrom(downAll, T0 + 31 * MIN, policy.snapshotMaxAgeMin);
  const downImpl = implSlotsFrom(downAll, T0 + 31 * MIN, policy.snapshotMaxAgeMin);
  const downRel = releaseSlotsFrom(downAll, T0 + 31 * MIN, policy.snapshotMaxAgeMin);
  if (!downTest || !downImpl || !downRel) return fail('ALL5-consumers-null', { downTest, downImpl, downRel });
  const simTmp = mkdtempSync(join(tmpdir(), 'stage-slots-consumers-'));
  try {
    const kinds = parseJobKinds(readFileSync(join(repo, 'graphs/policies/job-kinds.yaml'), 'utf8'));
    const deskStore = fileDeskStore(join(simTmp, 'desk'), () => T0);
    for (let i = 0; i < downTest.cap + 1; i++) {
      submit(deskStore, kinds, { kind: 'pregate-light', by: `HAND-${i + 1}`, params: { pr: String(42000 + i), head: String(i + 1).repeat(40) } }, T0 + i);
    }
    const disp = dispatchOnce(deskStore, kinds, {
      nowMs: T0 + 31 * MIN, runnerHost: 'hq0', alive: () => true, kill: () => {}, launch: () => 9001,
      room: (lane) => (lane === 'pregate' ? [{ host: 'gate-a', free: 6 }, { host: 'gate-b', free: 6 }] : []),
      laneCap: (lane) => (lane === 'pregate' ? downTest.cap : null),
      laneHostOrder: (lane) => (lane === 'pregate' ? downTest.hostOrder : null),
    });
    if (disp.launched.length !== downTest.cap || disp.queued['pregate-light']?.count !== 1) return fail('ALL5-test-consumer', disp);

    const hpPolicy = parseHandPoolScalePolicy(parse(readFileSync(join(repo, 'graphs/policies/burst-actuators.yaml'), 'utf8')));
    const hpNow = T0 + 31 * MIN;
    const hpPool = [1, 2, 3].map((i) => ({ seat: `HAND-0${i}`, home: 'TC', state: 'idle' as const, since: hpNow - 30 * MIN }));
    const hpFacts = [0, 5, 10, 15].map((m) => ({ ts: iso(hpNow - m * MIN), type: 'hand' as const, state: 'demand' as const, ready: 20, idle: 3, hands: 3, source: 'dsp' }));
    const hpTick = tickFrom({ now: hpNow, policy: hpPolicy, costPerHandHourUsd: 1.5, facts: hpFacts, events: [], pool: hpPool, implCap: downImpl.cap });
    if (hpTick.plan.up !== downImpl.cap) return fail('ALL5-impl-consumer', hpTick.plan);

    const relRoot = join(simTmp, 'rel');
    // the sim's own pregate host — never the machine's host registry (hostsFor('pregate') is empty on a gate checkout)
    const SIM_PREGATE = { pregateHosts: ['gate-a'] };
    const rA = createRun(relRoot, { version: '0.4.5', quick: true, clock: { rehearsalAt: iso(T0), cutAt: iso(T0 + 60 * MIN), publishAt: iso(T0 + 120 * MIN) } }, new Date(T0), SIM_PREGATE);
    const rB = createRun(relRoot, { version: '0.4.6', quick: true, clock: { rehearsalAt: iso(T0), cutAt: iso(T0 + 90 * MIN), publishAt: iso(T0 + 150 * MIN) } }, new Date(T0 + MIN), SIM_PREGATE);
    const relPart = partitionReleaseRuns([{ version: '0.4.5', state: rA }, { version: '0.4.6', state: rB }], downRel.cap, T0 + 31 * MIN, SIM_PREGATE);
    if (relPart.admitted.length !== downRel.cap || relPart.waiting.length !== 1) return fail('ALL5-release-consumer', relPart);
  } finally {
    rmSync(simTmp, { recursive: true, force: true });
  }

  // SM — SLOTS-SMART-MERGE-AWARE (CEO 12-01 16:3x): the land graph's own ledger rows for 3 ticks at cap 8 — 8 landed · 10 post-slot
  // overlaps handed to smart-merge (9 auto-merged · 1 semantic-conflict) → 1 loss in 9 attempts (11 %) · the cap holds at 8.
  const sm = new StageSlotsWorld(); sm.seed(8, ['gate-a', 'gate-b']); sm.lands = ON_TARGET;
  const smCaps: string[] = []; let pr = 500;
  for (let t = 0; t < 3; t++) {
    const tickRows: Array<{ at: string; event: string; pr: number; head: string; cls?: string; autoMerge?: boolean }> = [];
    const landed: number[] = [];
    const overlaps = t === 0 ? 4 : 3; const lands = t === 2 ? 2 : 3;
    for (let i = 0; i < lands; i++) { const n = pr++; landed.push(n); tickRows.push({ at: iso(sm.now), event: 'landing', pr: n, head: `h${n}` }, { at: iso(sm.now), event: 'landed', pr: n, head: `h${n}` }); }
    const ov: number[] = [];
    for (let i = 0; i < overlaps; i++) { const n = pr++; ov.push(n); tickRows.push({ at: iso(sm.now), event: 'landing', pr: n, head: `h${n}` }, { at: iso(sm.now), event: 'refused', cls: i % 2 ? 'stale-base-revert' : 'merge-conflict', pr: n, head: `h${n}`, autoMerge: true }); }
    const first = landSignalOf({ landed, decisions: [{ action: 'wait', why: 'slots 8 full' }] }, tickRows, sm.cap(), new Date(sm.now), new Date(sm.now));
    sm.rows.push(first);
    const outcomes = ov.map((n, i) => ({ at: iso(sm.now + MIN), event: 'smart-merge', pr: n, head: `h${n}`, result: t === 1 && i === 0 ? 'semantic-conflict' : 'auto-merged' }));
    const follow = landSmartMergeSignalOf(outcomes, [...tickRows, ...outcomes], 1, sm.cap(), new Date(sm.now + MIN));
    if (follow) sm.rows.push(follow);
    sm.step(5); smCaps.push(`${t}:${sm.tick().cap}`);
  }
  const smKpi = sm.land().kpi;
  if (smCaps.join(' ') !== '0:8 1:8 2:8' || smKpi.conflictRate !== 0.11) return fail('SM-overlap-not-loss', { smCaps, kpi: smKpi });
  // the same 10 conflicts as real losses (no refresh can take them) → 10 ÷ 18 = 56 % → the cap shrinks at once (8 − (8 − ⌊8 × 0.44⌋) = 3).
  const real = new StageSlotsWorld(); real.seed(8, ['gate-a', 'gate-b']); real.lands = ON_TARGET;
  real.signal(1, 8, { 'unmerged-conflict': 10 }); const rl8 = real.tick();
  if (rl8.cap !== 3 || rl8.kpi.conflictRate !== 0.56) return fail('SM-real-loss-down', { cap: rl8.cap, kpi: rl8.kpi });
  // far behind the target (lands target ÷ 5 per hour < target × 0.5) with a queue → the same losses hold the cap (hold_down).
  const hold = new StageSlotsWorld(); hold.seed(8, ['gate-a', 'gate-b']); hold.lands = FAR_BEHIND;
  hold.signal(30, 8, { 'unmerged-conflict': 10 }); const hl8 = hold.tick();
  if (hl8.cap !== 8 || !hl8.why.includes('축소 보류')) return fail('SM-behind-hold', { cap: hl8.cap, why: hl8.why });

  ctx.recorder.event('sup:stage-slots', { caps, down, qCaps, saturated: hl.ratchetHosts, died: dl.lane.dropped, busyCaps, behindCaps, revCaps, all5P50: p50s });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'STAGE-SLOTS', title: 'shipped stage-slots policy ⊕ graph (all 5 stages live: land · test · impl · review · release): no fixed ceiling/step for land · smart-merge overlap never shrinks · far behind target holds · 147 waiting → 74 · queue surge → step up, conflict/failure surge → step down, host & gh budget bounds, consumer reads, guardian per-stage wait p50 KPIs', run: stageSlots },
];
