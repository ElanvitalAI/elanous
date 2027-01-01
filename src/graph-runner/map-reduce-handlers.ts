// MAP-REDUCE@1 handlers — graphs/units/map-reduce.yaml `handler:map-reduce-map` ⊕ `handler:map-reduce-decide` over the core in
// src/worker/map-reduce.ts. Live by default (no shadow): local shards run as in-process subagents (agent) or child processes
// (command); past the local ceiling they go to worker hosts through the bound overflow port, or a live one this process opens
// (none inside a remote child — ELANOUS_SUBAGENT_DEPTH ≥ 1 keeps every shard local).
import { execFile } from 'node:child_process';
import type { InProcessHandler, InProcessHandlerContext } from './in-process-registry.js';
import {
  decideMapReduce, loadMapReducePolicy, reduceRows, runMapReduceMap, splitShards, type MapReducePorts, type MapResult,
  type ReduceStrategy, type ShardRun,
} from '../worker/map-reduce.js';
import { rightsOf, type MemberRights } from '../worker/local-member.js';
import type { ChildResult, OverflowHost, SubagentEnvelope } from '../worker/subagent-scale-out.js';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Parse the unit input's `run` block. */
export function parseShardRun(raw: unknown): ShardRun | { error: string } {
  if (!isObj(raw)) return { error: 'map-reduce: input.run is required ({kind: agent, prompt} or {kind: command, argv})' };
  if (raw.kind === 'command') {
    if (!Array.isArray(raw.argv) || raw.argv.length === 0 || !raw.argv.every((a) => typeof a === 'string')) return { error: 'map-reduce: run.argv must be a non-empty list of strings' };
    return { kind: 'command', argv: raw.argv as string[] };
  }
  if (raw.kind === 'agent' || raw.kind === undefined) {
    if (typeof raw.prompt !== 'string' || !raw.prompt.trim()) return { error: 'map-reduce: run.prompt is required for an agent shard' };
    return { kind: 'agent', prompt: raw.prompt, ...(typeof raw.subagentType === 'string' ? { subagentType: raw.subagentType } : {}),
      ...(typeof raw.budgetMinutes === 'number' ? { budgetMinutes: raw.budgetMinutes } : {}) };
  }
  return { error: `map-reduce: run.kind ${String(raw.kind)} is not agent | command` };
}

function runArgv(argv: readonly string[], signal?: AbortSignal): Promise<ChildResult> {
  return new Promise((resolve) => {
    execFile(argv[0]!, argv.slice(1), { maxBuffer: 16 << 20, ...(signal ? { signal } : {}) }, (err, stdout, stderr) => {
      const out = `${String(stdout)}${stderr ? `\n${String(stderr)}` : ''}`.trim();
      resolve({ ok: !err, output: err ? `exit ${(err as { code?: unknown }).code ?? 'signal'} · ${out.slice(-2000)}` : out.slice(-20000) });
    });
  });
}

