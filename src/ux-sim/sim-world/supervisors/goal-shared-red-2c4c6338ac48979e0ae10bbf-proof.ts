// GOAL-SHARED-RED-2C4C6338AC48979E0AE10BBF-PROOF — Serial release baseline RFC 24935 recorded figures and graph boundaries check passes
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SHARED-RED-2C4C6338AC48979E0AE10BBF-PROOF',
    title: 'Serial release baseline RFC 24935 recorded figures and graph boundaries check passes',
    async run(ctx) {
      const testRun = spawnSync(
        'bun',
        [
          'test',
          '-t',
          'serial release baseline',
          'scripts/release-loop/release-loop-graph-structure.test.ts',
          'scripts/release-loop/release-loop-graph.test.ts',
        ],
        { encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test' } },
      );

      const graphFile = resolve('graphs/release/release-loop.yaml');
      const lowered = lowerGraphV2(readFileSync(graphFile, 'utf8'), {
        label: graphFile,
        trustedRecipes: true,
        withoutUnits: true,
      });
      const nodes = Object.fromEntries((lowered.template?.nodes ?? []).map((node) => [node.nodeId, node]));
      const edges = Object.fromEntries((lowered.template?.edges ?? []).map((edge) => [edge.from, edge]));

      const actual = {
        testExitCode: testRun.status,
        lowerErrors: lowered.errors,
        prefetchRecipe: nodes.prefetch?.recipe,
        prepareOk: edges.prepare?.map?.ok,
        packedServiceOk: edges['packed-service']?.map?.ok,
        emergencySwitchKind: nodes['emergency-switch']?.kind,
        emergencyGateKind: nodes['emergency-gate']?.kind,
        prePrepareJoinNeeds: nodes['pre-prepare-join']?.needs,
      };
      const expected = {
        testExitCode: 0,
        lowerErrors: [],
        prefetchRecipe: 'cmd:docs',
        prepareOk: 'packed-service',
        packedServiceOk: 'upgrade',
        emergencySwitchKind: 'judge',
        emergencyGateKind: 'gate',
        prePrepareJoinNeeds: ['mac-smoke', 'pwa', 'export-check'],
      };

      ctx.recorder.event('serial-release-baseline-check', { actual, testStderr: testRun.stderr.slice(0, 400) });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        return simWorldFailure(JSON.stringify(actual), JSON.stringify(expected));
      }
      return { ok: true };
    },
  },
];
