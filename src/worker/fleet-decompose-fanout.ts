import type { InProcessHandler } from '../graph-runner/in-process-registry.js';
import { newLaneMemo, planLanes, runLane, type DecomposeLane, type LaneResult } from './fleet-decompose.js';
import { decideMapReduce, loadMapReducePolicy, reduceRows, runMapReduceMap } from './map-reduce.js';
import { goalOf, planOf, resultOf, type FleetDecomposePorts } from './fleet-decompose-context.js';

export function createDecomposeFanOutHandler(ports: FleetDecomposePorts): InProcessHandler {
  const policy = ports.policy;
  const memo = newLaneMemo();
  let lanesRun: LaneResult[] = [];

  return async (ctx) => {
    const goal = goalOf(ctx);
    const plan = planOf(ctx)!;
    const order = (resultOf(ctx.outputs['verify-plan'])?.order as string[] | undefined) ?? plan.subcells.map((s) => s.id);
    const lanes = planLanes(plan, order, ports.radiusOf);
    const byLane = new Map(lanes.map((l) => [l.lane, l]));
    const subs = new Map(plan.subcells.map((s) => [s.id, s]));
    lanesRun = [];
    const runOneLane = async (lane: DecomposeLane, signal?: AbortSignal): Promise<LaneResult> => {
      const r = await runLane(lane, subs, policy.fanOut.subcellAttempts, (sub, a) => ports.runSubCell(sub, a, goal, plan), { memo, infraRetries: policy.fanOut.infraRetries, infraPatterns: policy.fanOut.infraErrorPatterns, onInfraRetry: ports.onInfraRetry, ...(signal ? { signal } : {}) });
      lanesRun = [...lanesRun.filter((x) => x.lane !== r.lane), r];
      return r;
    };
    const mrPolicy = ports.mapReducePolicy ?? loadMapReducePolicy();
    const waves = [...new Set(lanes.map((l) => l.wave))].sort((x, y) => x - y);
    const decisions: ReturnType<typeof decideMapReduce>[] = [];
    let aggregate: unknown = null;
    let leasesLeft = 0;
    let notStarted: string[] = [];
    // one map-reduce@1 call per dependency wave · a wave with a failed lane ends the fan-out (its dependants never start)
    for (const w of waves) {
      const waveLanes = lanes.filter((l) => l.wave === w);
      const shards = waveLanes.map((l) => ({ id: l.lane, payload: l.lane }));
      const map = await runMapReduceMap({
        shards,
        run: { kind: 'command', argv: ['fleet-decompose-lane', '{shard}'] },
        policy: mrPolicy,
        ...(ports.scalePolicy ? { scalePolicy: ports.scalePolicy } : {}),
        description: `decompose ${goal.cellId ?? goal.id} wave ${w}`,
        ...(ctx.signal ? { signal: ctx.signal } : {}),
        ports: {
          localCeiling: policy.fanOut.maxParallelLanes,
          hosts: () => [],
          runLocal: async (env, signal) => {
            const lane = byLane.get(env.argv?.[1] ?? '');
            if (!lane) return { ok: false, output: `unknown lane ${env.argv?.[1] ?? '(none)'}` };
            const r = await runOneLane(lane, signal);
            return { ok: r.ok, output: JSON.stringify(r) };
          },
          runRemote: async () => { throw new Error('decompose lanes run in this process (each sub-cell is its own fleet capsule)'); },
        },
        onProgress: (p) => { void ctx.reportProgress?.({ phase: 'generate', result: { pass: p.done, fail: p.failed }, note: `wave ${w + 1}/${waves.length} · lanes ${p.done + p.failed}/${p.total}` }); },
      });
      aggregate = reduceRows(map.rows, 'aggregate', shards).output;
      leasesLeft += map.leasesLeft;
      const d = decideMapReduce(map, mrPolicy);
      decisions.push(d);
      if (d.outcome !== 'pass') { notStarted = lanes.filter((l) => l.wave > w).flatMap((l) => l.subcells); break; }
    }
    const last = decisions.at(-1);
    const prs = Object.assign({}, ...lanesRun.map((l) => l.prs)) as Record<string, number | null>;
    const autopsy = [
      ...lanesRun.filter((l) => l.autopsy).map((l) => `${l.lane}: ${l.autopsy}${l.skipped.length ? ` · not started: ${l.skipped.join(', ')}` : ''}`),
      ...(notStarted.length ? [`later waves not started: ${notStarted.join(', ')}`] : []),
    ].join(' | ') || null;
    const outcome = !last || last.outcome === 'pass' ? 'pass' : last.outcome === 'cancelled' ? 'cancelled' : 'blocked';
    return { ok: true, outcome, result: { lanes, prs, autopsy, decisions, aggregate, tries: lanesRun.flatMap((l) => l.tries) },
      evidence: { handler: 'fleet-decompose-fanout', lanes: lanes.length, waves: waves.length, wavesRun: decisions.length, leasesLeft } };
  };
}