/** The live ports (default · no shadow). */
/** `rights` = those of the graph that calls. Work of a graph that is not ours stays on this machine and starts no command. */
export async function liveMapReducePorts(rights: MemberRights = 'look'): Promise<MapReducePorts> {
  const { liveSubagentCeiling, loadSubagentScaleOutPolicy } = await import('../worker/subagent-scale-out.js');
  const { captureLiveUniverse } = await import('../worker/remote-universe.js');
  const overflow = await import('../worker/subagent-overflow.js');
  const nested = Number(process.env.ELANOUS_SUBAGENT_DEPTH ?? '0') >= 1;
  const o = loadSubagentScaleOutPolicy().overflow;
  const port = nested || rights !== 'ours' ? null : overflow.activeSubagentOverflow() ?? overflow.createLiveSubagentOverflow({ timeoutMs: o.remoteTimeoutMin * 60_000 });
  let snapshot: readonly OverflowHost[] = [];
  try { snapshot = port ? await port.hosts() : []; } catch { snapshot = []; }
  const live: Record<string, number> = {};
  return {
    localCeiling: liveSubagentCeiling().ceiling,
    async parentUniverse() {
      const capture = await (port?.captureParentUniverse?.() ?? captureLiveUniverse());
      if ('error' in capture) throw new Error(capture.error);
      return capture;
    },
    hosts: () => snapshot.map((h) => ({ ...h, freeSlots: Math.max(0, h.freeSlots - (live[h.name] ?? 0)) })),
    runLocal: async (env: SubagentEnvelope, signal?: AbortSignal) => {
      if (env.argv) return rights === 'ours' ? runArgv(env.argv, signal) : { ok: false, output: 'not started: a graph that does not come with Elanous starts no command here' };
      const { runLocalMember } = await import('../worker/local-member.js');
      return runLocalMember(env, rights, signal);
    },
    runRemote: async (env, host, target, signal, capture) => {
      if (!port) throw new Error('no overflow port');
      live[host] = (live[host] ?? 0) + 1;
      try { return await port.runRemote(env, host, target, signal, capture); } finally { live[host] = Math.max(0, (live[host] ?? 1) - 1); }
    },
  };
}

export function createMapReduceMapHandler(ports: (rights: MemberRights) => MapReducePorts | Promise<MapReducePorts> = liveMapReducePorts): InProcessHandler {
  return async (context: InProcessHandlerContext) => {
    const raw = (context.nodeInput ?? context.input ?? {}) as Record<string, unknown>;
    const policy = loadMapReducePolicy();
    const split = splitShards(isObj(raw.split) ? raw.split : {}, policy);
    const run = parseShardRun(raw.run);
    if ('error' in split || 'error' in run) {
      const reason = 'error' in split ? split.error : (run as { error: string }).error;
      return { ok: true, outcome: 'refused', result: { reason }, evidence: { handler: 'map-reduce-map', reason } };
    }
    const reduceAs = (typeof raw.reduce === 'string' ? raw.reduce : policy.reduce.default) as ReduceStrategy;
    const map = await runMapReduceMap({
      shards: split.shards, run, ports: await ports(rightsOf(context.ourRun)), policy,
      ...(context.signal ? { signal: context.signal } : {}),
      ...(typeof raw.description === 'string' ? { description: raw.description } : {}),
      onProgress: (p) => {
        void context.reportProgress?.({ phase: 'generate', result: { pass: p.done, fail: p.failed },
          note: `map ${p.done + p.failed}/${p.total} · running ${p.running} · queued ${p.queued} · retried ${p.retried}` });
      },
    });
    const reduce = reduceRows(map.rows, reduceAs, split.shards);
    const result = { shards: split.shards.map((s) => s.id), ...map, reduce };
    return {
      ok: true, outcome: map.cancelled ? 'cancelled' : 'mapped', result,
      evidence: { handler: 'map-reduce-map', ok: map.ok, failed: map.failed, retried: map.retried, byHost: map.byHost, leasesLeft: map.leasesLeft },
    };
  };
}

export const mapReduceDecideHandler: InProcessHandler = (context) => {
  const prior = context.outputs.map;
  const parsed = typeof prior === 'string' ? (() => { try { return JSON.parse(prior) as unknown; } catch { return null; } })() : prior;
  const map = (isObj(parsed) && isObj(parsed.result) ? parsed.result : null) as unknown as MapResult | null;
  if (!map || !Array.isArray(map.rows)) return { ok: true, outcome: 'refuse', result: { reason: 'map-reduce-decide: no map result' }, evidence: { handler: 'map-reduce-decide' } };
  const d = decideMapReduce(map, loadMapReducePolicy());
  return { ok: true, outcome: d.outcome, result: { ...d, reduce: (map as unknown as { reduce?: unknown }).reduce ?? null }, evidence: { handler: 'map-reduce-decide', okRatio: d.okRatio } };
};

export const mapReduceMapHandler: InProcessHandler = (context) => createMapReduceMapHandler()(context);
