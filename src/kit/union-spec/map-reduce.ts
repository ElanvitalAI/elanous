// Union pattern adapter: observations = picks + shard rows + reducer checks;
// judgment = validated spec/policy/fresh capabilities; recovery = engine retries and named failures.
import { aggregateParts } from '../elan-organ/aggregate.js';
import { commonMeasurePrompt, parseCommonMeasure } from './common-measure.js';
import { reduceMeasured, type MeasuredGroup } from './measured-reduction.js';
import { dividedPartNames } from './member-name.js';
import { loadUnionPolicy, type UnionPolicy } from './schema.js';
import type { Level, UnionSpec } from './types.js';
import { pickBody, safePath, type BodyManifestRow, type BodyPickPolicy, type BodyPickRow } from '../../worker/body-picker.js';
import { loadMapReducePolicy, splitShards, runMapReduceMap, reduceRows, type ShardRow, type Shard, type ShardRun, type MapReducePolicy } from '../../worker/map-reduce.js';
import type { ChildResult, SubagentEnvelope } from '../../worker/subagent-scale-out.js';

export interface UnionMapPolicy extends UnionPolicy { verbLevels: Record<string, Level> }
export const loadUnionMapPolicy = (): UnionMapPolicy => loadUnionPolicy() as UnionMapPolicy;

type Pattern = Extract<UnionSpec['spec']['topology'], { pattern: 'map-reduce' | 'orchestrator-workers' | 'race' | 'vote' }>;
export interface UnionMapPlan { topology: Pattern; shards: Shard[]; run: ShardRun; policy: MapReducePolicy }
/** Pure given policies and resolved input. Glob/fromNode resolution belongs to the controller. */
export function compileUnionMap(spec: UnionSpec, resolved?: { items?: unknown[]; groups?: unknown[] }, policy = loadMapReducePolicy()): UnionMapPlan {
  const source = spec.spec.topology;
  if (!('map' in source) || !['map-reduce', 'orchestrator-workers', 'race', 'vote'].includes(source.pattern))
    throw new Error(`Not a map pattern: ${source.pattern}`);
  // `orchestrator-workers` is the Union vocabulary; the shared engine uses its canonical map-reduce plan.
  const t = source.pattern === 'orchestrator-workers' ? { ...source, pattern: 'map-reduce' as const } : source;
  const p = { ...policy, split: { ...policy.split }, retry: { ...policy.retry, perShard: spec.spec.failure.retry } };
  let shards: Shard[];
  if (t.pattern === 'map-reduce') {
    p.split.maxShards = t.map.maxShards;
    p.split.shardSize = t.map.shardSize ?? p.split.shardSize;
    const over = t.map.over;
    const input = over.groups ? { strategy: 'groups', groups: over.groups } : Array.isArray(over.items) ? { items: over.items } : resolved;
    if (!input) throw new Error('Unresolved map input');
    const split = splitShards({ ...input, strategy: 'groups' in input ? 'groups' : 'items' }, p);
    if ('error' in split) throw new Error(split.error);
    shards = split.shards;
  } else shards = Array.from({ length: t.map.replicas }, (_, i) => ({ id: `s${i + 1}`, payload: spec.spec.goal }));
  const run: ShardRun = 'argv' in t.map && t.map.argv ? { kind: 'command', argv: t.map.argv } : { kind: 'agent', prompt: t.map.prompt ?? spec.spec.goal };
  return { topology: t, shards: shards.map(s => ({ ...s, id: `${spec.metadata.name}:${s.id}` })), run, policy: p };
}

