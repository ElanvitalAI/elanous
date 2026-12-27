// The three patterns of one Union document run as graphs. That a full fleet is a wait and no failure is proved where members run: fleet/HANDOVER-GRID-CAPTAIN (7).
import assert from 'node:assert/strict';
import { stringify } from 'yaml';
import { parseUnionSpec, loadUnionPolicy } from '../../../kit/union-spec/schema.js';
import { startShippedUnion } from '../../../kit/union-spec/weave.js';
import { loadBodyPickPolicy, type BodyManifestRow } from '../../../worker/body-picker.js';
import type { UnionLaunchPort } from '../../../kit/union-spec/map-reduce.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-UNION-TEMPLATES', title: 'The three patterns of a Union document run as graphs',
  async run(ctx) {
    const manifest: BodyManifestRow[] = [{ body: 'synthetic', rank: 0, memoryMb: null, measured: [], operations: [],
      capability: { verbs: ['research'], levels: Object.values(loadUnionPolicy().levels), maxRuntimeMs: Number.MAX_SAFE_INTEGER,
        idleTimeoutMs: null, checkpoint: true, resume: true, relay: true, brains: ['synthetic'], paths: [],
        hosts: [{ host: 'host', os: process.platform, spot: false, available: true, brains: ['synthetic'], tools: [], expiresAt: Number.MAX_SAFE_INTEGER }] } }];
    // Each map-derived topology goes through its own shipped graph and the real
    // Union map; only the external body launch is synthetic.
    for (const pattern of ['map-reduce', 'race', 'vote'] as const) {
      const topology = pattern === 'map-reduce'
        ? { pattern, map: { body: 'reader', over: { items: ['a', 'b'] }, shardSize: 1 }, reduce: { strategy: 'concat' } }
        : { pattern, map: { body: 'reader', replicas: 2 }, reduce: pattern === 'race' ? { strategy: 'first-ok' } : { strategy: 'k-of-n', k: 2, judge: 'reader' } };
      const union = parseUnionSpec(stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: `weave-${pattern}` },
        spec: { goal: 'Read', bodies: { reader: { needs: { verbs: ['research'], level: 'L1' } } }, topology, failure: { retry: 0 } } }));
      assert.ok(!Array.isArray(union));
      const launched: string[] = [];
      const port: UnionLaunchPort = { manifest: () => manifest, policy: loadBodyPickPolicy(), ledger: () => [], now: () => 0,
        picked() {}, async launch(_pick, env) { launched.push(env.taskId); return { ok: true, output: 'same' }; }, async release() {} };
      const state = await startShippedUnion(union, `${ctx.universeRoot}/${pattern}`, port);
      assert.deepEqual(state.path, ['run', 'done']);
      assert.ok(launched.length >= 1);
      if (pattern !== 'race') assert.equal(launched.length, 2);
      const failedPort: UnionLaunchPort = { ...port, async launch() { return { ok: false, output: 'failed' }; } };
      const failed = await startShippedUnion(union, `${ctx.universeRoot}/${pattern}-failed`, failedPort);
      assert.deepEqual(failed.path, ['run', pattern === 'map-reduce' ? 'needs-human' : 'no-quorum']);
      ctx.recorder.event('union-weave', { pattern, path: state.path, failure: failed.path, launched });
    }
    const pipelineManifest: BodyManifestRow[] = [{ body: 'synthetic', rank: 0, memoryMb: null, measured: [], operations: [],
      capability: { verbs: ['make', 'verify'], levels: Object.values(loadUnionPolicy().levels), maxRuntimeMs: Number.MAX_SAFE_INTEGER,
        idleTimeoutMs: null, checkpoint: true, resume: true, relay: true, brains: ['synthetic'], paths: [],
        hosts: [{ host: 'host', os: process.platform, spot: false, available: true, brains: ['synthetic'], tools: [], expiresAt: Number.MAX_SAFE_INTEGER }] } }];
    const pipelineUnion = parseUnionSpec(stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'weave-pipeline' },
      spec: { goal: 'Build and verify', bodies: { maker: { needs: { verbs: ['make'], level: 'L1' } }, checker: { needs: { verbs: ['verify'], level: 'L1' } } },
        topology: { pattern: 'pipeline', stages: [{ name: 'make', body: 'maker' }, { name: 'verify', body: 'checker' }] }, failure: { retry: 0 } } }));
    assert.ok(!Array.isArray(pipelineUnion));
    const pipelineLaunched: string[] = [];
    const pipelinePort: UnionLaunchPort = { manifest: () => pipelineManifest, policy: loadBodyPickPolicy(), ledger: () => [], now: () => 0,
      picked() {}, async launch(_pick, env) { pipelineLaunched.push(env.taskId); return { ok: true, output: 'same' }; }, async release() {} };
    const pipelineState = await startShippedUnion(pipelineUnion, `${ctx.universeRoot}/pipeline`, pipelinePort);
    assert.deepEqual(pipelineState.path, ['run', 'done']);
    assert.deepEqual(pipelineLaunched, ['weave-pipeline:make#1', 'weave-pipeline:verify#1']);
    const pipelineFailedPort: UnionLaunchPort = { ...pipelinePort, async launch() { return { ok: false, output: 'failed' }; } };
    const pipelineFailed = await startShippedUnion(pipelineUnion, `${ctx.universeRoot}/pipeline-failed`, pipelineFailedPort);
    assert.deepEqual(pipelineFailed.path, ['run', 'failed']);
    ctx.recorder.event('union-weave', { pattern: 'pipeline', path: pipelineState.path, failure: pipelineFailed.path, launched: pipelineLaunched });
    return { ok: true };
  },
}];
