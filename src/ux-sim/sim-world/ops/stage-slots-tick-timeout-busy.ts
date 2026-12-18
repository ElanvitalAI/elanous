// STAGE-SLOTS-TICK-TIMEOUT-BUSY — A stale guardian snapshot never makes pregate unlimited · desk busy is no test conflict ·
// one stage-slots tick reads each ledger once (the 12-15 tick ran past its 240 s node budget parsing stage-signals 3–4×).
// Done-when (observable): ① stageSlotsOrBound answers a number for stale / future / absent snapshots (lastGoodCap · floor · start)
// ② recordTestStageSignal writes a desk `busy` as `desk-busy` · a `host-overload` desk event is a host STATE (the room read writes it
//    every pass) — never a test loss (GUARDIAN-SLOT-STALE-GH-BUDGET · 12-18 one hot host pinned the test cap at the floor)
// ③ inside withTickReads N signal reads ⊕ M signal writes parse the stage-signals ledger once.
// Real code under test against files in ctx.universeRoot · compared against literals.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { SimWorldScenario } from '../types.js';

const MIN = 60_000;
const NOW = Date.parse('2026-12-15T09:20:00.000Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'STAGE-SLOTS-TICK-TIMEOUT-BUSY',
    title: "A stale guardian snapshot never makes pregate unlimited · desk busy is no test conflict · stage-slots tick p95 under 240s",
    async run(ctx) {
      const si = await import('../../../kit/stage-slots/index.js');
      const sl = await import('../../../kit/stage-slots/live.js');
      const gd = await import('../../../kit/gate-desk/index.js');
      const gl = await import('../../../kit/gate-desk/live.js');

      // ① stale / future / absent snapshot → a bounded cap (never null = unlimited)
      const bound = { floor: 2, start: 4, ceiling: 16 };
      const snap = (atMs: number, test: Record<string, unknown>) => ({ at: new Date(atMs).toISOString(), stages: { test } });
      const stale = si.stageSlotsOrBound(snap(NOW - 20 * MIN, { cap: 9, lastGoodCap: 7, hostOrder: ['vm1'] }), 'test', NOW, 10, bound);
      const staleNoGood = si.stageSlotsOrBound(snap(NOW - 20 * MIN, { cap: 9 }), 'test', NOW, 10, bound);
      const absent = si.stageSlotsOrBound(null, 'test', NOW, 10, bound);
      // the ceiling was lowered after the last fresh tick: a stale snapshot's old, higher lastGoodCap never passes it
      const staleOverCeiling = si.stageSlotsOrBound(snap(NOW - 20 * MIN, { cap: 30, lastGoodCap: 30 }), 'test', NOW, 10, bound);

      // ② desk busy vs host overload through the real desk store ⊕ signal writer
      const root = join(ctx.universeRoot, 'state');
      mkdirSync(root, { recursive: true });
      const kinds = gd.parseJobKinds((await import('node:fs')).readFileSync(join(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
      const desk = gl.deskRoot(root);
      mkdirSync(desk, { recursive: true });
      const store = gd.fileDeskStore(desk, () => NOW - 5 * MIN);
      gd.submit(store, kinds, { kind: 'pregate-light', by: 'HAND-1', params: { pr: '101', head: '1'.repeat(40) } }, NOW - 4 * MIN);
      const disp = gd.dispatchOnce(store, kinds, {
        nowMs: NOW - 3 * MIN, runnerHost: 'hq0', alive: () => true, kill: () => {}, launch: () => 4242,
        room: (lane) => (lane === 'pregate' ? [{ host: 'vm1', free: 1 }] : []),
      });
      const key = disp.launched[0]?.key ?? 'pregate-light-missing';
      const evPath = join(desk, 'events.jsonl');
      const { appendFileSync } = await import('node:fs');
      appendFileSync(evPath, `${JSON.stringify({ ev: 'busy', key, host: 'vm1', why: 'busy', at: new Date(NOW - 2 * MIN).toISOString() })}\n`);
      appendFileSync(evPath, `${JSON.stringify({ ev: 'host-overload', host: 'vm2', lane: 'pregate', at: new Date(NOW - 2 * MIN).toISOString() })}\n`);
      mkdirSync((await import('node:path')).dirname(sl.stageSignalsPath(root)), { recursive: true });
      writeFileSync(sl.stageSignalsPath(root), '');
      gl.recordTestStageSignal(store, disp, root, NOW, 2);
      const rows = si.stageSignals(sl.readStageSignals(sl.stageSignalsPath(root)), 'test');
      const refused = (rows.at(-1) as { refused?: Record<string, number> } | undefined)?.refused ?? null;

      // ③ one tick: 3 signal reads ⊕ 2 signal writes → the ledger is parsed once
      const sigPath = join(root, 'tick-signals.jsonl');
      writeFileSync(sigPath, `${JSON.stringify({ stage: 'test', at: NOW - MIN })}\n`);
      const tick = sl.withTickReads(() => {
        sl.readStageSignals(sigPath); sl.readStageSignals(sigPath);
        sl.recordStageSignal({ stage: 'test', at: NOW }, { path: sigPath, keepRows: 100 });
        sl.recordStageSignal({ stage: 'test', at: NOW + 1 }, { path: sigPath, keepRows: 100 });
        return sl.readStageSignals(sigPath).length;
      });

      const observed = {
        stale: { cap: stale.cap, why: stale.why },
        staleNoGood: staleNoGood.cap,
        absent: absent.cap,
        staleOverCeiling: staleOverCeiling.cap,
        refused,
        tickRows: tick.value,
        signalParses: tick.reads['stage-signals'] ?? 0,
      };
      const expected = {
        stale: { cap: 7, why: 'snapshot stale 20 min · lastGoodCap 7' },
        staleNoGood: 2,
        absent: 4,
        staleOverCeiling: 16,
        refused: { 'desk-busy': 1 },
        tickRows: 3,
        signalParses: 1,
      };
      ctx.recorder.event('stage-slots.tick-timeout-busy', observed);
      if (!isDeepStrictEqual(observed, expected)) {
        return { ok: false, diff: `expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}` };
      }
      return { ok: true };
    },
  },
];
