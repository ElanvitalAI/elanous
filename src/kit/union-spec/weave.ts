// Run the shipped pattern unit over the same engine as a Union document. The
// launch port is supplied by the host, never deserialized from graph input.
import { join } from 'node:path';
import { runGraph } from '../../graph-runner/runner.js';
import { compileUnionMap, loadUnionMapPolicy, pickUnionMapBody, reduceUnionMap, type UnionLaunchPort, type UnionMapPlan } from './map-reduce.js';
import type { UnionSpec } from './types.js';
import { runUnionPipeline, runUnionTeam, type TeamPorts } from './teammates.js';
import { runMapReduceMap, type ShardRow } from '../../worker/map-reduce.js';
import { runPattern, type PatternPorts } from './run.js';
import { runUnionDocument } from './document.js';
import { expectedTime } from './choose.js';
import { pickUnionPoolBody } from './map-reduce.js';

/** Map shards of one Union document as pieces of one grid chunk on lent seats. A finished piece stays when its body is gone. */
export async function runUnionGridChunk(spec: UnionSpec, port: UnionLaunchPort,
  options: { resolved?: { items?: unknown[]; groups?: unknown[] }; signal?: AbortSignal } = {}) {
  const plan = compileUnionMap(spec, options.resolved);
  if (plan.topology.pattern === 'map-reduce' && plan.topology.map.measure) throw new Error('Common measure is not supported by grid chunks');
  const union = loadUnionMapPolicy();
  const book: ShardRow[] = [];
  const lent = new Set<string>();
  const failedHosts = new Map<string, string[]>();
  let control: Parameters<NonNullable<Parameters<typeof runMapReduceMap>[0]['control']>>[0];
  let winner: ReturnType<typeof reduceUnionMap> | undefined;
  const run = async (env: Parameters<UnionLaunchPort['launch']>[1], signal?: AbortSignal) => {
    const shard = env.taskId.slice(0, env.taskId.lastIndexOf('#'));
    if (book.some(row => row.shard === shard && row.ok)) {
      const kept = book.find(row => row.shard === shard)!;
      return { ok: true, output: kept.output };
    }
    let pick: ReturnType<typeof pickUnionMapBody> | undefined;
    try {
      const manifest = port.manifest().map(row => !row.capability ? row : { ...row, capability: { ...row.capability,
        hosts: [...row.capability.hosts.filter(host => !lent.has(host.host) && !(failedHosts.get(shard) ?? []).includes(host.host)),
          ...row.capability.hosts.filter(host => lent.has(host.host) || (failedHosts.get(shard) ?? []).includes(host.host))] } });
      pick = pickUnionMapBody(spec, plan, manifest, port.policy, port.ledger(), port.now(), union, failedHosts.get(shard));
      lent.add(pick.host);
      port.picked(pick, env.taskId);
      const answer = await port.launch(pick, env, signal);
      const result = plan.topology.pattern === 'vote' && answer.ok && !answer.output.trim() ? { ...answer, ok: false } : answer;
      if (!result.ok) failedHosts.set(shard, [...(failedHosts.get(shard) ?? []), pick.host]);
      if (result.ok && !signal?.aborted) {
        book.push({ shard, ...result, ranOn: pick.host, attempts: Number(env.taskId.split('#').at(-1)) });
        if (plan.topology.pattern !== 'map-reduce' && !winner) {
          const reduced = reduceUnionMap(plan, book);
          if (reduced.outcome === 'done') {
            winner = reduced;
            control.acceptResult(env.taskId, pick.host, result);
            control.cancel('Union quorum reached');
          }
        }
      }
      return result;
    } catch (error) {
      if (pick) failedHosts.set(shard, [...(failedHosts.get(shard) ?? []), pick.host]);
      return { ok: false, output: String(error) };
    } finally { await port.release(env.taskId); }
  };
  const map = await runMapReduceMap({
    shards: plan.shards, run: plan.run, policy: plan.policy, description: spec.spec.goal, signal: options.signal,
    ports: { localCeiling: spec.spec.budgets.members, hosts: () => [], runLocal: run, runRemote: (env, _host, _target, signal) => run(env, signal) },
    control: given => { control = given; },
  });
  const rows = mergeKept(plan, map.rows, book);
  return { map: { ...map, rows }, reduction: winner ?? reduceUnionMap(plan, rows), cancelled: map.cancelled && !winner,
    chunk: { batch: spec.metadata.name, pieces: plan.shards.map(shard => shard.id), kept: rows.filter(row => row.ok).map(row => row.shard) } };
}

