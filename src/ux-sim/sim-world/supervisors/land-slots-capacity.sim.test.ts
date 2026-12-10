// SIM · LAND-SLOTS-CAPACITY-ROOM ⊕ LAND-SLOTS-LIVE-READ (대표 12-07 10:0x «열차 슬롯 6개 가득 참 → 스케일아웃을 해야지 · 왜 자동 조정이 안
// 되죠?»). The shipped policies (graphs/policies/stage-slots.yaml · graphs/policies/guardian-spot-workers.yaml · the guardian's
// scale_headroom and host_load_per_cpu_max) over the product fold (kit/stage-slots stageSlotsTick · res-graphs demandExtra). Only the
// outside is faked: the clock, the lane hosts' load facts, the land signal rows.
//   CAP  backlog 160 · HQ load high (HQ is no lane host and no input) · 7 shard hosts measured busy with the train's own checks
//        (load 0.8 × ncpu — the free-cores rule gave 0 each) → the capacity rule keeps their share and the cap rises past 6
//   SAT  every shard host's share in use with the queue still over target → blocked host-room → the spot door asks for workers
//   OVR  a host over the guardian's overload line gives 0 (the inspector · route away)
//   LOSS a real loss surge (unmerged-conflict 50 %) still shrinks the cap at once
//   LIVE the land tick re-reads the guardian cap during its decide phase (6 at start → 24 in force → the 7th land is not «slots 6 full»)
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { hostRoom, parseStageSlotsPolicy, stageSlotsTick, type LaneHost, type StageSlotsSnapshot, type StageSlotsSnapshotLand } from '../../../kit/stage-slots/index.js';
import { withGuardianHeadroom } from '../../../kit/stage-slots/live.js';
import { demandExtra, parseSpotPolicy } from '../../../res-graphs/spot-workers.js';

const repo = join(import.meta.dir, '../../../..');
const guardian = (parse(readFileSync(join(repo, 'graphs/loop-agents/guardian/agent.yaml'), 'utf8')) as { policies: Record<string, number> }).policies;
const HEADROOM = guardian.scale_headroom!; const OVERLOAD = guardian.host_load_per_cpu_max!;
const policy = withGuardianHeadroom(parseStageSlotsPolicy(parse(readFileSync(join(repo, 'graphs/policies/stage-slots.yaml'), 'utf8'))), () => HEADROOM, () => OVERLOAD);
const spot = parseSpotPolicy(readFileSync(join(repo, 'graphs/policies/guardian-spot-workers.yaml'), 'utf8'));
// 출처: #43678 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
const MIN = 60_000; // 출처: one minute in ms (scenario clock unit)
const T0 = Date.UTC(2026, 11, 7, 0, 0);
const iso = (t: number) => new Date(t).toISOString();
const shard = (name: string, ncpu: number, loadShare: number): LaneHost => ({ host: name, ok: true, why: 'role gate · healthy · registry', capacity: null, active: 0, ncpu, load1: Math.round(ncpu * loadShare * 10) / 10 });

/** One 5-min land tick row at the cap in force ⊕ one guardian fold. */
function run(hosts: LaneHost[], ticks: Array<{ waiting: number; done?: number; refused?: Record<string, number> }>, seedCap: number) {
  let snap: StageSlotsSnapshot | null = null; const rows: unknown[] = []; let now = T0; let cap = seedCap;
  const caps: number[] = [];
  for (const t of ticks) {
    rows.push({ at: iso(now), stage: 'land', waiting: t.waiting, cap, done: t.done ?? 0, refused: t.refused ?? {} });
    snap = stageSlotsTick({ now, policy, signalRows: rows, prev: snap, hosts, ghShareLeft: null }).snapshot;
    cap = (snap.stages.land as StageSlotsSnapshotLand).cap; caps.push(cap);
    now += 5 * MIN;
  }
  return { land: snap!.stages.land as StageSlotsSnapshotLand, snap: snap!, caps };
}

test('policy: the land lane counts capacity under the guardian overload line (room_basis capacity)', () => {
  const lane = policy.stages.land!.remoteLane!;
  expect([lane.roomBasis, lane.overloadLine, lane.headroom]).toEqual(['capacity', OVERLOAD, HEADROOM]);
});

