// PHASE-TARGET-CARRY (QW-1 · 12-18 TRAIN-MANAGER 진단 · 대표 19:0x «목표 쓰는 주체가 여럿이라 값이 흔들림이 결함 · 정본 = 국면 원장»).
// REPLAY: 12-18 국면 원장 순서 그대로 — OP ACCEL --land 30 (06:28Z · until 08:28Z) → GUARDIAN KPI-TARGET-CAPACITY 07:10 · 08:15Z 숫자 없이
//   재개(이전: 표준 50 복사 → 08:32Z 부터 목표 50 · 표 landTarget 30↔50 진동). 기대: 재개 행이 30 을 승계 · OP 창이 끝난 08:32Z 에도 목표 30.
// RESET: OP 가 ACCEL 50 을 다시 걸면 다음 GUARDIAN 재개도 50 — 값이 무엇이든 결정자 하나의 값이 이어진다.
// NEVER: 자동 재개가 숫자를 직접 주면 거절 · SURGE(자기 목표 60)는 승계 원천도 대상도 아니다.
// 세 얼굴: 관측 = 국면 원장 desired 행 targets / 판단 근거 = op-phase.yaml decider ⊕ phases.<p>.targets(null = 표준·승계 대상) /
//   수복과 인계 = 결정자의 다음 행이 곧 새 값(OP·대표) — 자동 작성자는 이어받기만. No shadow mode.
import { join } from 'node:path';
import { decideSet } from '../../../kit/op-phase/index.js';
import { appendRow, liveActive, liveCaps, liveDeciderTargets, livePhasePolicy, standingTargets } from '../../../kit/op-phase/live.js';
import type { SimWorldScenario } from '../types.js';

const id = 'PHASE-TARGET-CARRY';
const MIN = 60_000; // not-policy: unit
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'automatic phase re-open carries the decider target (12-18 replay · 30↔50 swing gone)',
  async run(ctx) {
    const policy = livePhasePolicy();
    const fails: string[] = [];
    const put = (root: string, by: string, at: string, untilMin: number, land?: number, phase = 'ACCEL') => {
      const now = new Date(at);
      const r = decideSet({ phase, ...(land === undefined ? {} : { land }), budgets: {}, untilMs: now.getTime() + untilMin * MIN, by, why: by === 'OP' ? 'OP decision' : 'KPI-TARGET-CAPACITY' },
        policy, standingTargets(), liveCaps(policy), now, liveDeciderTargets(root));
      if (!r.ok) throw new Error(r.error);
      appendRow(root, r.row);
      return r.row;
    };
    const land = (root: string, at: string) => liveActive(root, Date.parse(at)).active.targets.landsPerHour;
    // REPLAY
    const a = join(ctx.universeRoot, 'replay');
    put(a, 'OP', '2026-12-18T06:28:00.000Z', 120, 30);
    const g1 = put(a, 'GUARDIAN', '2026-12-18T07:10:00.000Z', 120);
    const g2 = put(a, 'GUARDIAN', '2026-12-18T08:15:00.000Z', 120);
    const at0832 = land(a, '2026-12-18T08:32:00.000Z');
    ctx.recorder.event('carry.replay', { g1: g1.targets, g2: g2.targets, at0832 });
    if (g1.targets.landsPerHour !== 30 || g2.targets.landsPerHour !== 30) fails.push(`REPLAY re-open ${g1.targets.landsPerHour}/${g2.targets.landsPerHour} ≠ 30`);
    if (at0832 !== 30) fails.push(`REPLAY 08:32Z in force ${at0832} ≠ 30 (OP window over · GUARDIAN window open)`);
    // RESET — OP sets 50 again → the next automatic re-open carries 50
    put(a, 'OP', '2026-12-18T10:05:00.000Z', 120, 50);
    const g3 = put(a, 'GUARDIAN', '2026-12-18T11:15:00.000Z', 120);
    ctx.recorder.event('carry.reset', { g3: g3.targets });
    if (g3.targets.landsPerHour !== 50) fails.push(`RESET re-open ${g3.targets.landsPerHour} ≠ 50`);
    // NEVER
    const b = join(ctx.universeRoot, 'never');
    put(b, 'OP', '2026-12-18T06:28:00.000Z', 120, 30);
    const explicit = decideSet({ phase: 'ACCEL', land: 45, budgets: {}, by: 'GUARDIAN', why: 'explicit' }, policy, standingTargets(), liveCaps(policy), new Date('2026-12-18T06:40:00.000Z'), liveDeciderTargets(b));
    const surge = put(b, 'GUARDIAN', '2026-12-18T06:50:00.000Z', 60, undefined, 'SURGE');
    put(b, 'OP', '2026-12-18T06:55:00.000Z', 60, undefined, 'SURGE');
    const after = put(b, 'GUARDIAN', '2026-12-18T07:10:00.000Z', 120);
    ctx.recorder.event('carry.never', { explicit: explicit.ok, surge: surge.targets, after: after.targets });
    if (explicit.ok) fails.push('NEVER automatic explicit target was accepted');
    if (surge.targets.landsPerHour !== 60) fails.push(`NEVER surge ${surge.targets.landsPerHour} ≠ 60`);
    if (after.targets.landsPerHour !== 30) fails.push(`NEVER OP SURGE became the carry source (${after.targets.landsPerHour} ≠ 30)`);
    return fails.length ? { ok: false, diff: fails.join(' · ') } : { ok: true };
  },
}];
