// PROMISE-KEPT-WEAVE-UNION-TEMPLATES — Each union pattern of UNION-SPEC is one weave unit with its own exits
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { parseUnionSpec, loadUnionPolicy } from '../../../kit/union-spec/schema.js';
import { runUnionGridChunk, startShippedUnion } from '../../../kit/union-spec/weave.js';
import type { UnionLaunchPort } from '../../../kit/union-spec/map-reduce.js';
import { runUnionPipeline } from '../../../kit/union-spec/teammates.js';
import { parseGraphTemplateYaml } from '../../../self-implement/graph-yaml.js';
import { loadBodyPickPolicy, type BodyManifestRow } from '../../../worker/body-picker.js';
import { captainWeaveStage } from '../supervisors/union-pattern-teammates.js';
import type { SimWorldScenario } from '../types.js';

const ALL_PATTERNS = ['map-reduce', 'race', 'vote', 'teammates', 'pipeline'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-WEAVE-UNION-TEMPLATES',
    title: 'Each union pattern of UNION-SPEC is one weave unit with its own exits',
    async run(ctx) {
      const seed = ctx.seed || 1;
      const weaveDir = join(import.meta.dir, '../../../../graphs/unions/templates/weave');
      for (const pattern of ALL_PATTERNS) {
        const file = join(weaveDir, `${pattern}.yaml`);
        const parsed = parseGraphTemplateYaml(readFileSync(file, 'utf8'), file);
        assert.deepEqual(parsed.errors, [], `weave unit ${pattern}.yaml should parse cleanly`);
        assert.ok(parsed.template?.unit?.exits?.length, `weave unit ${pattern}.yaml must declare exits`);
      }

      const manifest: BodyManifestRow[] = [{
        body: 'synthetic',
        rank: 0,
        memoryMb: null,
        measured: [],
        operations: [],
        capability: {
          verbs: ['research', 'make', 'verify'],
          levels: Object.values(loadUnionPolicy().levels),
          maxRuntimeMs: Number.MAX_SAFE_INTEGER,
          idleTimeoutMs: null,
          checkpoint: true,
          resume: true,
          relay: true,
          brains: ['synthetic'],
          paths: [],
          hosts: [{ host: 'host', os: process.platform, spot: false, available: true, brains: ['synthetic'], tools: [], expiresAt: Number.MAX_SAFE_INTEGER }],
        },
      }];

      for (const pattern of ['map-reduce', 'race', 'vote'] as const) {
        const topology = pattern === 'map-reduce'
          ? { pattern, map: { body: 'reader', over: { items: ['a', 'b'] }, shardSize: 1 }, reduce: { strategy: 'concat' } }
          : { pattern, map: { body: 'reader', replicas: 2 }, reduce: pattern === 'race' ? { strategy: 'first-ok' } : { strategy: 'k-of-n', k: 2, judge: 'reader' } };
        const union = parseUnionSpec(stringify({
          apiVersion: 'elanous/v1',
          kind: 'Union',
          metadata: { name: `promise-${pattern}-s${seed}` },
          spec: { goal: `Read seed ${seed}`, bodies: { reader: { needs: { verbs: ['research'], level: 'L1' } } }, topology, failure: { retry: 0 } },
        }));
        assert.ok(!Array.isArray(union));
        const launched: string[] = [];
        const weaveBodies: string[] = [];
        const released: string[] = [];
        const port: UnionLaunchPort = {
          manifest: () => manifest,
          policy: loadBodyPickPolicy(),
          ledger: () => [],
          now: () => seed,
          picked() {},
          async launch(pick, env) { launched.push(env.taskId); weaveBodies.push(`${env.taskId}:${pick.body}@${pick.host}`); return { ok: true, output: 'same' }; },
          async release(id) { released.push(id); },
        };
        const state = await startShippedUnion(union, `${ctx.universeRoot}/${pattern}`, port);
        assert.deepEqual(state.path, ['run', 'done']);
        assert.equal(released.length, launched.length);
        if (pattern !== 'race') {
          const directBodies: string[] = [];
          await runUnionGridChunk(union, {
            ...port,
            async launch(pick, env) { directBodies.push(`${env.taskId}:${pick.body}@${pick.host}`); return { ok: true, output: 'same' }; },
            async release() {},
          });
          assert.deepEqual([...weaveBodies].sort(), [...directBodies].sort(), `${pattern} weave and direct union must start the same bodies`);
        }
        const failedPort: UnionLaunchPort = { ...port, async launch() { return { ok: false, output: 'failed' }; } };
        const failed = await startShippedUnion(union, `${ctx.universeRoot}/${pattern}-failed`, failedPort);
        assert.deepEqual(failed.path, ['run', pattern === 'map-reduce' ? 'needs-human' : 'no-quorum']);
      }

      const teamOk = await captainWeaveStage(`${ctx.universeRoot}/teammates`);
      assert.equal(teamOk.result.ok, true);
      const teamFailed = await captainWeaveStage(`${ctx.universeRoot}/teammates-failed`, true);
      assert.equal(teamFailed.result.ok, false);

      const pipelineSpec = parseUnionSpec(stringify({
        apiVersion: 'elanous/v1',
        kind: 'Union',
        metadata: { name: `promise-pipeline-s${seed}` },
        spec: {
          goal: `Build and verify seed ${seed}`,
          bodies: {
            maker: { needs: { verbs: ['make'], level: 'L1' } },
            checker: { needs: { verbs: ['verify'], level: 'L1' } },
          },
          topology: {
            pattern: 'pipeline',
            stages: [
              { name: 'make', body: 'maker' },
              { name: 'verify', body: 'checker', gate: 'focused-tests' },
            ],
          },
          failure: { retry: 1 },
        },
      }));
      assert.ok(!Array.isArray(pipelineSpec));

      const loopPrompts: string[] = [];
      const loopLaunched: string[] = [];
      const loopBodies: string[] = [];
      const loopReleased: string[] = [];
      let verifyCalls = 0;
      const loopPort: UnionLaunchPort = {
        manifest: () => manifest,
        policy: loadBodyPickPolicy(),
        ledger: () => [],
        now: () => seed,
        picked() {},
        async launch(pick, env) {
          loopLaunched.push(env.taskId);
          loopBodies.push(`${env.taskId}:${pick.body}@${pick.host}`);
          loopPrompts.push(env.prompt);
          if (env.taskId.includes(':verify#') && ++verifyCalls === 1) {
            return { ok: false, output: `missing test s${seed}` };
          }
          return { ok: true, output: 'ok' };
        },
        async release(id) { loopReleased.push(id); },
      };
      const loopState = await startShippedUnion(pipelineSpec, `${ctx.universeRoot}/pipeline-loop`, loopPort);
      assert.deepEqual(loopState.path, ['run', 'done']);
      assert.deepEqual(loopLaunched, [
        `promise-pipeline-s${seed}:make#1`,
        `promise-pipeline-s${seed}:verify#1`,
        `promise-pipeline-s${seed}:make#2`,
        `promise-pipeline-s${seed}:verify#2`,
      ]);
      assert.ok(loopPrompts[2]?.includes(`Finding: missing test s${seed}`), 'make#2 must receive verify#1 finding');
      assert.equal(loopReleased.length, loopLaunched.length);

      const againBodies: string[] = [];
      let againVerifyCalls = 0;
      const again = await startShippedUnion(pipelineSpec, `${ctx.universeRoot}/pipeline-again`, {
        ...loopPort,
        async launch(pick, env) {
          againBodies.push(`${env.taskId}:${pick.body}@${pick.host}`);
          if (env.taskId.includes(':verify#') && ++againVerifyCalls === 1) return { ok: false, output: `missing test s${seed}` };
          return { ok: true, output: 'ok' };
        },
        async release() {},
      });
      assert.deepEqual(again.path, ['run', 'done']);
      assert.deepEqual(loopBodies, againBodies, 'pipeline weave starts the same bodies on a second shipped entry');

      const directBodies: string[] = [];
      let directVerifyCalls = 0;
      const direct = await runUnionPipeline(pipelineSpec, {
        ...loopPort,
        async launch(pick, env) {
          directBodies.push(`${env.taskId}:${pick.body}@${pick.host}`);
          if (env.taskId.includes(':verify#') && ++directVerifyCalls === 1) return { ok: false, output: `missing test s${seed}` };
          return { ok: true, output: 'ok' };
        },
        async release() {},
      });
      assert.equal(direct.outcome, 'done');
      assert.deepEqual(loopBodies, directBodies, 'pipeline weave and direct pipeline must start the same bodies');

      // Seat replacement and refusal: when primary host has no free seat, a capable replacement host is selected;
      // when no host has a free seat, no body launches and the weave exits failed.
      const replacementManifest: BodyManifestRow[] = [{
        ...manifest[0]!,
        capability: {
          ...manifest[0]!.capability!,
          hosts: [
            { host: 'busy-host', os: process.platform, spot: false, available: false, brains: ['synthetic'], tools: [], expiresAt: Number.MAX_SAFE_INTEGER },
            { host: 'free-host', os: process.platform, spot: false, available: true, brains: ['synthetic'], tools: [], expiresAt: Number.MAX_SAFE_INTEGER },
          ],
        },
      }];
      const replacedHosts: string[] = [];
      const replacedState = await startShippedUnion(pipelineSpec, `${ctx.universeRoot}/pipeline-replace`, {
        ...loopPort,
        manifest: () => replacementManifest,
        async launch(pick) { replacedHosts.push(pick.host); return { ok: true, output: 'ok' }; },
        async release() {},
      });
      assert.deepEqual(replacedState.path, ['run', 'done']);
      assert.deepEqual(replacedHosts, ['free-host', 'free-host']);

      const noSeatManifest: BodyManifestRow[] = [{
        ...manifest[0]!,
        capability: {
          ...manifest[0]!.capability!,
          hosts: [{ host: 'busy-host', os: process.platform, spot: false, available: false, brains: ['synthetic'], tools: [], expiresAt: Number.MAX_SAFE_INTEGER }],
        },
      }];
      let noSeatLaunches = 0;
      const noSeatState = await startShippedUnion(pipelineSpec, `${ctx.universeRoot}/pipeline-noseat`, {
        ...loopPort,
        manifest: () => noSeatManifest,
        async launch() { noSeatLaunches++; return { ok: true, output: 'ok' }; },
        async release() {},
      });
      assert.deepEqual(noSeatState.path, ['run', 'failed']);
      assert.equal(noSeatLaunches, 0);

      const failLaunched: string[] = [];
      const failReleased: string[] = [];
      const failPort: UnionLaunchPort = {
        ...loopPort,
        async launch(_pick, env) {
          failLaunched.push(env.taskId);
          if (env.taskId.includes(':verify#')) return { ok: false, output: 'still failing' };
          return { ok: true, output: 'built' };
        },
        async release(id) { failReleased.push(id); },
      };
      const failState = await startShippedUnion(pipelineSpec, `${ctx.universeRoot}/pipeline-fail`, failPort);
      assert.deepEqual(failState.path, ['run', 'failed']);
      assert.equal(failReleased.length, failLaunched.length);

      ctx.recorder.event('promise-kept-weave-union-templates', {
        seed,
        patterns: ALL_PATTERNS,
        loopLaunched,
        replacedHosts,
        pipelineDone: loopState.path,
        pipelineFailed: failState.path,
      });
      return { ok: true };
    },
  },
];
