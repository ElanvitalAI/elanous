import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { KIND_RUNNERS, runAgentBody, scaleOutDispatchWith } from '../../../loop-agent/v3/kind-runners.js';
import { judgeQueueItems, openScaleDispatch, scaleDispatchAndExecute, scaleLine } from '../../../loop-agent/v3/scale-dispatch.js';
import { runScalePass, type ScaleHandOff } from '../../../loop-agent/v3/scale-outside.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { butlerAgent } from '../supervisors/judge-scale-out.js';
import type { SimWorldScenario } from '../types.js';

/** 출처: 12-23 09:34–09:44 KST — the judge had reported, but its tick stayed open while four evidence runs on other hosts finished, and no
 *  new tick could start. Here the judge's shipped graph walks to its end while the runs it asked for are still going. */
export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'JUDGE-SCALE-OUTSIDE-TICK', title: 'A judge tick ends while the evidence runs that it asked for are still going',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'scale-outside'), agent = butlerAgent(), home = join(root, 'loop-agents', agent.id);
    mkdirSync(home, { recursive: true });
    let queue = Array.from({ length: 2 + ctx.seed % 3 }, (_, i) => ({ cell: `CELL-${i}`, reason: 'signable', since: '2026-12-22T23:30:00.000Z' }));
    const total = queue.length, waiting = (next: typeof queue): void => { queue = next; writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ queue })); };
    waiting(queue);
    const registry = new WorkerRegistryStore(join(root, 'registry.sqlite'));
    let release = (): void => {}, ran = 0, peak = 0;
    const held = new Promise<void>(resolve => { release = resolve; });
    let dies = false, die = (): void => {};
    // Readiness reads what a dispatch leaves behind. The shipped openScaleDispatch writes it here too: the scene writes none of it.
    const pass = () => runScalePass(home, async () => {
      const end = openScaleDispatch(home, Date.now());
      if (dies) { await new Promise<void>(resolve => { die = resolve; }); throw new Error('the pass lost its host'); }
      peak++;
      const nowMs = Date.now();
      const r = await scaleDispatchAndExecute({ agent, registry, nowMs, incoming: () => judgeQueueItems({ queue }, nowMs, 120_000),
        hosts: () => [{ name: 'sim-host-a', healthy: true, freeSlots: 4 }], budgetGate: { authorize: () => ({ ok: true }) }, supplyLanes: () => null, kindCaps: () => ({}), postCard: () => {},
        runner: { run: async () => { ran++; await held; return { ok: true, exitCode: 0, summary: 'evidence run ended' }; } }, signSink: { signerId: agent.address, sign: () => {} } });
      end({ ...r.status, leased: r.leased, executed: r.executed.length });
      return { leased: r.leased, line: scaleLine(r.status) };
    });
    const passes: ReturnType<typeof pass>[] = [];
    // The process of a pass takes a while to come up: with `slow` the start is only noted.
    let slow = true, starts = 0;
    const start = (): void => { starts++; if (!slow) passes.push(pass()); };
    const tick = async () => {
      const walk = await Promise.race([runAgentBody({ agentId: agent.id, stateRoot: root, nowMs: Date.now(), body: agent.body, runners: {
        ...Object.fromEntries(Object.keys(KIND_RUNNERS).map(kind => [kind, async () => ({ summary: null, text: 'not under test' })])),
        'loop-scale-out.ready': KIND_RUNNERS['loop-scale-out.ready']!,
        'loop-scale-out.dispatch': scaleOutDispatchWith(start),
      } }), new Promise<null>(resolve => { setTimeout(() => resolve(null), 5_000); })]);
      const node = walk?.runs.find(r => r.kind === 'loop-scale-out.dispatch');
      return walk && { failed: walk.failed?.message ?? null, summary: node?.summary as ScaleHandOff | undefined, acted: node?.acted, text: node?.text ?? '' };
    };
    try {
      const first = await tick(), early = await tick();
      if (early?.summary?.started !== false || !early.text.includes('coming up') || starts !== 1) return { ok: false, diff: `a pass that is coming up was started again: ${starts} ${JSON.stringify(early)}` };
      slow = false; passes.push(pass());
      for (let i = 0; i < 200 && ran < total; i++) await new Promise(resolve => setTimeout(resolve, 10));
      ctx.recorder.event('judge.scale.handoff', { first, running: ran });
      if (!first || first.failed || !first.summary?.started || first.acted !== false) return { ok: false, diff: `the tick did not end with a started pass: ${JSON.stringify(first)}` };
      if (ran !== total) return { ok: false, diff: `${ran} of ${total} runs are going after the tick` };

      // The next tick finds the pass still working: it starts no second one and says which process works, for how long.
      const second = await tick(), other = await pass();
      if (second?.summary?.started !== false || second.summary.running?.pid !== process.pid || !second.text.includes('still running') || passes.length !== 1) return { ok: false, diff: `a second pass was started: ${JSON.stringify(second)}` };
      if (!('skipped' in other) || peak !== 1) return { ok: false, diff: `two passes ran at once: ${peak} ${JSON.stringify(other)}` };

      // The queue is empty before the runs end. The next tick still tells what they did, once, although it has nothing left to start.
      waiting([]); release(); await Promise.all(passes);
      const told = async () => { const t = await tick(); await Promise.all(passes); return t; };
      const third = await told(), again = await told();
      ctx.recorder.event('judge.scale.after', { third, again });
      if (third?.acted !== true || third.summary?.last?.leased !== total) return { ok: false, diff: `the finished runs are not told as this tick's act: ${JSON.stringify(third)}` };
      if (!again || again.failed || again.acted) return { ok: false, diff: `one act is told by two ticks: ${JSON.stringify(again)}` };

      // A pass that found nothing to lease is told once too, and it starts no other pass.
      await pass();
      const before = starts, empty = await told(), quiet = await told();
      ctx.recorder.event('judge.scale.empty', { empty, quiet });
      if (empty?.summary?.last?.leased !== 0 || empty.acted || !empty.text.includes('leased 0')) return { ok: false, diff: `a pass that leased nothing is not told: ${JSON.stringify(empty)}` };
      if (quiet?.summary || starts !== before) return { ok: false, diff: `a pass that leased nothing is told twice or started another one: ${starts - before} ${JSON.stringify(quiet)}` };

      // A pass that dies is told once, and the next tick starts one for the work it left.
      waiting([{ cell: 'CELL-LATE', reason: 'signable', since: '2026-12-22T23:30:00.000Z' }]); dies = true;
      const fourth = await tick(); dies = false; die(); await Promise.all(passes);
      const fifth = await told(), sixth = await told();
      ctx.recorder.event('judge.scale.died', { fourth, fifth, sixth });
      if (!fourth?.summary?.started || !fifth?.summary?.started || !fifth.text.includes('the pass lost its host')) return { ok: false, diff: `a pass that failed is not told, or it blocks the next one: ${JSON.stringify({ fourth, fifth })}` };
      if (sixth?.text.includes('lost its host') || sixth?.summary?.last?.leased !== 1) return { ok: false, diff: `a pass that failed is told twice, or its work was not taken up: ${JSON.stringify(sixth)}` };
      return { ok: true };
    } finally { release(); die(); await Promise.allSettled(passes); registry.close(); }
  },
}];
