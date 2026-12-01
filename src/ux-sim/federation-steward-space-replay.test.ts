// SIM-STEWARD-SPACE-FLOOD-1125 — the 행정관 graph on the A/B world (seed 20261125) through the real node runner, every scope
// live against a fake outside (no shadow stage · CEO 11-29). The 11-25 15:37 shadow tick flooded coordinators (OP escalate 64 · TC 45 · JUD 32). A tick must give: assign/dispatch
// for idle×work matches, defer for capacity, exception rows only for refused/ambiguous work, ≤ 1 card per scope ≤ 10 lines.
// Expected values are literals (rule 11). $SIM_OUT (optional) receives the outcome JSON.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildWorld } from './federation-steward-ab-world.js';
import { runSpaceTick, snapshotFromWorld, sourcesFromSnapshot } from './federation-steward-space-replay.js';

const SEED = 20261125;

describe('steward space on the A/B world', () => {
  test('minute 55: six idle hands are matched, the rest defers, no escalate row, no card over 10 lines', () => {
    const world = buildWorld(SEED);
    const snap = snapshotFromWorld(world, 55 * 60);
    expect(snap.seats.filter((s) => s.activity === 'idle').length).toBe(6);
    const out = runSpaceTick(sourcesFromSnapshot(snap), snap.nowMs);
    if (process.env.SIM_OUT) { mkdirSync(process.env.SIM_OUT, { recursive: true }); writeFileSync(join(process.env.SIM_OUT, 'steward-space-world.json'), JSON.stringify(out, null, 1)); }
    expect(Object.keys(out)).toEqual(['JUD', 'OP', 'TC']);
    for (const scope of Object.values(out)) {
      expect(scope.counts.escalate ?? 0).toBe(0);
      // 출처: 내부 문서 `LOOP-AGENTS` §2 — one exception card ≤ 10 lines (#40086 cap)
      if (scope.card) expect(scope.card.lines).toBeLessThanOrEqual(10);
    }
    // Real matching happened: idle hands got cells or judge work, receipt-less PRs got a pregate slot.
    const matched = Object.values(out).reduce((n, s) => n + (s.counts.assign ?? 0) + (s.counts['judge-assign'] ?? 0) + (s.counts.wake ?? 0), 0);
    const dispatched = Object.values(out).reduce((n, s) => n + (s.counts.dispatch ?? 0), 0);
    // 출처: #40086(seed 20261125 :55) + STEWARD-HQ-LIVE-ALIGN(graphs/policies/steward-hq.yaml live.idle_min=2 · roster_stall_exempt=true:
    // TC 유휴 소유자 3 wake + 자유 손 1 보드 칸 assign) + JUD-HAND-DISCOVERY(유휴 판정 손 2명이 전체 판정 배치 8건 수령) + #40884(live-only).
    expect(matched).toBe(12);
    expect([out.TC?.counts.wake ?? 0, out.TC?.counts.assign ?? 0, out.OP?.counts.assign ?? 0, out.JUD?.counts['judge-assign'] ?? 0]).toEqual([3, 1, 0, 8]);
    // 출처: #40086 — same measurement
    expect(dispatched).toBe(1);
  });

  test('a hand that just went idle (status.since < live.idle_min = 2 min) is not «free» even if its last event is old', () => {
    const world = buildWorld(SEED);
    const snap = snapshotFromWorld(world, 55 * 60);
    const idle = snap.seats.filter((s) => s.activity === 'idle').map((s) => s.seat);
    // 출처: graphs/policies/steward-hq.yaml live.idle_min=2 — 1분(< 2분)은 free 아님(0 배정), 2분(≥ 2분)은 자유 TC 손 1건 배정.
    const underThreshold = Object.fromEntries(idle.map((seat) => [seat, snap.nowMs - 60_000]));
    const outUnder = runSpaceTick(sourcesFromSnapshot(snap, underThreshold), snap.nowMs);
    expect(Object.values(outUnder).reduce((n, s) => n + (s.counts.assign ?? 0) + (s.counts['judge-assign'] ?? 0), 0)).toBe(0);
    expect(Object.values(outUnder).reduce((n, s) => n + (s.counts.escalate ?? 0), 0)).toBe(0);

    const atThreshold = Object.fromEntries(idle.map((seat) => [seat, snap.nowMs - 2 * 60_000]));
    const outAt = runSpaceTick(sourcesFromSnapshot(snap, atThreshold), snap.nowMs);
    expect(Object.values(outAt).reduce((n, s) => n + (s.counts.assign ?? 0) + (s.counts['judge-assign'] ?? 0), 0)).toBe(1);
    expect(Object.values(outAt).reduce((n, s) => n + (s.counts.escalate ?? 0), 0)).toBe(0);
  });
});
