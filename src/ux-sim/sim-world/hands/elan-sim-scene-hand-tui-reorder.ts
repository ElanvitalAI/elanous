import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { groupLoadCauses, loadMandate } from '../../../kit/op-mandate/index.js';
import { readTicks, runCeoTick, tuisFromPanes } from '../../../kit/op-mandate/live.js';
import type { SimWorldScenario } from '../types.js';

const SSH_CELL = 'HQ-REMOTE-HANDS-403-SSH-FALLBACK';
const fail = (diff: string) => ({ ok: false as const, diff });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-SCENE-HAND-TUI-REORDER',
  title: 'Hand TUI orders require stop evidence',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'hand-tui-reorder');
    const mandate = loadMandate();
    const reportFiles = [
      ...(mandate.inputs.guardian_diagnosis?.files ?? []),
      ...Object.values(mandate.inputs.elan_reports?.elans ?? {}).map(file => join('loop-agents', file)),
    ];
    const hands = [
      { seat: 'HAND-01', pid: 101, kind: 'eln' },
      { seat: 'HAND-02', pid: 102, kind: 'eln' },
      { seat: 'HAND-03', pid: 103, kind: 'eln' },
    ];
    const procs = [
      ...hands.map(({ pid }) => ({ pid, ppid: 1, pcpu: 250, cmd: 'bun bin/elanous.mjs' })),
      // Failed remote door requests fall back to an SSH session running the CLI.
      { pid: 201, ppid: 1, pcpu: 0, cmd: 'sshd-session: sim [postauth]' },
      { pid: 202, ppid: 201, pcpu: 120, cmd: 'bun bin/elanous.mjs work hq-tool seat-mail-rest' },
    ];
    const sent: (readonly string[])[] = [];
    const start = Date.UTC(2026, 11, 12);

    // Three healthy ticks, one stalled hand, then one repeat of the stalled observation.
    for (const [tick, stopped] of [false, false, false, true, true].entries()) {
      ctx.recorder.step(`tick-${tick + 1}-${stopped ? 'stalled' : 'alive'}`);
      const nowMs = start + tick * 30 * 60_000;
      for (const file of reportFiles) {
        const path = join(root, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, '{}');
        utimesSync(path, new Date(nowMs), new Date(nowMs));
      }
      const panes = hands.map(hand => {
        const stalled = stopped && hand.pid === 103;
        return {
          ...hand, stalled, status: { state: stalled ? 'IDLE' : 'WORKING' },
          lastEventAtMs: stalled ? nowMs - 30 * 60_000 : nowMs,
        };
      });
      const causes = groupLoadCauses(mandate.hq_overload, procs, [], tuisFromPanes(panes, nowMs));
      const evidence = causes.find(cause => cause.cause === 'hand-tuis')?.count;
      const expectedEvidence = stopped ? 1 : 0;
      if (evidence !== expectedEvidence) return fail(`Tick ${tick + 1}: expected ${expectedEvidence} hands with stop evidence, got ${evidence}`);

      const row = await runCeoTick({
        root, nowMs, version: '0.4.13', mandate,
        ports: {
          fedKpi: () => ({ landedPerHour: 50, aux: { greens: 10 } }),
          loadPerCpu: () => 2.4,
          hqCauses: () => causes,
          openCells: ids => ids.filter(id => id === SSH_CELL),
        },
        door: argv => {
          sent.push([...argv]);
          const reply = { rc: 0, out: '#1' };
          ctx.recorder.seam('op-mandate.door', { argv }, reply);
          return reply;
        },
      });

      const expectedTotal = stopped ? 1 : 0;
      const expectedCause = stopped ? 'hq-overload:hand-tuis' : 'hq-overload:ssh-fallback';
      if (sent.length !== expectedTotal) return fail(`Tick ${tick + 1}: expected ${expectedTotal} orders total, got ${sent.length}`);
      if (row.heal?.key !== expectedCause) return fail(`Tick ${tick + 1}: expected ${expectedCause}, got ${row.heal?.key}`);
      const sshOrder = row.heal.orders?.find(order => order.cause === 'ssh-fallback');
      if (sshOrder?.held !== `open-cell:${SSH_CELL}`) return fail('Expected SSH fallback to be held by its open cell');
      if (stopped) {
        const order = row.heal.orders?.find(order => order.cause === 'hand-tuis');
        if (order?.owner !== 'RUN-DOCTOR' || !order.order.includes('HAND-03(103 stalled)')) {
          return fail('Expected a RUN-DOCTOR order naming the stalled HAND-03 session');
        }
        if (tick === 3 && order.msgId !== 1) return fail('Expected the first hand order to record the door receipt');
        if (tick === 4 && order.held !== 'cooldown') return fail('Expected cooldown to hold the repeat hand order');
      }
      ctx.recorder.event('hand-tui.order-observation', { tick: tick + 1, evidence, ordersSent: sent.length, cause: row.heal.key });
    }

    if (readTicks(root, mandate).length !== 5) return fail('Expected five persisted CEO ticks');
    return { ok: true };
  },
}];
