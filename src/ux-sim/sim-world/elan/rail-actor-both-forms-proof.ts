// ELAN-ASK-RUN-BA9C072C-EBFF-44AB-A8DC-B79C6507AA36-1 — Rail actor tests read both graph forms
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { graphDocument, readGraphFile } from '../../../graph-v2/graph-document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const RAIL_GRAPH = join(REPO_ROOT, 'graphs', 'ops', 'rail.yaml');
const EXPECTED_RAIL_ACTOR = 'RAIL_ACTOR="${OPS_IN_ACTOR:-graph:rail}"';
const EXPECTED_ELANOUS_ACTOR = 'ELANOUS_ACTOR="${OPS_IN_ACTOR:-graph:rail}"';
const PROOF_ONLY_CHANGE = 'Changes: tests only — rail actor tests and simulation proof exercise existing graph-reader behavior without changing product code.';

type RailGraphDoc = { nodes?: Array<{ node_id?: string; input?: { run?: string } }> };

function installRunOf(doc: unknown): string {
  const nodes = (doc as RailGraphDoc | null)?.nodes ?? [];
  const byId = new Map(nodes.map(n => [n.node_id, n]));
  return byId.get('install')?.input?.run ?? '';
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RAIL-ACTOR-BOTH-FORMS-PROOF',
    title: 'Rail actor tests read both graph forms',
    async run(ctx) {
      const oldDoc = readGraphFile(RAIL_GRAPH);
      const oldRun = installRunOf(oldDoc);
      if (!oldRun.includes(EXPECTED_RAIL_ACTOR) || !oldRun.includes(EXPECTED_ELANOUS_ACTOR)) {
        return simWorldFailure(
          'readGraphFile(rail.yaml) missing expected actor exports',
          `install.input.run=${oldRun}`,
        );
      }

      const { text: weaveText, notCarried } = weaveFromOldForm(readFileSync(RAIL_GRAPH, 'utf8'));
      if (notCarried.length !== 0) {
        return simWorldFailure(
          'weaveFromOldForm(rail.yaml) dropped fields',
          `notCarried=${JSON.stringify(notCarried)}`,
        );
      }
      const weaveDoc = graphDocument(weaveText, RAIL_GRAPH, { justToShow: true });
      const weaveRun = installRunOf(weaveDoc);
      if (!weaveRun.includes(EXPECTED_RAIL_ACTOR) || !weaveRun.includes(EXPECTED_ELANOUS_ACTOR)) {
        return simWorldFailure(
          'graphDocument(Weave rail.yaml) missing expected actor exports',
          `install.input.run=${weaveRun}`,
        );
      }

      const tests = [
        { name: 'graphs/ops/rail.yaml install run exports RAIL_ACTOR alongside ELANOUS_ACTOR', assertions: 2 },
        { name: 'graphs/ops/rail.yaml install run exports RAIL_ACTOR alongside ELANOUS_ACTOR in Weave form', assertions: 3 },
      ];
      for (const { name, assertions } of tests) {
        // The old-form name is a prefix of the Weave name, so match it exactly.
        const pattern = `^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
        const result = spawnSync(process.execPath, ['test', 'scripts/ops/rail-graph-actor.test.ts', '--test-name-pattern', pattern], {
          cwd: REPO_ROOT, encoding: 'utf8', timeout: 30000,
        });
        const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
        ctx.recorder.event('rail-actor.tests', { name, status: result.status, output });
        if (result.error || result.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output) || !new RegExp(`\\b${assertions} expect\\(\\) calls\\b`).test(output)) {
          return simWorldFailure(
            `Expected named rail actor test to pass with ${assertions} assertions and 0 failures`,
            `name=${name}, status=${result.status}, error=${result.error?.message ?? 'none'}\n${output}`,
          );
        }
      }

      ctx.recorder.event('rail-actor.both-forms', {
        graph: 'graphs/ops/rail.yaml',
        proofOnlyChange: PROOF_ONLY_CHANGE,
        oldHasRailActor: oldRun.includes(EXPECTED_RAIL_ACTOR),
        oldHasElanousActor: oldRun.includes(EXPECTED_ELANOUS_ACTOR),
        weaveHasRailActor: weaveRun.includes(EXPECTED_RAIL_ACTOR),
        weaveHasElanousActor: weaveRun.includes(EXPECTED_ELANOUS_ACTOR),
      });
      return { ok: true };
    },
  },
];