function mergeKept(plan: UnionMapPlan, delivered: readonly ShardRow[], book: readonly ShardRow[]): ShardRow[] {
  const byShard = new Map<string, ShardRow>();
  for (const row of [...delivered, ...book]) {
    if (!plan.shards.some(shard => shard.id === row.shard)) continue;
    if (!byShard.get(row.shard)?.ok) byShard.set(row.shard, row);
  }
  return [...byShard.values()];
}

function observeLaunchPort(
  mapPort: UnionLaunchPort,
  emit: (type: string, data: Record<string, unknown>) => Promise<unknown>,
): UnionLaunchPort {
  return {
    ...mapPort,
    ...(mapPort.launchPool ? { async launchPool(pool: string, env: Parameters<NonNullable<UnionLaunchPort['launchPool']>>[1], signal?: AbortSignal, name?: string, lifecycle?: { waiting(): void; started(): void }) {
      const id = env.taskId;
      await emit('member.joined', { member: { id, name: id } });
      await emit('node.started', { elan: id, node: id });
      try {
        const result = await mapPort.launchPool!(pool, env, signal, name, lifecycle);
        await emit(result.ok ? 'node.done' : 'node.failed', { elan: id, node: id });
        return result;
      } catch (error) {
        await emit('node.failed', { elan: id, node: id });
        throw error;
      }
    } } : {}),
    async launch(pick, env, signal) {
      const id = env.taskId;
      await emit('member.joined', { member: { id, name: id } });
      await emit('node.started', { elan: id, node: id });
      try {
        const result = await mapPort.launch(pick, env, signal);
        await emit(result.ok ? 'node.done' : 'node.failed', { elan: id, node: id });
        return result;
      } catch (error) {
        await emit('node.failed', { elan: id, node: id });
        throw error;
      }
    },
  };
}

export async function startShippedUnion(spec: UnionSpec, root: string, port: UnionLaunchPort | TeamPorts,
  options: { resolved?: { items?: unknown[]; groups?: unknown[] }; signal?: AbortSignal; check?: PatternPorts['check'] } = {}) {
  return executeShippedUnion(spec, root, port, options);
}

