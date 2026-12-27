// PROMISE-KEPT-UNION-MAP-REDUCE-ON-THE-GRID — shipped Union entry keeps finished shard work.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { loadUnionPolicy, parseUnionSpec } from '../../../kit/union-spec/schema.js';
import { runUnionGridChunk, startShippedUnion } from '../../../kit/union-spec/weave.js';
import type { UnionLaunchPort } from '../../../kit/union-spec/map-reduce.js';
import { loadBodyPickPolicy, type BodyManifestRow, type BodyPickRow } from '../../../worker/body-picker.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ROOT = join(import.meta.dir, '../../../..');

function mapSpec(name: string) {
  const spec = parseUnionSpec(stringify({
    apiVersion: 'elanous/v1', kind: 'Union', metadata: { name },
    spec: {
      goal: 'Collect shard answers',
      bodies: { maker: { needs: { verbs: ['make'], level: 'L1' } } },
      topology: { pattern: 'map-reduce', map: { body: 'maker', over: { items: ['a', 'b'] }, shardSize: 1 }, reduce: { strategy: 'concat' } },
      failure: { retry: 0 },
    },
  }));
  if (Array.isArray(spec)) throw new Error(JSON.stringify(spec));
  return spec;
}

function manifest(hosts: { host: string; available: boolean }[]): BodyManifestRow[] {
  return [{
    body: 'synthetic', rank: 0, memoryMb: null, measured: [], operations: ['make'],
    capability: {
      verbs: ['make'], levels: Object.values(loadUnionPolicy().levels), maxRuntimeMs: Number.MAX_SAFE_INTEGER,
      idleTimeoutMs: null, checkpoint: true, resume: true, relay: true, brains: ['synthetic'], paths: [],
      hosts: hosts.map(host => ({ ...host, os: process.platform, spot: false, brains: ['synthetic'], tools: [], expiresAt: Number.MAX_SAFE_INTEGER })),
    },
  }];
}

function port(rows: BodyManifestRow[], launch: UnionLaunchPort['launch']): UnionLaunchPort {
  return { manifest: () => rows, policy: loadBodyPickPolicy(), ledger: () => [], now: () => 1, picked() {}, launch, async release() {} };
}

function callsOf(root: string): string[] {
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(ts|tsx|js|mjs)$/.test(entry.name) && !entry.name.endsWith('.test.ts')) {
        const text = readFileSync(path, 'utf8');
        if (/\brunUnion(?:Weave|Map)\b/.test(text)) hits.push(path.slice(root.length + 1));
      }
    }
  };
  for (const dir of ['src/kit', 'src/ux-sim/sim-world']) walk(join(root, dir));
  return hits.filter(path => path !== 'src/kit/union-spec/weave.ts' && path !== 'src/kit/union-spec/map-reduce.ts');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-UNION-MAP-REDUCE-ON-THE-GRID',
  title: 'Shipped Union map-reduce keeps finished shards on one grid chunk',
  async run(ctx) {
    const calls = callsOf(ROOT);
    if (calls.length) return simWorldFailure('Product or scene code still names the retired Union entries', calls.join(','));
    const spec = mapSpec('kept');
    const seats: string[] = [];
    const lost = new Set<string>();
    const result = await startShippedUnion(spec, `${ctx.universeRoot}/kept`, port(manifest([{ host: 'lent-a', available: true }, { host: 'lent-b', available: true }]), async (pick, env) => {
      seats.push(pick.host);
      if (env.taskId.endsWith(':s2#1')) { lost.add(env.taskId); throw new Error('body lost after the other shard'); }
      return { ok: true, output: env.taskId };
    }));
    const shippedNode = 'run';
    const node = result.nodes.find(item => item.nodeId === shippedNode);
    const returned = JSON.parse(String(node?.output ?? '{}')) as { result?: { chunk?: { pieces: string[]; kept: string[] }; reduction?: { output: unknown; failed: string[] } } };
    const chunk = returned.result;
    if (!chunk?.chunk) return simWorldFailure('Shipped entry did not return the grid chunk', String(node?.output));
    const reduction = chunk?.reduction;
    ctx.recorder.event('promise-kept-union-grid', { path: result.path, seats, lost: [...lost], pieces: chunk?.chunk?.pieces, kept: chunk?.chunk?.kept, reduction });
    if (JSON.stringify(result.path) !== '["run","needs-human"]') return simWorldFailure('Lost shard must not be a silent success', JSON.stringify(result.path));
    if (JSON.stringify(chunk?.chunk?.pieces) !== '["kept:s1","kept:s2"]' || JSON.stringify(chunk?.chunk?.kept) !== '["kept:s1"]')
      return simWorldFailure('Shards must be one chunk and a lost body must keep the finished shard', JSON.stringify(chunk?.chunk));
    if (!Array.isArray(reduction?.output) || !JSON.stringify(reduction.output).includes('kept:s1#1') || JSON.stringify(reduction.failed) !== '["kept:s2"]')
      return simWorldFailure('Reduce must see the finished shard and name the lost one', JSON.stringify(reduction));
    if (new Set(seats).size !== 2) return simWorldFailure('Shards must use the lent seats', JSON.stringify(seats));

    const waiting: string[] = [];
    const picks: BodyPickRow[] = [];
    const short = await runUnionGridChunk(spec, {
      ...port(manifest([{ host: 'busy', available: false }, { host: 'free', available: true }]), async (pick, env) => {
        waiting.push(`${env.taskId}@${pick.host}`);
        return { ok: true, output: 'kept' };
      }),
      picked: row => { picks.push(row); },
    });
    if (JSON.stringify(short.reduction.failed) !== '[]' || short.chunk.kept.length !== 2 || waiting.some(row => row.includes('@busy')))
      return simWorldFailure('A busy seat must be replaced without dropping the other shard', JSON.stringify({ waiting, failed: short.reduction.failed }));
    const none = await runUnionGridChunk(mapSpec('none'), port(manifest([{ host: 'busy', available: false }]), async () => ({ ok: true, output: 'must-not-run' })));
    if (none.map.ok !== 0 || none.chunk.kept.length !== 0 || !none.map.rows.every(row => row.output.includes('No capable body')))
      return simWorldFailure('No free seat must wait as a named failure, not a launch', JSON.stringify(none.map.rows));
    if (picks.length !== 2) return simWorldFailure('Replacement must still record both picks', String(picks.length));
    return { ok: true };
  },
}];
