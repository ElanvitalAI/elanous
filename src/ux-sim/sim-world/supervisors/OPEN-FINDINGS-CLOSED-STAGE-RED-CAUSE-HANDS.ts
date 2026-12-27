// STAGE-RED-CAUSE-HANDS — Name hands shortfall causes with numbers and clear hands from the next two CEO ticks
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCeoTick } from '../../../kit/op-mandate/live.js';
import { stageCapacityTick } from '../../../kit/stage-capacity/live.js';
import { agentHome } from '../../../loop-agent/memory.js';
import type { SimWorldScenario } from '../types.js';
import { recoverHandsForCause } from '../../../kit/stage-capacity/causes.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OPEN-FINDINGS-CLOSED-STAGE-RED-CAUSE-HANDS',
    title: 'Name hands shortfall causes with numbers and clear hands from the next two CEO ticks',
    async run(ctx) {
      const root = ctx.universeRoot;
      const t0 = Date.parse('2026-12-25T01:00:00Z');
      const at = (tick: number) => t0 + tick * 15 * 60_000;
      const writeJsonl = (rel: string, rows: object[]) => {
        const p = join(root, rel);
        mkdirSync(join(p, '..'), { recursive: true });
        writeFileSync(p, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
      };
      const writeJson = (rel: string, value: unknown) => {
        const p = join(root, rel);
        mkdirSync(join(p, '..'), { recursive: true });
        writeFileSync(p, JSON.stringify(value));
      };

      const seedThroughputLedgers = (nowMs: number) => {
        const ts = new Date(nowMs - 60_000).toISOString();
        const prs = Array.from({ length: 10 }, (_, i) => i + 1);
        writeJsonl('land-graph/train.jsonl', [
          { at: ts, event: 'train.take', prs },
          ...prs.map(pr => ({ at: ts, event: 'train.landed', pr })),
        ]);
        writeJsonl('stage-ledger/review.jsonl', prs.map(pr => ({
          at: ts, subject: `${pr}@head`,
          meta: { state: 'result', reviewed: true, verdict: 'pass', disposition: 'clear' },
        })));
        writeJsonl('gate-desk/events.jsonl', Array.from({ length: 132 }, (_, i) => [
          { at: ts, kind: 'pregate-light', by: 'HAND-01', key: `k-${i}`, ev: 'submitted' },
          { at: ts, kind: 'pregate-light', by: 'HAND-01', key: `k-${i}`, ev: 'done', rc: 0 },
        ]).flat());
      };

      const writeHands = (nowMs: number, facet: { working: number; idle: number; stalled: number }, seats: object[] = []) => {
        const ts = new Date(nowMs - 60_000).toISOString();
        writeJson(join('loop-agents', 'dsp', 'working-hands.json'), {
          at: ts,
          rosterReady: 2251,
          facet: { ...facet, ready: 2251 },
        });
        writeJson('fed-state/snapshots/latest.json', {
          at: ts,
          totals: { hands: { working: facet.working, idle: facet.idle, stalled: facet.stalled, noPane: 0 } },
          seats,
        });
        writeJson('fed-state/snapshots/situation.json', { at: ts, readyCells: 2251 });
      };

      // E1: missing/damaged input refuses with a reason and leaves all twelve stopped hands unchanged.
      const refusedInput = await recoverHandsForCause(join(root, 'missing-input'), at(0), null, { available: false, reason: 'fed snapshot missing' });
      if (refusedInput.stopped.length !== 12 || !refusedInput.log[0]?.startsWith('refused:')) {
        return { ok: false, reason: 'missing hand input was not refused without mutation', diff: JSON.stringify(refusedInput) };
      }

      // Check 1: Idle-seat fallback populates aux.idle_with_work_seats from fed-state snapshot when DoctorBase omits it.
      const idleRoot = join(root, 'idle-fallback');
      const idleTs = new Date(t0 - 60_000).toISOString();
      mkdirSync(join(idleRoot, 'fed-state/snapshots'), { recursive: true });
      mkdirSync(agentHome(idleRoot, 'dsp'), { recursive: true });
      writeFileSync(join(agentHome(idleRoot, 'dsp'), 'working-hands.json'), JSON.stringify({
        at: idleTs, rosterReady: 2251, facet: { working: 22, idle: 2, stalled: 0, ready: 2251 },
      }));
      writeFileSync(join(idleRoot, 'fed-state/snapshots/latest.json'), JSON.stringify({
        at: idleTs,
        totals: { hands: { working: 22, idle: 2, stalled: 0, noPane: 0 } },
        seats: [{ seat: 'HAND-A', hand: { state: 'idle' }, since: idleTs }, { seat: 'HAND-B', hand: { state: 'idle' }, since: idleTs }],
      }));
      const idleTable = stageCapacityTick(idleRoot, t0, 34, { idleWithWork: 2, pregateWaiting: 0, pregateRoom: 4, landsPerHour: 10, trainQueue: 0 });
      const idleHandsRow = idleTable.stages.find(s => s.id === 'hands')!;
      if (JSON.stringify(idleTable.aux.idle_with_work_seats) !== '["HAND-A","HAND-B"]' || idleHandsRow.causes?.top[0]?.id !== 'hands-idle') {
        return { ok: false, diff: `idle fallback mismatch: ${JSON.stringify({ seats: idleTable.aux.idle_with_work_seats, causes: idleHandsRow.causes })}` };
      }

      // Check 2: Incident shape (working 22 < 34, stalled 12, waiting 2251 >= 68) names the cause with numbers & routes to RUN-DOCTOR.
      const closedOutput = (nowMs: number) => {
        const ts = new Date(nowMs - 60_000).toISOString();
        return { pulls: () => [], closed: () => Array.from({ length: 10 }, () => ({ closed_at: ts, merged_at: ts })), git: () => null };
      };
      seedThroughputLedgers(at(0));
      writeHands(at(0), { working: 22, idle: 0, stalled: 12 });
      const posts: string[][] = [];
      const table0 = stageCapacityTick(root, at(0), 34, { idleWithWork: 0, pregateWaiting: 0, pregateRoom: 4, landsPerHour: 10, trainQueue: 0, output: closedOutput(at(0)) });
      const hands0 = table0.stages.find(s => s.id === 'hands')!;
      const ceo0 = await runCeoTick({
        root, nowMs: at(0), version: '0.4.28',
        door: argv => { posts.push([...argv]); return { rc: 0, out: '#1' }; },
        ports: { fedKpi: () => ({ landedPerHour: 10 }), loadPerCpu: () => 0.5 },
      });
      const dev0 = ceo0.deviations.find(d => d.key === 'stage-red:hands');

      // Run the shipped hand-tab-health body; the simulated pane state is the observation.
      const recovered = await recoverHandsForCause(join(root, 'hand-tab'), at(0));
      const observedHands = { working: 34 - recovered.stopped.length, idle: 0, stalled: recovered.stopped.length };
      ctx.recorder.event('hand-tab-repair', recovered);
      seedThroughputLedgers(at(1));
      writeHands(at(1), observedHands);
      const table1 = stageCapacityTick(root, at(1), 34, { idleWithWork: 0, pregateWaiting: 0, pregateRoom: 4, landsPerHour: 10, trainQueue: 0, output: closedOutput(at(1)) });
      const ceo1 = await runCeoTick({
        root, nowMs: at(1), version: '0.4.28',
        door: argv => { posts.push([...argv]); return { rc: 0, out: '#2' }; },
        ports: { fedKpi: () => ({ landedPerHour: 10 }), loadPerCpu: () => 0.5 },
      });

      seedThroughputLedgers(at(2));
      writeHands(at(2), observedHands);
      const table2 = stageCapacityTick(root, at(2), 34, { idleWithWork: 0, pregateWaiting: 0, pregateRoom: 4, landsPerHour: 10, trainQueue: 0, output: closedOutput(at(2)) });
      const ceo2 = await runCeoTick({
        root, nowMs: at(2), version: '0.4.28',
        door: argv => { posts.push([...argv]); return { rc: 0, out: '#3' }; },
        ports: { fedKpi: () => ({ landedPerHour: 10 }), loadPerCpu: () => 0.5 },
      });

      const actual = {
        stoppedAfterRepair: recovered.stopped,
        tick0: {
          value: hands0.value,
          target: hands0.target,
          queue: hands0.queue,
          queueNeed: hands0.queueNeed,
          red: hands0.red,
          owner: hands0.owner,
          causeId: hands0.causes?.top[0]?.id ?? null,
          causeN: hands0.causes?.top[0]?.n ?? null,
          causeOwner: hands0.causes?.top[0]?.owner ?? null,
          hasUnknown: hands0.why.includes('까닭 모름'),
          ceoOwner: dev0?.owner ?? null,
        },
        tick1HasHands: ceo1.deviations.some(d => d.key === 'stage-red:hands') || (table1.stages.find(s => s.id === 'hands')?.red ?? null) !== false,
        tick2HasHands: ceo2.deviations.some(d => d.key === 'stage-red:hands') || (table2.stages.find(s => s.id === 'hands')?.red ?? null) !== false,
      };
      const expected = {
        stoppedAfterRepair: [],
        tick0: {
          value: 22,
          target: 34,
          queue: 2251,
          queueNeed: 68,
          red: true,
          owner: 'RUN-DOCTOR',
          causeId: 'hands-stalled',
          causeN: 12,
          causeOwner: 'RUN-DOCTOR',
          hasUnknown: false,
          ceoOwner: 'RUN-DOCTOR',
        },
        tick1HasHands: false,
        tick2HasHands: false,
      };
      ctx.recorder.event('stage-red-cause-hands', { actual, expected });
      return JSON.stringify(actual) === JSON.stringify(expected)
        ? { ok: true }
        : { ok: false, reason: 'hands cause not named or hands still listed on CEO ticks', diff: JSON.stringify({ actual, expected }) };
    },
  },
];
