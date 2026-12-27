// ELAN-ASK-RUN-BA9C072C-EBFF-44AB-A8DC-B79C6507AA36-1 — Rail actor tests read both graph forms
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { graphDocument, readGraphFile } from '../../../graph-v2/graph-document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const RAIL_GRAPH = join(REPO_ROOT, 'graphs', 'ops', 'rail.yaml');
const EXPECTED_RAIL_ACTOR = 'RAIL_ACTOR="${OPS_IN_ACTOR:-graph:rail}"';
const EXPECTED_ELANOUS_ACTOR = 'ELANOUS_ACTOR="${OPS_IN_ACTOR:-graph:rail}"';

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

      ctx.recorder.event('rail-actor.both-forms', {
        graph: 'graphs/ops/rail.yaml',
        oldHasRailActor: oldRun.includes(EXPECTED_RAIL_ACTOR),
        oldHasElanousActor: oldRun.includes(EXPECTED_ELANOUS_ACTOR),
        weaveHasRailActor: weaveRun.includes(EXPECTED_RAIL_ACTOR),
        weaveHasElanousActor: weaveRun.includes(EXPECTED_ELANOUS_ACTOR),
      });
      return { ok: true };
    },
  },
];