async function executeShippedUnion(spec: UnionSpec, root: string, port: UnionLaunchPort | TeamPorts,
  options: { resolved?: { items?: unknown[]; groups?: unknown[] }; signal?: AbortSignal; check?: PatternPorts['check'] } = {}) {
  const pattern = spec.spec.topology.pattern;
  if (['sequential', 'orchestrator-workers', 'handoff', 'generator-verifier', 'group-chat', 'blackboard'].includes(pattern)) {
    const mapPort = port as UnionLaunchPort;
    const path = join(import.meta.dir, '../../../graphs/unions/templates/weave/map-reduce.yaml');
    return runGraph(path, { quiet: true, deps: { root, inProcessHandlers: {
      'union-pattern': async ctx => {
        if (!ctx.emitEvent) throw new Error('Union stage ledger unavailable');
        const emit = (type: string, data: Record<string, unknown>) => ctx.emitEvent!('stage.event', { type, ...data });
        await emit('organ.formed', { title: spec.metadata.name, expected: expectedTime(pattern) });
        const observed = observeLaunchPort(mapPort, emit);
        const patternPorts: PatternPorts = {
          now: observed.now, signal: options.signal, check: options.check, record() {},
          async launch({ needs, task }, signal, lifecycle) {
            const entry = Object.entries(spec.spec.bodies).find(([, pool]) => pool.needs === needs);
            if (!entry) throw new Error('Unknown Union pool');
            if (observed.launchPool) return observed.launchPool(entry[0], task, signal, undefined, lifecycle);
            try {
              const pick = pickUnionPoolBody(spec, entry[0], observed.manifest(), observed.policy, observed.ledger(), observed.now(), loadUnionMapPolicy());
              observed.picked(pick, task.taskId);
              return await observed.launch(pick, task, signal);
            } finally { await observed.release(task.taskId); }
          },
        };
        const result = await runUnionDocument(spec, { ...patternPorts, book: { root } });
        return { ok: true, outcome: result.record.endReason, result: { ...result.record, ...(result.final ? { final: result.final } : {}) }, evidence: { pattern, plan: result.plan, final: result.final } };
      },
    } } });
  }
  if (pattern !== 'map-reduce' && pattern !== 'race' && pattern !== 'vote' && pattern !== 'teammates' && pattern !== 'pipeline')
    throw new Error(`Unsupported Union weave pattern: ${pattern}`);
  const path = join(import.meta.dir, '../../../graphs/unions/templates/weave', `${pattern}.yaml`);
  if (pattern === 'teammates') {
    const team = port as TeamPorts;
    return runGraph(path, { quiet: true, deps: { root, inProcessHandlers: {
      'union-team': async (ctx) => {
        if (!ctx.emitEvent) throw new Error('Union stage ledger unavailable');
        const emit = (type: string, data: Record<string, unknown>) => ctx.emitEvent!('stage.event', { type, ...data });
        const captain = `${spec.metadata.name}:captain`;
        await emit('organ.formed', { title: spec.metadata.name, depts: { captain: { elan: captain } } });
        await emit('member.joined', { member: { id: captain, name: 'Captain', role: 'captain' } });
        await emit('node.started', { elan: captain, node: 'coordinate' });
        const observed: TeamPorts = { ...team, async stage(event) {
          if (event.type === 'started') {
            await emit('member.joined', { member: { id: event.unit, name: event.unit } });
            await emit('node.started', { elan: event.unit, node: event.unit });
          } else {
            await emit(event.type === 'done' ? 'node.done' : 'node.failed', { elan: event.unit, node: event.unit });
          }
          await team.stage?.(event);
        } };
        try {
          const result = await runUnionTeam(spec, root, observed, ctx.runId);
          await emit(result.ok ? 'node.done' : 'node.failed', { elan: captain, node: 'coordinate' });
          return { ok: true, outcome: result.ok ? 'done' : 'failed', result };
        } catch (error) {
          await emit('node.failed', { elan: captain, node: 'coordinate' });
          throw error;
        }
      },
    } } });
  }
  if (pattern === 'pipeline') {
    const mapPort = port as UnionLaunchPort;
    return runGraph(path, { quiet: true, deps: { root, inProcessHandlers: {
      'union-pipeline': async (ctx) => {
        try {
          if (!ctx.emitEvent) throw new Error('Union stage ledger unavailable');
          const emit = (type: string, data: Record<string, unknown>) => ctx.emitEvent!('stage.event', { type, ...data });
          await emit('organ.formed', { title: spec.metadata.name });
          const result = await runUnionPipeline(spec, observeLaunchPort(mapPort, emit), options);
          return { ok: true, outcome: result.outcome, result, evidence: { pattern, failed: result.failed } };
        } catch (e) {
          return { ok: true, outcome: 'failed', result: { reason: String(e) }, evidence: { pattern } };
        }
      },
    } } });
  }
  const mapPort = port as UnionLaunchPort;
  return runGraph(path, { quiet: true, deps: { root, inProcessHandlers: {
    'union-pattern': async (ctx) => {
      try {
        if (!ctx.emitEvent) throw new Error('Union stage ledger unavailable');
        const emit = (type: string, data: Record<string, unknown>) => ctx.emitEvent!('stage.event', { type, ...data });
        await emit('organ.formed', { title: spec.metadata.name });
        const result = await runUnionGridChunk(spec, observeLaunchPort(mapPort, emit), options);
        return { ok: true, outcome: result.cancelled ? 'cancelled' : result.reduction.outcome, result,
          evidence: { pattern, failed: result.reduction.failed } };
      } catch (e) {
        return { ok: true, outcome: 'failed', result: { reason: String(e) }, evidence: { pattern } };
      }
    },
  } } });
}

/** Compatibility export for callers migrating to the shipped entry. */
export { executeShippedUnion as runUnionWeave };
