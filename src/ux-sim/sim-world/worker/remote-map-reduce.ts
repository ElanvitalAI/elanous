// Run the production map scheduler and overflow adapter with a synthetic SSH worker.
import { loadMapReducePolicy, runMapReduce } from '../../../worker/map-reduce.js';
import { REMOTE_UNIVERSE_COMMAND, loadRemoteUniversePolicy, type UniverseKind } from '../../../worker/remote-universe.js';
import { createLiveSubagentOverflow } from '../../../worker/subagent-overflow.js';
import type { SimWorldRecorder, SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

export const kinds: readonly UniverseKind[] = ['test', 'sim', 'prod'];
export const sizes = ['empty', 'representative', 'large'] as const;

export async function runCase(recorder: Pick<SimWorldRecorder, 'event'>,
  kind: UniverseKind, size: typeof sizes[number]): Promise<SimWorldScenarioOutcome> {
  const policy = loadMapReducePolicy();
  const universePolicy = loadRemoteUniversePolicy();
  const count = { empty: 0, representative: 3, large: policy.split.maxShards * policy.split.shardSize + 1 }[size];
  const items = Array.from({ length: count }, (_, i) => i);
  const chunk = Math.max(policy.split.shardSize, Math.ceil(count / policy.split.maxShards));
  const total = Math.ceil(count / chunk);
  const stamp = { kind, headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40), patchHash: null, patchBytes: 0,
    configDirId: `fixture-${kind}`, stateRootName: `map-parent-${kind}` } as const;
  // These names describe synthetic workers only. No SSH destinations are consulted.
  const hosts = Array.from({ length: 1 + policy.retry.perShard }, (_, index) => ({
    name: `sim-worker-${index}`, target: 'child-harness' as const, online: true, freeSlots: total,
  }));
  let captures = 0;
  let calls = 0;
  const records = new Map<string, { host: string; exit: number; lines: string[] }>();
  const dispatched = new Map<string, string>();
  const prodRecords = new Map<string, string[]>();
  const states = new Set<string>();
  const mismatches: string[] = [];
  const port = createLiveSubagentOverflow({
    timeoutMs: universePolicy.fetchTimeoutS * 1000,
    captureUniverse: async () => { captures++; return { stamp, patch: null }; },
    universePolicy,
    log: (_event, row) => {
      records.set(String(row.taskId), { host: String(row.host), exit: Number(row.exit), lines: row.lines as string[] });
    },
    ssh: async (host, command, stdin) => {
      calls++;
      const goal = /map-reduce · (s\d+)\s/.exec(stdin ?? command);
      const shard = goal?.[1];
      const code = shard === 's1' ? 1 : 0;
      let lines: string[];
      if (kind === 'prod') {
        if (stdin !== null || command === REMOTE_UNIVERSE_COMMAND) mismatches.push('prod worker used an isolated launcher');
        lines = ['boot kind=prod root=installed', 'credential-mirror inherited state=installed'];
        prodRecords.set(`${host}/${shard}`, lines);
      } else {
        // Read the launcher's own metadata, independently of the dispatched envelope.
        const tree = /BASE='([^']+)'; HEAD_SHA='([^']+)'; PHASH='([^']*)'/.exec(stdin ?? '');
        const identity = /ELANOUS_REMOTE_UNIVERSE=(\w+).*\n.*ELANOUS_UNIVERSE_CONFIG_ID='([^']+)'/.exec(stdin ?? '');
        const state = /STATE="\$STATES\/"'([^']+)'/.exec(stdin ?? '')?.[1];
        const sync = stdin?.includes('config sync-test --state-dir "$STATE"') &&
          stdin.includes('credential-mirror synced state=$STATE');
        const sim = stdin?.includes('export ELANOUS_SIM_UNIVERSE=1');
        if (command !== REMOTE_UNIVERSE_COMMAND || !tree || !identity || !state || !sync ||
          sim !== (kind === 'sim') || states.has(state)) {
          mismatches.push(`invalid launcher for ${host}/${shard}`);
        }
        if (state) states.add(state);
        lines = [
          `run kind=${identity?.[1]} head=${tree?.[2]} base=${tree?.[1]} patch=${tree?.[3] || 'none'} config=${identity?.[2]} state=${state}`,
          `boot kind=${identity?.[1]} root=${state} head=${tree?.[2]}`,
          `credential-mirror synced state=${state}`,
        ];
      }
      recorder.event('remote-shard-startup', { kind, size, host, shard, state: lines[0] });
      recorder.event('remote-shard-credential-mirror', { kind, size, host, shard, record: lines.at(-1) });
      return { code, stdout: '{"reply":"completed"}', stderr: lines.map((line) => `remote-universe: ${line}`).join('\n') };
    },
  });

  const result = await runMapReduce({
    split: { items },
    run: { kind: 'agent', prompt: 'Process {shard}' },
    policy,
    ports: {
      localCeiling: 0, hosts: () => hosts,
      runLocal: async () => ({ ok: false, output: 'Unexpected local dispatch' }),
      parentUniverse: () => port.captureParentUniverse!(),
      runRemote: async (env, host, target, signal, capture) => {
        if (JSON.stringify(env.universe) !== JSON.stringify(stamp)) mismatches.push(`wrong envelope for ${env.taskId}`);
        dispatched.set(env.taskId, host);
        return port.runRemote(env, host, target, signal, capture);
      },
    },
  });

  if (size === 'empty') {
    return result.outcome === 'refuse' && !result.map && captures === 0 && calls === 0
      ? { ok: true } : {
        ok: false,
        reason: 'Empty input must refuse before dispatch or capture',
        diff: `outcome=${result.outcome}, map=${Boolean(result.map)}, captures=${captures}, calls=${calls}`,
      };
  }
  const failedAttempts = 1 + policy.retry.perShard;
  const expected = total + failedAttempts - 1;
  if (captures !== 1 || calls !== expected || dispatched.size !== expected ||
    result.outcome !== 'fallback' || result.map?.rows.length !== total || result.map.ok !== total - 1 ||
    result.map.failed !== 1 || result.map.leasesLeft !== 0 ||
    !result.map.rows.some((row) => row.shard === 's1' && !row.ok && row.attempts === failedAttempts && row.output.includes('exit 1'))) {
    mismatches.push('Shard counts, universe capture, or failed outcome differed');
  }
  for (const [task, host] of dispatched) {
    if (kind === 'prod') {
      const [boot, mirror] = prodRecords.get(`${host}/${task.split('#')[0]}`) ?? [];
      if (!boot?.startsWith(`boot kind=${stamp.kind} root=`) ||
        mirror !== `credential-mirror inherited state=${boot.split('root=')[1]}`) {
        mismatches.push(`installed worker records differ for ${task}`);
      }
    } else {
      const record = records.get(task);
      const start = record?.lines[0];
      const prefix = `run kind=${stamp.kind} head=${stamp.headSha} base=${stamp.baseSha} patch=none config=${stamp.configDirId} state=`;
      const state = start?.slice(prefix.length);
      if (!start?.startsWith(prefix) || !state?.startsWith(`${stamp.stateRootName}-${task.replace('#', '_')}-`) ||
        record?.host !== host || record.exit !== (task.startsWith('s1#') ? 1 : 0) ||
        record.lines[1] !== `boot kind=${stamp.kind} root=${state} head=${stamp.headSha}` ||
        record.lines[2] !== `credential-mirror synced state=${state}`) mismatches.push(`record mismatch for ${task}`);
    }
  }
  return mismatches.length
    ? { ok: false, reason: 'Remote shard contracts differed', diff: mismatches.join('; ') }
    : { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REMOTE-CHILD-TEST-UNIVERSE-5',
  title: 'Remote map-reduce shards retain the parent universe and report failures',
  async run(ctx) {
    for (const kind of kinds) {
      for (const size of sizes) {
        const result = await runCase(ctx.recorder, kind, size);
        if (!result.ok) return result;
      }
    }
    return { ok: true };
  },
}];