export interface UnionReduction {
  outcome: 'done' | 'no-quorum' | 'conflict' | 'needs-human'; output: unknown;
  owners: string[]; failed: string[];
}
/** Rows must be supplied in completion order for first-ok. A member gets only one vote. */
export function reduceUnionMap(plan: UnionMapPlan, rows: readonly ShardRow[]): UnionReduction {
  const members = new Map<string, ShardRow>();
  for (const original of rows) {
    // A completed body that said nothing has not voted, and may be retried.
    const row = plan.topology.pattern === 'vote' && original.ok && !original.output.trim() ? { ...original, ok: false } : original;
    if (plan.shards.some(s => s.id === row.shard) && !members.get(row.shard)?.ok) {
      members.delete(row.shard); // A successful retry's position is its completion, not its earlier failure.
      members.set(row.shard, row);
    }
  }
  const unique = [...members.values()];
  const good = unique.filter(r => r.ok), failed = unique.filter(r => !r.ok).map(r => r.shard);
  const result = (outcome: UnionReduction['outcome'], output: unknown, owners: string[] = []): UnionReduction => ({ outcome, output, owners, failed });
  const t = plan.topology;
  if (t.pattern === 'race') return good[0] ? result('done', good[0].output, [good[0].shard]) : result('no-quorum', null);
  if (t.pattern === 'vote') {
    const votes = new Map<string, string[]>();
    for (const row of good) {
      const owners = [...(votes.get(row.output) ?? []), row.shard];
      votes.set(row.output, owners);
      if (owners.length >= t.reduce.k) return result('done', row.output, owners);
    }
    return result('no-quorum', null);
  }
  // Missing deliveries are failures too: callers need the shard IDs for recovery.
  for (const shard of plan.shards) if (!members.has(shard.id)) failed.push(shard.id);
  if (t.reduce.strategy !== 'merge-patch') {
    const output = reduceRows(unique, t.reduce.strategy, plan.shards).output;
    if (t.reduce.strategy === 'aggregate') return result((output as { outcome: UnionReduction['outcome'] }).outcome, output);
    return result(failed.length || unique.length !== plan.shards.length ? 'needs-human' : 'done', output);
  }
  // Wire format: JSON {base: string, files: {relativePath: fullText | null}}; null deletes a file.
  const patches = new Map<string, Record<string, string | null>>();
  const parts = unique.map(row => {
    try {
      if (!row.ok) throw new Error(row.output);
      const p = JSON.parse(row.output);
      if (!p || typeof p.base !== 'string' || !p.base || !p.files || Array.isArray(p.files) || typeof p.files !== 'object' ||
          Object.entries(p.files).some(([path, text]) => !safePath(path) || path.split('/').some(p => !p || p === '.') || (text !== null && typeof text !== 'string'))) throw new Error('Invalid patch');
      patches.set(row.shard, p.files);
      return { part: row.shard, units: [row.shard], outcome: 'done', files: Object.keys(p.files), base: p.base, evidence: [row.output] };
    } catch {
      if (!failed.includes(row.shard)) failed.push(row.shard);
      return { part: row.shard, units: [row.shard], outcome: 'failed', files: [], base: null, evidence: [row.output] };
    }
  });
  const checks = [...new Set(['all-parts-done', 'units-covered', 'same-base', 'no-file-overlap', ...(t.reduce.checks ?? [])])];
  const aggregate = aggregateParts(parts, plan.shards.map(s => s.id), { merge: [], checks: checks.map(check => ({ check, onFail: 'conflict' as const })) });
  if (aggregate.outcome !== 'done') return result(aggregate.outcome, aggregate, [...new Set(aggregate.checks.filter(c => !c.ok).flatMap(c => c.parts))]);
  return result('done', { base: parts[0]?.base, files: Object.fromEntries([...patches.values()].flatMap(p => Object.entries(p))) });
}