test('CAP: backlog 160 · 7 shard hosts busy with the train\'s own checks → the cap rises (the free rule gave 0)', () => {
  // msb1 · minim5 · mbp (18 cores) · aws2 (16) · three 8-core spots — each at load 0.8 × ncpu (over scale_headroom 0.6, under the overload line 1.0)
  const hosts = [shard('msb1', 18, 0.8), shard('minim5', 18, 0.8), shard('mbp', 18, 0.8), shard('aws2', 16, 0.8), shard('k7c8', 8, 0.8), shard('3sim', 8, 0.8), shard('t7ah', 8, 0.8)];
  const free = hosts.map((h) => hostRoom(h, { slotsPerHost: null, headroom: HEADROOM, roomBasis: 'free' }));
  expect(free.every((r) => r === 0)).toBe(true); // the old rule: busy with its own checks = no room → cap pinned
  const r = run(hosts, [{ waiting: 160 }, { waiting: 160 }, { waiting: 160 }], 6);
  const share = hosts.reduce((n, h) => n + Math.floor(h.ncpu! * HEADROOM), 0); // 10+10+10+9+4+4+4 = 51
  expect(r.land.lane.roomAll).toBe(share);
  // 출처: #43678 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
  expect(r.caps[1]).toBeGreaterThan(6); // one signal period of waiting, then one jump
  expect(r.caps.at(-1)).toBe(share); // queue 160 ÷ 2 = 80 wanted · bounded by the lane share
  expect(r.land.blocked).toBe('host-room');
});

test('SAT: shard hosts saturated with the queue over target → blocked host-room → the spot door asks for workers', () => {
  const hosts = [shard('msb1', 18, 0.9), shard('aws2', 16, 0.9)];
  const r = run(hosts, [{ waiting: 160 }, { waiting: 160 }], 6);
  expect(r.land.blocked).toBe('host-room');
  const d = demandExtra(r.snap as never, spot, 3);
  // 출처: #43678 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
  expect(d && d.extra).toBeGreaterThan(0);
  expect(d!.why).toContain('land');
});

test('OVR: a host over the guardian overload line gives 0 (route away)', () => {
  expect(hostRoom(shard('hot', 18, OVERLOAD + 0.05), { slotsPerHost: null, headroom: HEADROOM, roomBasis: 'capacity', overloadLine: OVERLOAD })).toBe(0);
  expect(hostRoom(shard('ok', 18, OVERLOAD - 0.05), { slotsPerHost: null, headroom: HEADROOM, roomBasis: 'capacity', overloadLine: OVERLOAD })).toBe(Math.floor(18 * HEADROOM));
  // overload line unknown → the free rule (never invents room)
  expect(hostRoom(shard('x', 18, 0.8), { slotsPerHost: null, headroom: HEADROOM, roomBasis: 'capacity', overloadLine: null })).toBe(0);
});

test('LOSS: a real conflict surge still shrinks the cap at once (inspector)', () => {
  const hosts = [shard('msb1', 18, 0.5), shard('aws2', 16, 0.5)];
  const up = run(hosts, [{ waiting: 40 }, { waiting: 40 }, { waiting: 40 }], 6);
  const top = up.caps.at(-1)!;
  // lands near target so the behind-target hold does not apply · 10 losses in 20 attempts
  const rows: unknown[] = [];
  let snap = up.snap; const now = T0 + 20 * MIN;
  rows.push({ at: iso(now - 5 * MIN), stage: 'land', waiting: 2, cap: top, done: 10, refused: { 'unmerged-conflict': 10 } });
  snap = stageSlotsTick({ now, policy, signalRows: rows, prev: { ...snap, stages: { ...snap.stages, land: { ...(snap.stages.land as StageSlotsSnapshotLand), changedAt: iso(T0 - 60 * MIN) } } }, hosts, ghShareLeft: null }).snapshot;
  expect((snap.stages.land as StageSlotsSnapshotLand).cap).toBeLessThan(top);
});

test('LIVE: the land decide re-reads the cap in force (no «slots 6 full» while the guardian says 24)', () => {
  const src = readFileSync(join(repo, 'src/land-graph/land-graph.ts'), 'utf8');
  expect(src).toContain('used >= slotCap()');
  expect(readFileSync(join(repo, 'src/cli/land-graph-cli.ts'), 'utf8')).toContain('slotsNow: () => stageSlots.liveLandSlots()?.cap ?? null');
});
