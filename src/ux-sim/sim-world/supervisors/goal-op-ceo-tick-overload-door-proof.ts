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

    type ExpectedOrder =
      | { readonly kind: 'msg'; readonly to: string; readonly body: string; readonly ref?: string }
      | { readonly kind: 'cell'; readonly cell: string; readonly named: string; readonly owner: string; readonly symptom: string; readonly body: string };

    const samples: readonly {
      id: string;
      load: number;
      procs: readonly HqProc[];
      tuis?: readonly HqTui[];
      health?: string;
      expired?: boolean;
      healthIsDirectory?: boolean;
      symptom: string;
      orders: readonly ExpectedOrder[];
    }[] = [
      {
        id: 'c1-top-three', load: 2.8, healthIsDirectory: true,
        procs: [{ pcpu: 300, cmd: 'bun test' }, { pcpu: 220, cmd: 'fswatch' }, { pid: 9000, pcpu: 240, cmd: 'eln' }],
        tuis: [{ seat: 'TC', pid: 9000, kind: 'eln', stalled: true, working: false, idleMin: 30 }],
        symptom: 'hq-overload',
        orders: [
          { kind: 'msg', to: 'GATE-DESK', ref: 'act:tests-gates-offload', body: '본부 시험·게이트 3코어 — 원장 원격 호스트로 offload(eln offload run --remote · eln self gate --changed) · 본부 로컬 검사 0 · 승격 아님 · HQ load/cpu 2.8 · causes tests-gates=3 · hand-tuis@TC(9000 stalled)=2.4 · file-watch=2.2' },
          { kind: 'msg', to: 'RUN-DOCTOR', ref: 'act:stuck-hand-reap', body: '손 TUI 2.4코어 — 멈춤 증거 세션만 정리: TC(9000 stalled) (정확한 PID · 턴 끝난 뒤 /exit) · 일하는 세션 제외 · 승격 아님 · HQ load/cpu 2.8 · causes tests-gates=3 · hand-tuis@TC(9000 stalled)=2.4 · file-watch=2.2' },
          { kind: 'cell', cell: 'GUARDIAN-FILE-WATCH-RESTART', named: 'RUN-DOCTOR', owner: 'GUARDIAN', symptom: 'file-watch', body: '파일 감시 데몬 2.2코어 — 감시 범위 축소·중복 감시 정지(정확한 PID) · 승격 아님 · HQ load/cpu 2.8 · causes tests-gates=3 · hand-tuis@TC(9000 stalled)=2.4 · file-watch=2.2' },
        ],
      },
      {
        id: 'c1-stalled-hand-tui', load: 2.7,
        procs: [{ pcpu: 300, cmd: 'bun test' }, { pid: 9000, pcpu: 220, cmd: 'eln' }],
        tuis: [{ seat: 'TC', pid: 9000, kind: 'eln', stalled: true, working: false, idleMin: 30 }],
        symptom: 'hq-overload',
        orders: [
          { kind: 'msg', to: 'GATE-DESK', ref: 'act:tests-gates-offload', body: '본부 시험·게이트 3코어 — 원장 원격 호스트로 offload(eln offload run --remote · eln self gate --changed) · 본부 로컬 검사 0 · 승격 아님 · HQ load/cpu 2.7 · causes tests-gates=3 · hand-tuis@TC(9000 stalled)=2.2' },
          { kind: 'msg', to: 'RUN-DOCTOR', ref: 'act:stuck-hand-reap', body: '손 TUI 2.2코어 — 멈춤 증거 세션만 정리: TC(9000 stalled) (정확한 PID · 턴 끝난 뒤 /exit) · 일하는 세션 제외 · 승격 아님 · HQ load/cpu 2.7 · causes tests-gates=3 · hand-tuis@TC(9000 stalled)=2.2' },
        ],
      },
      {
        id: 'e1-filewatch-and-worktrees', load: 2.7,
        procs: [{ pcpu: 180, cmd: 'fswatch' }, { pcpu: 40, cmd: 'chokidar' }],
        health: 'rebooting', expired: true, symptom: 'hq-overload',
        orders: [
          { kind: 'cell', cell: 'GUARDIAN-FILE-WATCH-RESTART', named: 'RUN-DOCTOR', owner: 'GUARDIAN', symptom: 'file-watch', body: '파일 감시 데몬 2.2코어 — 감시 범위 축소·중복 감시 정지(정확한 PID) · 승격 아님 · HQ load/cpu 2.7 · causes file-watch=2.2' },
        ],
      },
      {
        id: 'c1-reboot', load: 2.7, procs: [],
        health: 'rebooting', symptom: 'hq-reboot',
        orders: [{ kind: 'msg', to: 'GUARDIAN', body: '본부 재부팅 — 웜 스탠바이 승격(HQ-STANDBY · 스탠바이 호스트는 수호자 원장) · 본부 일은 스탠바이로 · HQ rebooting' }],
      },
      {
        id: 'c1-unresponsive', load: 0.3, procs: [],
        health: 'unresponsive', symptom: 'hq-unresponsive',
        orders: [{ kind: 'msg', to: 'GUARDIAN', body: '본부 무응답 — 웜 스탠바이 승격(HQ-STANDBY · 스탠바이 호스트는 수호자 원장) · 본부 일은 스탠바이로 · HQ not answering' }],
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
      const expected = sample.orders.map(order => {
        const body = `[OP · 오더 · 기한 30분 · 다음 틱 검증] ${order.body}`;
        if (order.kind === 'cell') {
          // A cell made by the machine names its maker, the path it is about and the scene that proves it.
          return [
            'release', 'checklist', 'add', order.cell,
            `${order.named} cannot act on ${order.symptom}: build the act or name the owner who has it`,
            '--made-by', 'order-routes', '--version', version, '--priority', 'P0', '--kind', 'code', '--owner', order.owner,
            '--ref', 'graphs/policies/order-routes.yaml', '--body', `${body}\n대상 경로: graphs/policies/order-routes.yaml`,
            '--proof-universe', 'sim', '--proof-command', `eln sim run 'supervisors/GOAL-${order.cell}-PROOF'`,
            '--done', `An order for ${order.symptom} runs an act, and graphs/policies/order-routes.yaml names that act`,
          ];
        }
        return [
          'msg', 'post', '--from', 'OP', '--to', order.to, '--kind', 'request', '--body', body,
          ...(order.ref ? ['--ref', order.ref] : []),
        ];
      });
      if (JSON.stringify(sent) !== JSON.stringify(expected)) {
        return { ok: false, diff: `${sample.id}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(sent)}` };
      }
      // HQ-LOAD-CAUSE-FROM-MEASURED-CPU: unmeasured worktrees folder counts are ignored, and no OP-DECIDE mail is ever sent
      const wt = row.heal.orders?.find(o => o.cause === 'worktrees');
      if (sample.symptom === 'hq-overload' && (wt !== undefined || sent.some(a => a.includes('OP-DECIDE')))) {
        return { ok: false, diff: `${sample.id}: unexpected unmeasured worktree cause ${JSON.stringify(wt)}` };
      }
      const verified = verifyTick(root, mandate, nowMs, mandate.order_due_min);
      if (verified.outcome !== 'ok') return { ok: false, diff: `${sample.id}: ${JSON.stringify(verified)}` };
      ctx.recorder.event('op.ceo-tick.verified', { sample: sample.id, symptom: row.heal.symptom, orders: sent });
    }
    return { ok: true };
  },
}];
