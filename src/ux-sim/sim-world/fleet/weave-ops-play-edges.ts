// WEAVE-OPS-PLAY-EDGES — Play runs an operations weave with every outside effect replaced and tries five edges
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runEdgeScenarios } from '../../../graph-v2/play/edges.js';
import { playWeave } from '../../../graph-v2/play/play.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const EXPECTED_AXES = ['node-fail', 'node-timeout', 'flaky-boundary', 'empty-trigger', 'clock-skew'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WEAVE-OPS-PLAY-EDGES',
    title: 'Play runs an operations weave with every outside effect replaced and tries five edges',
    async run(ctx) {
      const simRoot = join(ctx.universeRoot, 'sim-play');
      const outsideRoot = join(ctx.universeRoot, 'outside-sim');
      mkdirSync(simRoot, { recursive: true });
      mkdirSync(outsideRoot, { recursive: true });
      const sentinelPath = join(outsideRoot, 'sentinel.txt');
      writeFileSync(sentinelPath, 'untouched\n');

      const yaml = readFileSync(resolve(import.meta.dir, '../../../../graphs/ops/fed-observe.yaml'), 'utf8');
      const fullSet = {
        name: 'ops-stand-ins',
        seed: ctx.seed,
        stubs: {
          snapshot: { ok: true, outcome: 'ok', result: { snapshot: 'fresh' } },
          'done-mark': { ok: true, outcome: 'ok', result: { marked: true } },
          incident: { ok: true, outcome: 'ok', result: { raised: true } },
        },
      };

      // C1a: Happy Play with every outside effect replaced by a simulation stand-in.
      const happy = await playWeave({ yaml, root: simRoot, setOverride: fullSet });
      if (!happy.ok) {
        return simWorldFailure('ops-happy-play-failed', `ops happy Play failed: ${happy.error}`);
      }
      if (happy.play.status !== 'done' || happy.detail.lastNode !== 'done') {
        return simWorldFailure('ops-happy-not-done', `expected status=done, lastNode=done; got ${happy.play.status}, ${happy.detail.lastNode}`);
      }
      if (!happy.detail.calls.length || happy.detail.calls.some(c => c.answer !== 'stub')) {
        return simWorldFailure('ops-effect-not-stubbed', `expected all calls answered by stub, got ${JSON.stringify(happy.detail.calls.map(c => c.answer))}`);
      }
      ctx.recorder.event('ops-happy-play', { playId: happy.play.playId, calls: happy.detail.calls.length });

      // C1b: Five edge scenarios (all 5 axes exercised).
      const edges = await runEdgeScenarios({ yaml, root: simRoot, set: fullSet, count: 5, seed: ctx.seed });
      const axes = new Set(edges.rows.map(r => r.axis));
      if (edges.count !== 5 || edges.passed !== 5 || EXPECTED_AXES.some(a => !axes.has(a))) {
        return simWorldFailure(
          'ops-five-edges-failed',
          `expected 5/5 edges across all 5 axes; got ${edges.passed}/${edges.count} axes=${[...axes].join(',')}`,
        );
      }
      ctx.recorder.event('ops-five-edges', { passed: edges.passed, count: edges.count, axes: [...axes] });

      // C2: An outside effect without a stand-in stops Play.
      const noStandIn = await playWeave({ yaml, root: simRoot, setOverride: { name: 'no-stand-ins' } });
      if (noStandIn.ok || !noStandIn.error.startsWith('missing-stand-in:')) {
        return simWorldFailure(
          'missing-stand-in-did-not-stop',
          `expected missing-stand-in refusal when stand-in is absent; got ${JSON.stringify(noStandIn)}`,
        );
      }
      const partialStandIn = await playWeave({
        yaml,
        root: simRoot,
        setOverride: { name: 'partial-stand-ins', stubs: { snapshot: { ok: true, outcome: 'ok', result: { snapshot: 'fresh' } } } },
      });
      if (partialStandIn.ok || !partialStandIn.error.startsWith('missing-stand-in: done-mark')) {
        return simWorldFailure(
          'partial-stand-in-did-not-stop',
          `expected missing-stand-in refusal at done-mark; got ${JSON.stringify(partialStandIn)}`,
        );
      }
      ctx.recorder.event('ops-missing-stand-in-stopped', { first: noStandIn.error, partial: partialStandIn.error });

      // E1: Nothing outside the sim folder changes.
      const topEntries = readdirSync(ctx.universeRoot).sort();
      const outsideEntries = readdirSync(outsideRoot).sort();
      if (
        topEntries.join(',') !== 'outside-sim,sim-play' ||
        outsideEntries.join(',') !== 'sentinel.txt' ||
        readFileSync(sentinelPath, 'utf8') !== 'untouched\n' ||
        !existsSync(join(simRoot, 'weave-play', happy.play.playId, 'receipt.json'))
      ) {
        return simWorldFailure(
          'outside-sim-changed',
          `unexpected files outside sim folder: top=${topEntries.join(',')} outside=${outsideEntries.join(',')}`,
        );
      }
      ctx.recorder.event('ops-sim-isolation-verified', { simRoot });

      ctx.recorder.event('ops-play-edges-verified', {
        passedEdges: edges.passed,
        axes: [...axes],
        stoppedError: noStandIn.error,
      });
      return { ok: true };
    },
  },
];
