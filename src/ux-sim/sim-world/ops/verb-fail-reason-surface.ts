import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { researchUnitOutput } from '../../../../scripts/graph-units/verbs/research.js';
import { watchUnitOutput } from '../../../../scripts/graph-units/verbs/watch.js';
import { readGraphRun, runGraph } from '../../../graph-runner/runner.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VERB-FAIL-REASON-SURFACE',
  title: 'Failed watch and research runs explain why they failed',
  async run(ctx) {
    const root = ctx.universeRoot;
    const mismatches = [];
    for (const [verb, answer, expected] of [
      ['watch', '', 'verb-watch requires context.condition (structured predicate), context.watch, or watch grammar in ask'],
      ['research', 'An uncited claim.', 'grounding citation required: no verifiable http(s) source URL found'],
      ['research', 'A cited claim https://example.org/source', null],
    ] as const) {
      const graph = resolve(import.meta.dir, '../../../../graphs/units/verbs', verb + '.yaml');
      const run = await runGraph(graph, {
        input: { ask: 'Check the claim' }, quiet: true, routeGraphEvents: false,
        deps: { root, async runBash(command, options) {
          if (!command.includes('verbs/' + verb + '.ts')) throw new Error('Unexpected recipe');
          const { input } = JSON.parse(readFileSync(options.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
          const output = verb === 'watch' ? await watchUnitOutput(input)
            : await researchUnitOutput(input.ask, async topic => ({
              topic, skill: 'omni-crawl', ok: true, output: answer, durationMs: 0,
              startedAt: '2026-12-01T00:00:00Z', finishedAt: '2026-12-01T00:00:00Z',
            }));
          return { stdout: JSON.stringify(output), stderr: '', exitCode: 0 };
        } },
      });
      const ledger = readGraphRun(run.graphId, run.runId, root);
      const cli = await simCli(['graph', 'runs', 'status', run.runId, '--json'], {
        stateRoot: root, configRoot: root, allowPaths: [['graph', 'runs', 'status']],
      });
      if (cli.exitCode !== 0) throw new Error(cli.stderr);
      const status = JSON.parse(cli.stdout);
      const summary = status.nodes.find((node: { nodeId: string }) => node.nodeId === verb)?.summary;
      const observed = { verb, status: status.status, ledger: ledger.reason, reason: status.reason, summary };
      ctx.recorder.event('verb.status', observed);
      const reason = expected === null ? undefined : verb + ': ' + expected;
      if (status.status !== (expected === null ? 'done' : 'failed') || ledger.reason !== reason ||
          status.reason !== reason || summary !== expected) mismatches.push(observed);
    }
    return mismatches.length ? { ok: false, diff: JSON.stringify(mismatches) } : { ok: true };
  },
}];