export interface UnionLaunchPort {
  /** Optional caller-owned placement: receives a declared pool, never a concrete model or host. */
  launchPool?(pool: string, env: SubagentEnvelope, signal?: AbortSignal, name?: string, lifecycle?: { waiting(): void; started(): void }): Promise<ChildResult>;
  manifest(): readonly BodyManifestRow[];
  policy: BodyPickPolicy;
  ledger(): readonly BodyPickRow[];
  now(): number;
  /** Persist the reason before launch. */
  picked(row: BodyPickRow, taskId: string): void;
  /** Must honor abort and settle after descendants stop. */
  launch(pick: BodyPickRow, env: SubagentEnvelope, signal?: AbortSignal): Promise<ChildResult>;
  /** Release the task's folder/lease, including failed or cancelled launches. */
  release(taskId: string): Promise<void>;
}
/** Pure selection seam: do not invent capability advertisements from a pool declaration. */
export function pickUnionMapBody(spec: UnionSpec, plan: UnionMapPlan, ...rest: PoolPickArgs): BodyPickRow {
  return pickUnionPoolBody(spec, plan.topology.map.body, ...rest);
}
type PoolPickArgs = [manifest: readonly BodyManifestRow[], policy: BodyPickPolicy, ledger: readonly BodyPickRow[], now: number, union: UnionMapPolicy, avoid?: readonly string[]];
/** The picker level a pool needs: its declared level or the highest floor of its verbs. */
export function poolMinLevel(pool: UnionSpec['spec']['bodies'][string], union: UnionMapPolicy): number {
  const verbLevels = pool.needs.verbs.map(v => union.levels[union.verbLevels?.[v]!]);
  if (verbLevels.some(l => !Number.isInteger(l))) throw new Error('Missing verb level policy');
  return Math.max(pool.needs.level ? union.levels[pool.needs.level] : 0, ...verbLevels);
}
/** Teammates and map patterns share this seam: one pool declaration, fresh manifest, no fixed body name. */
export function pickUnionPoolBody(spec: UnionSpec, poolName: string, manifest: readonly BodyManifestRow[], policy: BodyPickPolicy,
  ledger: readonly BodyPickRow[], now: number, union: UnionMapPolicy, avoid: readonly string[] = []): BodyPickRow {
  const pool = spec.spec.bodies[poolName]!;
  const n = pool.needs;
  const minimum = poolMinLevel(pool, union);
  const wall = spec.spec.budgets.wall.match(/^(\d+)(ms|s|m|h)$/)!;
  const expectedMs = Number(wall[1]) * ({ ms: 1, s: 1000, m: 60000, h: 3600000 }[wall[2]!]!);
  const eligible = manifest.filter(m => !pool.only || pool.only.some(k => union.bodyKinds[k] === m.body)).map(m => ({ ...m,
    capability: m.capability && { ...m.capability, levels: m.capability.levels.filter(l => l >= minimum),
      brains: m.capability.brains.filter(b => !n.brain || b === n.brain),
      hosts: m.capability.hosts.filter(h => !avoid.includes(h.host) && (spec.spec.placement?.spot !== 'avoid' || !h.spot) && (spec.spec.placement?.spot !== 'only' || h.spot)) } }));
  return pickBody(eligible, { verbs: n.verbs, tools: n.tools ?? [], paths: (spec.spec.scope?.paths ?? []).map(p => p.replace(/\/\*\*$/, '')),
    risk: spec.spec.scope?.risk ?? 'low', expectedMs,
    os: n.os === 'any' ? undefined : n.os, heavy: n.heavy }, policy, ledger, now);
}

