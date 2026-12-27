import { runUnionGridChunk } from '../../../kit/union-spec/weave.js';
import type { UnionLaunchPort } from '../../../kit/union-spec/map-reduce.js';
import { parseUnionSpec } from '../../../kit/union-spec/schema.js';
import type { UnionSpec } from '../../../kit/union-spec/types.js';
import { loadBodyPickPolicy, type BodyPickRow, type BodyManifestRow } from '../../../worker/body-picker.js';
import type { ChildResult } from '../../../worker/subagent-scale-out.js';
import type { SimWorldScenario } from '../types.js';

function spec(pattern: string): UnionSpec {
  const topology = pattern === 'map-reduce'
    ? { pattern, map: { body: 'maker', over: { items: ['a', 'b', 'c', 'd', 'e', 'f'] }, shardSize: 1 }, reduce: { strategy: 'merge-patch' } }
    : { pattern, map: { body: 'maker', replicas: 3 }, reduce: pattern === 'race' ? { strategy: 'first-ok' } : { strategy: 'k-of-n', k: 2, judge: 'maker' } };
  const value = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'proof' },
    spec: { goal: 'Produce a patch', bodies: { maker: { needs: { verbs: ['make'], level: 'L2a', brain: 'code' }, only: ['subagent'] } },
      topology, failure: { retry: 0 } } }));
  if (Array.isArray(value)) throw new Error(JSON.stringify(value));
  return value;
}
function world() {
  const picks: BodyPickRow[] = [], folders = new Set<string>(), released: string[] = [], aborted: string[] = [];
  const pending = new Map<string, (result: ChildResult) => void>();
  // Synthetic advertisements, never deployment host/account/model selectors.
  const manifest: BodyManifestRow[] = [{ body: 'subagent', rank: 0, memoryMb: null, operations: ['make'], measured: [], capability: {
    verbs: ['make'], levels: [3], maxRuntimeMs: Number.MAX_SAFE_INTEGER, idleTimeoutMs: null,
    checkpoint: true, resume: true, relay: true, brains: ['code'], paths: ['.'],
    hosts: [{ host: 'synthetic-member', os: 'linux', spot: false, available: true, brains: ['code'], tools: [], expiresAt: Number.MAX_SAFE_INTEGER }],
  } }];
  const port: UnionLaunchPort = { manifest: () => manifest, policy: loadBodyPickPolicy(), ledger: () => picks, now: () => 1,
    picked: row => { picks.push(row); },
    launch: async (_pick, env, signal) => {
      folders.add(env.taskId);
      return new Promise(resolve => {
        pending.set(env.taskId, resolve);
        signal?.addEventListener('abort', () => { aborted.push(env.taskId); resolve({ ok: false, output: 'preempted' }); }, { once: true });
      });
    },
    release: async id => { folders.delete(id); released.push(id); },
  };
  const settle = (i: number, output: string, ok = true) => {
    const done = pending.get(`proof:s${i}#1`);
    if (!done) throw new Error(`Member ${i} never launched`);
    done({ ok, output });
  };
  return { port, picks, folders, released, aborted, settle, manifest };
}
const patch = (i: number, path = `part-${i}.ts`) => JSON.stringify({ base: 'synthetic-base', files: { [path]: `part ${i}` } });
const check = (ok: boolean, got: unknown) => ok ? { ok: true as const } : { ok: false as const, reason: 'Union pattern contract', diff: JSON.stringify(got) };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-UNION-PATTERN-MAPREDUCE-PROOF', title: 'Six patches merge through the validated Union entry point', run: async ctx => {
    const w = world(), p = runUnionGridChunk(spec('map-reduce'), w.port);
    for (let i = 1; i <= 6; i++) w.settle(i, patch(i));
    const r = await p;
    ctx.recorder.event('union-map', r);
    const output = r.reduction.output as { files: Record<string, string> };
    const merged = check(r.reduction.outcome === 'done' && Object.keys(output.files).length === 6 && output.files['part-6.ts'] === 'part 6' &&
      w.picks.length === 6 && w.folders.size === 0 && r.map.leasesLeft === 0, r);
    if (!merged.ok) return merged;
    for (const scene of simWorldScenarios.slice(1)) { const edge = await scene.run(ctx); if (!edge.ok) return edge; }
    return { ok: true };
  } },
  { id: 'UNION-MAP-CONCURRENT-WRITER', title: 'L2: two parts writing one file report both owners', run: async ctx => {
    const w = world(), p = runUnionGridChunk(spec('map-reduce'), w.port);
    for (let i = 1; i <= 6; i++) w.settle(i, patch(i, i < 3 ? 'shared.ts' : `part-${i}.ts`));
    const r = await p;
    ctx.recorder.event('union-conflict', r);
    return check(r.reduction.outcome === 'conflict' && r.reduction.owners.join(',') === 'proof:s1,proof:s2' && w.folders.size === 0, r);
  } },
  { id: 'UNION-RACE-CANCEL', title: 'L2: first good completion cancels and releases unfinished folders', run: async ctx => {
    const w = world(), p = runUnionGridChunk(spec('race'), w.port);
    w.settle(2, 'winning answer');
    const r = await p;
    ctx.recorder.event('union-race', { ...r, released: w.released, aborted: w.aborted });
    return check(r.reduction.outcome === 'done' && r.reduction.output === 'winning answer' && r.reduction.owners[0] === 'proof:s2' &&
      w.aborted.includes('proof:s1#1') && w.aborted.includes('proof:s3#1') && w.released.length === 3 && w.folders.size === 0 && !r.cancelled && r.map.leasesLeft === 0, r);
  } },
  { id: 'UNION-VOTE-DEAD-MEMBER', title: 'L2: dead member allows agreeing quorum; disagreement names no-quorum', run: async ctx => {
    const results = [];
    for (const agree of [true, false]) {
      const w = world(), p = runUnionGridChunk(spec('vote'), w.port);
      w.settle(1, 'member dead', false); w.settle(2, 'yes'); w.settle(3, agree ? 'yes' : 'no');
      const r = await p; results.push(r);
      if (w.folders.size || r.map.leasesLeft || r.reduction.outcome !== (agree ? 'done' : 'no-quorum')) return check(false, r);
    }
    ctx.recorder.event('union-vote', { results });
    return { ok: true };
  } },
  { id: 'UNION-MAP-MISSING-REF', title: 'L2: unreadable PR affects only its shard; batch continues', run: async ctx => {
    const w = world();
    const launch = w.port.launch;
    w.port.launch = async (pick, env, signal) => {
      if (env.taskId === 'proof:s2#1') throw new Error('PR ref missing');
      return launch(pick, env, signal);
    };
    const p = runUnionGridChunk(spec('map-reduce'), w.port);
    for (const i of [1, 3, 4, 5, 6]) w.settle(i, patch(i));
    const r = await p;
    ctx.recorder.event('union-missing-ref', r);
    return check(r.map.ok === 5 && r.reduction.failed.join(',') === 'proof:s2' && r.reduction.outcome !== 'done' && w.released.length === 6 && w.folders.size === 0, r);
  } },
  { id: 'UNION-MAP-NO-CAPABILITY', title: 'L2: missing advertisements refuse launch', run: async ctx => {
    const w = world(); w.manifest[0]!.capability = null;
    const r = await runUnionGridChunk(spec('map-reduce'), w.port);
    ctx.recorder.event('union-no-capability', r);
    return check(r.map.ok === 0 && w.picks.length === 0 && w.folders.size === 0 && r.map.rows.every(row => row.output.includes('No capable body')), r);
  } },
];
