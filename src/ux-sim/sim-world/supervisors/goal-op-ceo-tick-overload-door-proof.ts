import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { groupLoadCauses, loadMandate, type HqProc, type HqTui } from '../../../kit/op-mandate/index.js';
import { readTicks, runCeoTick, verifyTick } from '../../../kit/op-mandate/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-OP-CEO-TICK-OVERLOAD-DOOR-PROOF',
  title: 'Real OP CEO tick orders cause-specific cleanup without load-only promotion',
  async run(ctx) {
    const mandate = loadMandate();
    const targets = parse(readFileSync(new URL('../../../../graphs/policies/throughput-targets.yaml', import.meta.url), 'utf8')).targets;
    const { version } = JSON.parse(readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8'));
    const healthPath = mandate.inputs.hq_health?.files?.[0];
    if (!healthPath) return { ok: false, diff: 'Missing HQ health input in the OP mandate' };

    const samples: readonly {
      id: string;
      load: number;
      procs: readonly HqProc[];
      tuis?: readonly HqTui[];
      health?: string;
      expired?: boolean;
      healthIsDirectory?: boolean;
      symptom: string;
      orders: readonly [owner: string, body: string][];
    }[] = [
      {
        id: 'c1-top-three', load: 2.8, healthIsDirectory: true,
        procs: [{ pcpu: 300, cmd: 'bun test' }, { pcpu: 220, cmd: 'fswatch' }, { pid: 9000, pcpu: 240, cmd: 'eln' }],
        tuis: [{ seat: 'TC', pid: 9000, kind: 'eln', stalled: true, working: false, idleMin: 30 }],
        symptom: 'hq-overload',
        orders: [
          ['OP', 'worktree 정리 — OP 자리 .claude/wt 164개 · 착지·닫힌 가지부터 제거(eln git worktree remove) · 승격 아님 · HQ load/cpu 2.8 · causes worktrees@OP=164 · tests-gates=3 · file-watch=2.2'],
          ['GATE-DESK', '본부 시험·게이트 3코어 — 원장 원격 호스트로 offload(eln offload run --remote · eln self gate --changed) · 본부 로컬 검사 0 · 승격 아님 · HQ load/cpu 2.8 · causes worktrees@OP=164 · tests-gates=3 · file-watch=2.2'],
          ['RUN-DOCTOR', '파일 감시 데몬 2.2코어 — 감시 범위 축소·중복 감시 정지(정확한 PID) · 승격 아님 · HQ load/cpu 2.8 · causes worktrees@OP=164 · tests-gates=3 · file-watch=2.2'],
        ],
      },
      {
        id: 'c1-stalled-hand-tui', load: 2.7,
        procs: [{ pcpu: 300, cmd: 'bun test' }, { pid: 9000, pcpu: 220, cmd: 'eln' }],
        tuis: [{ seat: 'TC', pid: 9000, kind: 'eln', stalled: true, working: false, idleMin: 30 }],
        symptom: 'hq-overload',
        orders: [
          ['OP', 'worktree 정리 — OP 자리 .claude/wt 164개 · 착지·닫힌 가지부터 제거(eln git worktree remove) · 승격 아님 · HQ load/cpu 2.7 · causes worktrees@OP=164 · tests-gates=3 · hand-tuis@TC(9000 stalled)=2.2'],
          ['GATE-DESK', '본부 시험·게이트 3코어 — 원장 원격 호스트로 offload(eln offload run --remote · eln self gate --changed) · 본부 로컬 검사 0 · 승격 아님 · HQ load/cpu 2.7 · causes worktrees@OP=164 · tests-gates=3 · hand-tuis@TC(9000 stalled)=2.2'],
          ['RUN-DOCTOR', '손 TUI 2.2코어 — 멈춤 증거 세션만 정리: TC(9000 stalled) (정확한 PID · 턴 끝난 뒤 /exit) · 일하는 세션 제외 · 승격 아님 · HQ load/cpu 2.7 · causes worktrees@OP=164 · tests-gates=3 · hand-tuis@TC(9000 stalled)=2.2'],
        ],
      },
      {
        id: 'e1-filewatch-and-worktrees', load: 2.7,
        procs: [{ pcpu: 180, cmd: 'fswatch' }, { pcpu: 40, cmd: 'chokidar' }],
        health: 'rebooting', expired: true, symptom: 'hq-overload',
        orders: [
          ['OP', 'worktree 정리 — OP 자리 .claude/wt 164개 · 착지·닫힌 가지부터 제거(eln git worktree remove) · 승격 아님 · HQ load/cpu 2.7 · causes worktrees@OP=164 · file-watch=2.2'],
          ['RUN-DOCTOR', '파일 감시 데몬 2.2코어 — 감시 범위 축소·중복 감시 정지(정확한 PID) · 승격 아님 · HQ load/cpu 2.7 · causes worktrees@OP=164 · file-watch=2.2'],
        ],
      },
      {
        id: 'c1-reboot', load: 2.7, procs: [],
        health: 'rebooting', symptom: 'hq-reboot',
        orders: [['GUARDIAN', '본부 재부팅 — 웜 스탠바이 승격(HQ-STANDBY · 스탠바이 호스트는 수호자 원장) · 본부 일은 스탠바이로 · HQ rebooting']],
      },
      {
        id: 'c1-unresponsive', load: 0.3, procs: [],
        health: 'unresponsive', symptom: 'hq-unresponsive',
        orders: [['GUARDIAN', '본부 무응답 — 웜 스탠바이 승격(HQ-STANDBY · 스탠바이 호스트는 수호자 원장) · 본부 일은 스탠바이로 · HQ not answering']],
      },
    ];

    for (const sample of samples) {
      ctx.recorder.step(sample.id);
      const root = mkdtempSync(join(ctx.universeRoot, `${sample.id}-`));
      const seed = (relative: string, contents = '{}') => {
        const path = join(root, relative);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, contents);
      };
      for (const file of mandate.inputs.guardian_diagnosis?.files ?? []) seed(file);
      for (const file of Object.values(mandate.inputs.elan_reports?.elans ?? {})) seed(join('loop-agents', file));
      const nowMs = Date.now();
      if (sample.healthIsDirectory) mkdirSync(join(root, healthPath), { recursive: true });
      if (sample.health) {
        seed(healthPath, JSON.stringify({ status: sample.health, at: sample.expired ? new Date(0).toISOString() : new Date(nowMs).toISOString() }));
      }
      const sent: string[][] = [];
      await runCeoTick({
        root, nowMs, version, mandate,
        ports: {
          fedKpi: () => ({ landedPerHour: targets.lands_per_hour, aux: { greens: targets.greens_per_hour } }),
          loadPerCpu: () => sample.load,
          hqCauses: m => groupLoadCauses(m.hq_overload, sample.procs, [{ seat: 'OP', count: 164 }], sample.tuis),
        },
        door: argv => {
          sent.push([...argv]);
          const result = { rc: 0, out: 'ok' };
          ctx.recorder.seam('op-mandate.door', { argv }, result);
          return result;
        },
      });
      const rows = readTicks(root, mandate);
      const row = rows[0];
      if (rows.length !== 1 || row?.heal?.symptom !== sample.symptom) {
        return { ok: false, diff: `${sample.id}: expected one ${sample.symptom} tick, got ${rows.length} (${row?.heal?.symptom})` };
      }
      const expected = sample.orders.map(([owner, body]) => [
        'msg', 'post', '--from', 'OP', '--to', owner, '--kind', 'request', '--body',
        `[OP · 오더 · 기한 30분 · 다음 틱 검증] ${body}`,
      ]);
      if (JSON.stringify(sent) !== JSON.stringify(expected)) {
        return { ok: false, diff: `${sample.id}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(sent)}` };
      }
      const verified = verifyTick(root, mandate, nowMs, mandate.order_due_min);
      if (verified.outcome !== 'ok') return { ok: false, diff: `${sample.id}: ${JSON.stringify(verified)}` };
      ctx.recorder.event('op.ceo-tick.verified', { sample: sample.id, symptom: row.heal.symptom, orders: sent });
    }
    return { ok: true };
  },
}];
