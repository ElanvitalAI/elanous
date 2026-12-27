// Unknown overload without measured contributors must search, not invent an owner order.
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { groupLoadCauses, loadMandate } from '../../../kit/op-mandate/index.js';
import { readTicks, runCeoTick, tuisFromPanes } from '../../../kit/op-mandate/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56909-PROOF',
  title: 'Healthy busy hands do not receive invented overload orders',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'healthy-hands');
    const mandate = loadMandate();
    const files = [...(mandate.inputs.guardian_diagnosis?.files ?? []), ...Object.values(mandate.inputs.elan_reports?.elans ?? {}).map(f => join('loop-agents', f))];
    const hands = [{ seat: 'HAND-01', pid: 101 }, { seat: 'HAND-02', pid: 102 }, { seat: 'HAND-03', pid: 103 }];
    const procs = hands.map(({ pid }) => ({ pid, ppid: 1, pcpu: 250, cmd: 'bun bin/elanous.mjs' }));
    const posts: string[][] = [];
    for (let tick = 0; tick < 3; tick++) {
      const nowMs = Date.UTC(2026, 11, 12, 0, tick * 30);
      for (const file of files) {
        const path = join(root, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, '{}');
        utimesSync(path, new Date(nowMs), new Date(nowMs));
      }
      const panes = hands.map(hand => ({ ...hand, kind: 'eln', stalled: false, status: { state: 'WORKING' }, lastEventAtMs: nowMs }));
      const row = await runCeoTick({ root, nowMs, version: '0.4.29', mandate,
        ports: { fedKpi: () => ({ landedPerHour: 50, aux: { greens: 10 } }), loadPerCpu: () => 2.4,
          hqCauses: () => groupLoadCauses(mandate.hq_overload, procs, [], tuisFromPanes(panes, nowMs)), openCells: () => [] },
        door: argv => { posts.push([...argv]); return { rc: 0, out: '#1' }; },
      });
      if (row.heal?.key !== 'hq-overload:unobserved' || row.heal.orders !== undefined || row.heal.search !== 'cause-search:hq-overload')
        return simWorldFailure(`C1: tick ${tick} expected cause search without owner orders, got ${JSON.stringify(row.heal)}`, 'C1 unexpected overload order');
    }
    if (readTicks(root, mandate).length !== 3) return simWorldFailure('C1: expected three persisted ticks', 'C1 tick count');
    if (posts.some(p => p.includes('GUARDIAN'))) return simWorldFailure('C1: unexpected GUARDIAN order', 'C1 guardian order');
    ctx.recorder.event('healthy-hands-verified', { ticks: 3 });
    return { ok: true };
  },
}];
