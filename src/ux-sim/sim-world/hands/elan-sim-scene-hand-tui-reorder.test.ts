import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { groupLoadCauses, loadMandate } from '../../../kit/op-mandate/index.js';
import { readTicks, runCeoTick, tuisFromPanes } from '../../../kit/op-mandate/live.js';

test('healthy high-CPU hands generate no cleanup orders across three overloaded CEO ticks without SSH', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hand-tui-reorder-'));
  try {
    const mandate = loadMandate();
    const files = [
      ...(mandate.inputs.guardian_diagnosis?.files ?? []),
      ...Object.values(mandate.inputs.elan_reports?.elans ?? {}).map(file => join('loop-agents', file)),
    ];
    const hands = [
      { seat: 'HAND-01', pid: 101 },
      { seat: 'HAND-02', pid: 102 },
      { seat: 'HAND-03', pid: 103 },
    ];
    const procs = hands.map(({ pid }) => ({ pid, ppid: 1, pcpu: 250, cmd: 'bun bin/elanous.mjs' }));
    for (let tick = 0; tick < 3; tick++) {
      const nowMs = Date.UTC(2026, 11, 12, 0, tick * 30);
      for (const file of files) {
        const path = join(root, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, '{}');
        utimesSync(path, new Date(nowMs), new Date(nowMs));
      }
      const panes = hands.map(hand => ({
        ...hand, kind: 'eln', stalled: false, status: { state: 'WORKING' }, lastEventAtMs: nowMs,
      }));
      const row = await runCeoTick({
        root, nowMs, version: '0.4.13', mandate,
        ports: {
          fedKpi: () => ({ landedPerHour: 50, aux: { greens: 10 } }),
          loadPerCpu: () => 2.4,
          hqCauses: () => groupLoadCauses(mandate.hq_overload, procs, [], tuisFromPanes(panes, nowMs)),
          openCells: () => [],
        },
        door: () => ({ rc: 0, out: '#1' }),
      });
      expect(row.heal?.key).toBe('hq-overload:unobserved');
      expect(row.heal?.orders).toBeUndefined(); // no order to a hand owner: the tick only searches for the cause
    }
    expect(readTicks(root, mandate)).toHaveLength(3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