/** Existing scheduler owns fan-out, retries and cancellation. This adapter awaits folder cleanup before returning. */
export async function executeUnionMap(spec: UnionSpec, port: UnionLaunchPort, options: { resolved?: { items?: unknown[]; groups?: unknown[] }; signal?: AbortSignal } = {}) {
  const plan = compileUnionMap(spec, options.resolved), union = loadUnionMapPolicy();
  let measuredGroups: MeasuredGroup[] | undefined;
  if (plan.topology.pattern === 'map-reduce' && plan.topology.map.measure) {
    if (plan.run.kind !== 'agent' || plan.topology.reduce.strategy === 'merge-patch') throw new Error('Common measure requires agent sorting, not code merge');
    const taskId = `${spec.metadata.name}:measure#1`;
    const env: SubagentEnvelope = { taskId, description: 'Choose a common measure', depth: 0, subagentType: 'general', prompt: commonMeasurePrompt(plan.shards) };
    let answer: ChildResult;
    try {
      if (options.signal?.aborted) throw new Error('Common measure cancelled');
      if (port.launchPool) answer = await port.launchPool(plan.topology.map.body, env, options.signal);
      else {
        const pick = pickUnionMapBody(spec, plan, port.manifest(), port.policy, port.ledger(), port.now(), union);
        port.picked(pick, taskId);
        answer = await port.launch(pick, env, options.signal);
      }
      if (!answer.ok || options.signal?.aborted) throw new Error('Common measure failed');
      const groups = parseCommonMeasure(answer.output);
      measuredGroups = JSON.parse(groups) as MeasuredGroup[];
      plan.run = { ...plan.run, prompt: `${plan.run.prompt}\n\nUse these identical groups, severity rules and examples for every part: ${groups}\nReturn only JSON: {"groups":[{"name":"group name","count":0}],"other":["original answer"]}. Include every named group exactly once, with a nonnegative integer count. Count each matching answer once; preserve any unmatched answer as other with its original words. Do not include other answers in group counts.` };
    } finally { await port.release(taskId); }
  }
  const partNames = dividedPartNames(plan.shards);
  const completed: ShardRow[] = [], pending = new Set<Promise<ChildResult>>(), failedHosts = new Map<string, string[]>();
  let control: Parameters<NonNullable<Parameters<typeof runMapReduceMap>[0]['control']>>[0];
  let winner: UnionReduction | undefined;
  const run = (env: SubagentEnvelope, signal?: AbortSignal): Promise<ChildResult> => {
    const shard = env.taskId.slice(0, env.taskId.lastIndexOf('#'));
    const task = (async () => {
      let pick: BodyPickRow | undefined;
      try {
        if (signal?.aborted || options.signal?.aborted) return { ok: false, output: '' };
        if (port.launchPool) return await port.launchPool(plan.topology.map.body, env, signal, partNames.get(shard));
        pick = pickUnionMapBody(spec, plan, port.manifest(), port.policy, port.ledger(), port.now(), union, failedHosts.get(shard));
        port.picked(pick, env.taskId);
        const answer = await port.launch(pick, env, signal);
        const result = plan.topology.pattern === 'vote' && answer.ok && !answer.output.trim() ? { ...answer, ok: false } : answer;
        if (!result.ok) failedHosts.set(shard, [...(failedHosts.get(shard) ?? []), pick.host]);
        if (result.ok && !signal?.aborted && !winner) {
          completed.push({ shard, ...result, ranOn: pick.host, attempts: Number(env.taskId.split('#').at(-1)) });
          if (plan.topology.pattern !== 'map-reduce') {
            const reduced = reduceUnionMap(plan, completed);
            if (reduced.outcome === 'done') {
              winner = reduced;
              control.acceptResult(env.taskId, pick.host, result);
              control.cancel('Union quorum reached');
            }
          }
        }
        return result;
      } catch (e) {
        if (pick) failedHosts.set(shard, [...(failedHosts.get(shard) ?? []), pick.host]);
        return { ok: false, output: String(e) };
      } finally { await port.release(env.taskId); }
    })();
    pending.add(task);
    return task;
  };
  const map = await runMapReduceMap({ ...plan, description: spec.spec.goal, signal: options.signal,
    ports: { localCeiling: spec.spec.budgets.members, hosts: () => [], runLocal: run, runRemote: (env, _host, _target, signal) => run(env, signal) }, control: c => { control = c; } });
  await Promise.all(pending);
  if (measuredGroups) {
    const measured = reduceMeasured(plan.shards, map.rows, measuredGroups);
    let classified: { text: string; group: string }[] = [];
    if (measured.other.length && !options.signal?.aborted) {
      const taskId = `${spec.metadata.name}:classify-other#1`;
      const env: SubagentEnvelope = { taskId, description: 'Classify unmatched answers', depth: 0, subagentType: 'general', prompt: `Classify each original answer at the end using the groups, or use other if none fits. Return only JSON {"classified":[{"text":"original answer","group":"group name or other"}]}; include each answer exactly once.\nDATA: ${JSON.stringify({ groups: measuredGroups, other: measured.other })}` };
      try {
        let answer: ChildResult;
        if (port.launchPool) answer = await port.launchPool(plan.topology.map.body, env, options.signal);
        else {
          const pick = pickUnionMapBody(spec, plan, port.manifest(), port.policy, port.ledger(), port.now(), union);
          port.picked(pick, taskId);
          answer = await port.launch(pick, env, options.signal);
        }
        if (!answer.ok || options.signal?.aborted) throw new Error('classification failed');
        const data = JSON.parse(answer.output);
        const remaining = [...measured.other];
        if (!Array.isArray(data.classified) || data.classified.length !== remaining.length) throw new Error('invalid classification');
        for (const item of data.classified) {
          if (!item || typeof item.text !== 'string' || typeof item.group !== 'string' || (item.group !== 'other' && !measuredGroups.some(g => g.name === item.group))) throw new Error('invalid classification');
          const index = remaining.indexOf(item.text);
          if (index < 0) throw new Error('classification changed an answer');
          remaining.splice(index, 1);
        }
        classified = data.classified;
        // Move newly matched answers into their final group counts; they were already
        // included in `counted` as other, so the overall total must not change.
        for (const item of classified) {
          const group = measured.groups.find(g => g.name === item.group);
          if (group && group.count !== null) group.count++;
        }
      } catch (error) { measured.open.push(`Unmatched answers not classified: ${error instanceof Error ? error.message : 'unknown error'}`); }
      finally { await port.release(taskId); }
    }
    return { map, reduction: { outcome: measured.open.length ? 'needs-human' as const : 'done' as const, output: { ...measured, classified }, owners: [], failed: map.rows.filter(r => !r.ok).map(r => r.shard) }, cancelled: map.cancelled || !!options.signal?.aborted };
  }
  return { map, reduction: winner ?? reduceUnionMap(plan, map.rows), cancelled: map.cancelled && !winner };
}

/** Compatibility export for existing consumers. */
export { executeUnionMap as runUnionMap };
