// SIM-WORLD supervisors · KPI-FLOW-NOT-STOCK-GREENS (0.4.27 P0 · cell KPI-FLOW-NOT-STOCK-GREENS · HAND-03).
// Cell done-when (judge evidence: `eln sim run supervisors/KPI-FLOW-NOT-STOCK-GREENS --cell KPI-FLOW-NOT-STOCK-GREENS`):
//   a synthetic board of stock 16 green cells with ONE yellow→green transition in the hour reads
//   greens_per_hour = 1 on ALL THREE surfaces — the throughput controller snapshot (liveThroughputSnapshot),
//   the judge butler (butlerGreensLastHour — the SAME countGreenTransitions door), and the situation
//   board (writeSituation → situation.json greensPerH). Negative controls: one hour later the SAME board
//   reads 0 on all three surfaces (stock without flow), and a re-signed already-green cell never counts.
//
// Determinism: the board is staged through the REAL doors (addItem/setItem on a real store under a
// config-dir override), and every surface reads it at a fixed `now` injected by the scene. The staged
// transition happens at wall-clock time T_stage; the scene reads at now = T_stage + 30m (inside the
// window) and again at now = T_stage + 90m (outside). Stock never counts — only the transition does.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, setItem } from '../../../release-loop/checklist.js';
import { setBoard } from '../../../release-loop/current-board.js';
import { butlerGreensLastHour } from '../../../loop-agent/v3/kind-runners.js';
import { liveThroughputSnapshot } from '../../../loops/throughput-controller-live.js';
import { writeSituation } from '../../../kit/liaison/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'KPI-FLOW-NOT-STOCK-GREENS',
  title: 'greens_per_hour = yellow→green transitions in the checklist history — one number on all three surfaces (controller · butler · situation), never the green stock',
  async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
    const t_stage = Date.now();
    for (const seed of [ctx.seed, ctx.seed + 1, ctx.seed + 2, ctx.seed + 3, ctx.seed + 4]) {
      const root = mkdtempSync(join(tmpdir(), `kpi-flow-${seed}-`));
      setElanousConfigDir(root);
      try {
        // ── stage the synthetic board through the real doors: 16 green cells of stock, one yellow→green transition ──
        // 15 cells born green (stock that never transitioned), 1 cell staged yellow → green (the one flow).
        for (let i = 0; i < 15; i++) addItem('0.4.27', { id: `STOCK-${i}`, title: `green stock ${i}`, owner: 'OP' });
        addItem('0.4.27', { id: 'THE-ONE', title: 'the one that turns', owner: 'OP' });
        setItem('0.4.27', 'THE-ONE', { status: 'yellow' }, 'JUD');
        setItem('0.4.27', 'THE-ONE', { status: 'green' }, 'JUD'); // ← the ONE yellow→green transition, at T_stage
        // A red→green transition on a stock cell must not inflate the flow.
        setItem('0.4.27', 'STOCK-0', { status: 'red' }, 'JUD');
        setItem('0.4.27', 'STOCK-0', { status: 'green' }, 'JUD');
        // Pin the board pointer to the staged version so resolveCurrentVersion is deterministic.
        setBoard({ to: '0.4.27', by: 'HAND-03', cause: `KPI-FLOW-NOT-STOCK-GREENS scene staging (seed ${seed})`, ledgerRoot: root });

        const check = async (now: Date, want: number, label: string): Promise<void> => {
          // ① the controller surface — the real snapshot door, situationOnly, no repo required. The board
          // pointer is pinned to the staged version by setBoard, so resolveCurrentVersion cannot drift.
          const snap = await liveThroughputSnapshot({ stateRoot: join(root, 'state'), seatState: join(root, 'state') }, now, { situationOnly: true, panes: async () => [], handPool: async () => [] });
          assert.ok(snap.greensLastHour === want, `${label} ① controller: greensLastHour ${snap.greensLastHour} (want ${want})`);
          // ② the butler surface — butlerGreensLastHour reads the same board through the same real doors.
          const butler = butlerGreensLastHour('0.4.27', now.getTime());
          assert.equal(butler, want, `${label} ② butler: greensLastHour ${butler} (want ${want})`);
          // ③ the situation surface — writeSituation turns the same snapshot into situation.json greensPerH.
          const sit = writeSituation(join(root, 'state'), snap as Parameters<typeof writeSituation>[1]);
          assert.equal(sit?.greensPerH, want, `${label} ③ situation: greensPerH ${sit?.greensPerH} (want ${want})`);
        };

        // ①+②+③ at now = T_stage + 30m → all three surfaces read exactly 1 (stock 16 · transition 1).
        await check(new Date(t_stage + 30 * 60_000), 1, 'inside-window');
        // Negative control: one hour later the SAME board reads 0 on all three surfaces — stock is not flow.
        await check(new Date(t_stage + 90 * 60_000), 0, 'outside-window');
        // The butler door with no board at all (version null → 0) never invents flow.
        assert.equal(butlerGreensLastHour(null, t_stage + 30 * 60_000), 0, 'null version → 0');
      } finally {
        resetElanousConfigDir();
        rmSync(root, { recursive: true, force: true });
      }
      ctx.recorder.event('kpi-flow-not-stock-greens', { seed, stock: 16, transitions: 1, surfaces: 3 });
    }
    return { ok: true };
  },
}];

// The path to this scene's own module, for the pack registration and the expect shard (lowercase ids).
export const SCENE_MODULE = 'src/ux-sim/sim-world/supervisors/KPI-FLOW-NOT-STOCK-GREENS.ts';
