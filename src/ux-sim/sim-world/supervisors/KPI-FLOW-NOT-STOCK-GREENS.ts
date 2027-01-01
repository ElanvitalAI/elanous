// SIM-WORLD supervisors · KPI-FLOW-NOT-STOCK-GREENS (0.4.27 P0 · cell KPI-FLOW-NOT-STOCK-GREENS · HAND-03).
// Changes: tests only — the shared transition-count implementation already exists on main; this scene verifies its shipped readers.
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
import { Command } from 'commander';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileMemory } from '../../../judge-butler/memory.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, listChecklist, setItem } from '../../../release-loop/checklist.js';
import { setBoard } from '../../../release-loop/current-board.js';
import { loadDoctor, observe } from '../../../kit/bottleneck-doctor/live.js';
import { writeSituation } from '../../../kit/liaison/live.js';
import { butlerGreensLastHour, judgeButlerTickWith } from '../../../loop-agent/v3/kind-runners.js';
import { registerAgentCommands } from '../../../loop-agent/cli.js';
import { liveThroughputSnapshot, runThroughputLive, type TpRoots } from '../../../loops/throughput-controller-live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runShippedAgentList(root: string): Promise<unknown> {
  const previousState = process.env.ELANOUS_STATE_DIR;
  const previousExit = process.exitCode;
  const lines: string[] = [];
  const log = console.log;
  process.env.ELANOUS_STATE_DIR = root;
  process.exitCode = 0;
  console.log = (...args: unknown[]) => lines.push(args.map(String).join(' '));
  try {
    const program = new Command();
    registerAgentCommands(program.command('loop'));
    await program.parseAsync(['node', 'eln', 'loop', 'agent', 'list', '--json']);
    assert.equal(process.exitCode ?? 0, 0, 'eln loop agent list must exit 0');
    const output = lines.at(-1);
    if (output === undefined || output.trim() === '') throw new Error('eln loop agent list returned no JSON output');
    return JSON.parse(output);
  } finally {
    console.log = log;
    process.exitCode = previousExit;
    if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previousState;
  }
}

async function runShippedButlerTick(root: string, now: Date): Promise<number> {
  const memory = fileMemory(root);
  const view = { now, version: '0.4.27', cells: [], prFacts: new Map(), holds: [], blocks: [], hands: [], signDeadlineMs: null };
  const ports = {
    memory,
    sign() {}, readCell() { return null; }, freshFacts() { return new Map(); }, expireHolds() { return []; },
    post() { return null; }, answerHand() { return null; }, escalateHand() { return null; },
  };
  const io = {
    nowMs: () => now.getTime(), processStartMs: () => now.getTime(),
    early: () => ({ tick_wall_budget_sec: 60, tick_tail_reserve_sec: 1, tick_sign_min_sec: 1, tick_finish_reserve_sec: 1,
      tick_report_reserve_sec: 1, tick_setup_min_sec: 0, tick_collect_stage_min_sec: 0, tick_body_min_sec: 0,
      tick_other_reserve_sec: 0, collect_budget_sec: 1, collect_hard_budget_sec: 5, collect_carry_max_min: 60,
      brain_timeout_sec: 1, pr_meta_parallel: 1, elan_kpi_max_age_min: 60 }),
    compiled: () => null, lock: () => ({ held: false, release() {} }),
    liveContext: () => ({ view, ports, inbox: null, store: null, stateRoot: root, close() {} }),
    cards: () => undefined, voiceLlm: () => null, phaseBegin: () => null, recovery: () => null,
    smart: async () => null, inboxPass: async () => null, beat() {}, liveWaitCells: async () => null,
    journalRollup: async () => {}, l0: () => 'OP',
  } as never;
  const result = await judgeButlerTickWith(io)({ stateRoot: root });
  const report = result.summary as { kpi?: { greensLastHour?: number } };
  assert.equal(report.kpi?.greensLastHour, butlerGreensLastHour('0.4.27', now.getTime()),
    `judge-butler tick KPI expected ${butlerGreensLastHour('0.4.27', now.getTime())}, observed ${report.kpi?.greensLastHour}`);
  return report.kpi?.greensLastHour ?? -1;
}

async function runDoctorMeasurement(root: string, now: Date, want: number): Promise<void> {
  const facts = await observe(root, now.getTime(), loadDoctor(), {
    idle: async () => null, greenOutsideQueue: async () => 0, jobKindZeroSuccess: async () => [],
    env: { NODE_ENV: 'test' }, followUps: false,
  });
  assert.equal(facts.metrics.greens_per_hour, want,
    `bottleneck-doctor greens_per_hour expected ${want}, observed ${facts.metrics.greens_per_hour}`);
}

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
        // Seed 15 green stock cells via red, without yellow→green transitions; one more supplies the flow.
        for (let i = 0; i < 15; i++) {
          const id = `STOCK-${i}`;
          addItem('0.4.27', { id, title: `green stock ${i}`, owner: 'OP' });
          setItem('0.4.27', id, { status: 'red' }, 'JUD');
          setItem('0.4.27', id, { status: 'green' }, 'JUD');
        }
        addItem('0.4.27', { id: 'THE-ONE', title: 'the one that turns', owner: 'OP' });
        setItem('0.4.27', 'THE-ONE', { status: 'yellow' }, 'JUD');
        setItem('0.4.27', 'THE-ONE', { status: 'green' }, 'JUD'); // ← the ONE yellow→green transition, at T_stage
        // Re-signing an already-green cell must not add a yellow→green transition.
        setItem('0.4.27', 'THE-ONE', { status: 'green' }, 'JUD');
        // A red→green transition on a stock cell must not inflate the flow.
        setItem('0.4.27', 'STOCK-0', { status: 'red' }, 'JUD');
        setItem('0.4.27', 'STOCK-0', { status: 'green' }, 'JUD');
        assert.equal(listChecklist('0.4.27').items.filter(item => item.status === 'green').length, 16, 'staged green stock');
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

          // ④ the shipped `eln loop agent list` reader must expose the same KPI after the real butler tick writes its report.
          await runShippedButlerTick(root, now);
          const listing = await runShippedAgentList(root) as { agents?: readonly { id: string; kpis?: readonly { name: string; value: number | null }[] }[] };
          const butlerRow = listing.agents?.find(agent => agent.id === 'judge-butler');
          const listedKpi = butlerRow?.kpis?.find(kpi => kpi.name === 'greens_per_hour')?.value;
          assert.equal(listedKpi, want, `${label} ④ agent list: greens_per_hour expected ${want}, observed ${listedKpi}`);

          // ⑤ bottleneck-doctor consumes the throughput controller's shipped measurement, not a staged answer.
          await runThroughputLive({ stateRoot: root, seatState: join(root, 'state') } satisfies TpRoots, now, 'live', {
            situationOnly: true, panes: async () => [], handPool: async () => [],
            actuators: { card: () => 'simulated-delivery', sentKeys: () => new Set<string>(), record: () => {} },
          });
          await runDoctorMeasurement(root, now, want);
        };

        // ①+②+③+④+⑤ at now = T_stage + 30m → all five readers report exactly 1 (stock 16 · transition 1).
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
