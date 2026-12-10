// SIDECAR-RAIL-RESPAWN sim — 칸 done-when 을 그대로 증명한다: «장면 GREEN · 레일 뒤 버전
// 드리프트 사이드카 0» (배경: 12-09 수호자·런닥터·열차관리자 사이드카 19h 0.4.8).
import { isDeepStrictEqual } from 'node:util';
import {
  runSidecarRailRespawnTick, type SidecarObservation,
} from '../../../kit/elan-organ/sidecar-rail-respawn.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'sidecar-rail-respawn',
  title: 'After a rail advances the install, old-version homeostasis sidecars are respawned onto the new build within one tick (drift count 0)',
  async run(ctx) {
    const railVersion = `0.4.9+${ctx.seed}`;
    const oldVersion = '0.4.8';

    // 합성 관측 — 배경 재생: 레일은 진행됐지만 detached 사이드카 3기는 옛 판(0.4.8)으로 뛰고 있다.
    // 출처: 칸 SIDECAR-RAIL-RESPAWN 지시 — 12-09 수호자·런닥터·열차관리자 사이드카 19h 0.4.8.
    const observations: readonly SidecarObservation[] = [
      // 출처: 칸 지시 배경 — guardian 수호자 사이드카 옛 판 0.4.8
      { id: `guardian-${ctx.seed}`, role: 'guardian', version: oldVersion, pid: 41001 + ctx.seed },
      // 출처: 칸 지시 배경 — run-doctor 런닥터 사이드카 옛 판 0.4.8
      { id: `run-doctor-${ctx.seed}`, role: 'run-doctor', version: oldVersion, pid: 41002 + ctx.seed },
      // 출처: 칸 지시 배경 — train-manager 열차관리자 사이드카 옛 판 0.4.8
      { id: `train-manager-${ctx.seed}`, role: 'train-manager', version: oldVersion, pid: 41003 + ctx.seed },
      // 대조 — 이미 새 판으로 재기동된 사이드카(재기동 없어야 함)
      { id: `fresh-${ctx.seed}`, role: 'guardian', version: railVersion, pid: 41004 + ctx.seed },
      // 대조 — 관측 불가(null)면 행 없음(옛 판 근거 없음 → 자동 재기동 금지)
      { id: `unobserved-${ctx.seed}`, role: 'run-doctor', version: null, pid: 41005 + ctx.seed },
    ];

    // A small process table stands in for the host: respawn replaces the process (new pid · the build it was started from),
    // and drift is measured by OBSERVING that table again after the tick — never derived from the calls the tick made.
    const table = new Map(observations.map((o) => [o.id, { ...o }]));
    const observe = (): SidecarObservation[] => [...table.values()].map((o) => ({ ...o }));
    const respawnCalls: string[] = [];
    const actionRows: string[] = [];
    let nextPid = 52000 + ctx.seed;
    const ports = {
      respawn: (obs: SidecarObservation, to: string) => {
        respawnCalls.push(obs.id);
        const row = table.get(obs.id);
        if (!row || row.pid !== obs.pid) return { ok: false, line: `respawn ${obs.id}: pid ${obs.pid} not running` };
        table.set(obs.id, { ...row, version: to, pid: nextPid++ });
        return { ok: true, line: `respawn ${obs.id} ${obs.version} → ${to}` };
      },
      recordAction: (e: { action: string; target: string; ok: boolean }) => { actionRows.push(`${e.action}:${e.target}:${e.ok}`); },
    };
    const nowMs = Date.UTC(2026, 11, 9, 23, 40, 0) + ctx.seed * 60_000;
    const tick = runSidecarRailRespawnTick({ observations: observe(), railInstalledVersion: railVersion, nowMs }, ports);

    // drift after = sidecars the re-observed table still shows on another build (unobserved rows have no version to judge)
    const after = observe();
    const driftedAfter = after.filter((o) => o.version !== null && o.version !== railVersion);
    // a second tick on the healed table is a no-op (no respawn loop)
    const callsBefore = respawnCalls.length;
    const second = runSidecarRailRespawnTick({ observations: after, railInstalledVersion: railVersion, nowMs: nowMs + 60_000 }, ports);
    if (second.drifted.length !== 0 || respawnCalls.length !== callsBefore) {
      return { ok: false, reason: 'second tick respawned again', diff: JSON.stringify(second) };
    }

    const guard = observations[0]!.id, doctor = observations[1]!.id, train = observations[2]!.id;
    ctx.recorder.event('sidecar.rail-respawn', {
      railVersion,
      driftBefore: [guard, doctor, train].length,
      respawned: tick.respawned,
      pidsAfter: after.map((o) => o.pid),
      driftedAfter: driftedAfter.map((o) => o.id),
      unobserved: tick.unobserved,
    });

    const expected = {
      respawned: [guard, doctor, train],
      drifted: [guard, doctor, train],
      failed: [],
      unobserved: [`unobserved-${ctx.seed}`],
    };
    const actual = {
      respawned: tick.respawned,
      drifted: tick.drifted,
      failed: tick.failed,
      unobserved: tick.unobserved,
    };

    if (!isDeepStrictEqual(actual, expected)) {
      return { ok: false, reason: 'respawn tick mismatch', diff: JSON.stringify({ expected, actual }) };
    }
    if (driftedAfter.length !== 0) {
      return { ok: false, reason: 'sidecars still on the old version after the tick', diff: JSON.stringify(driftedAfter.map((o) => o.id)) };
    }
    if (respawnCalls.includes(`unobserved-${ctx.seed}`) || respawnCalls.includes(`fresh-${ctx.seed}`)) {
      return { ok: false, reason: 'unneeded respawn', diff: `respawned a non-drift sidecar: ${JSON.stringify(respawnCalls)}` };
    }
    if (actionRows.length !== 3) {
      return { ok: false, reason: 'action ledger rows wrong', diff: JSON.stringify(actionRows) };
    }
    return { ok: true };
  },
}];
