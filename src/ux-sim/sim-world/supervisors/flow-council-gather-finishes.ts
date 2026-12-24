import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runFlowNode } from '../../../kit/flow-council/node.js';
import { fileHeadFilesCache } from '../../../kit/feature-overlap/live.js';
import { prHeadFiles } from '../../../kit/feature-overlap/git.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as councilScenarios } from './COUNCIL-MEETS-ON-WHAT-IT-HAS.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLOW-COUNCIL-GATHER-FINISHES',
  title: 'Flow council gather finishes within its budget',
  async run(ctx) {
    const root = ctx.universeRoot;
    const council = await councilScenarios[0]!.run({ ...ctx, universeRoot: join(root, 'selection') });
    if (!council.ok) return simWorldFailure(`Bottleneck selection: ${council.diff}`, 'council did not select and record a bottleneck');
    const start = Date.parse('2026-12-22T00:00:00Z');
    const cachePath = join(root, 'overlap-cache.json');
    let reads = 0;
    const diff = () => { reads++; return { status: 0, out: 'src/example.ts\n' }; };
    const heads = Array.from({ length: 30 }, (_, i) => (i + 1).toString(16).padStart(40, '0'));
    const firstCache = fileHeadFilesCache(cachePath, start, 60_000);
    if (!firstCache) return simWorldFailure('head cache unavailable', 'overlap work not carried');
    for (const head of heads) prHeadFiles(diff, root, 'f'.repeat(40), head, 1_000, firstCache.cache);
    const secondCache = fileHeadFilesCache(cachePath, start + 1_000, 60_000);
    if (!secondCache) return simWorldFailure('next head cache unavailable', 'overlap work not carried');
    for (const head of heads) prHeadFiles(diff, root, 'f'.repeat(40), head, 1_000, secondCache.cache);
    if (reads !== 35) return simWorldFailure(`interrupted cache: ${reads} reads, expected 35`, 'overlap work not carried');
    const prs = Array.from({ length: 50 }, (_, i) => ({
      number: i + 1, headRefOid: (i + 1).toString(16).padStart(40, '0'),
      title: `PR ${i + 1}`, body: '', state: 'OPEN', isDraft: false,
      changedFiles: 1, files: [{ path: `src/fixture-${i}.ts` }],
    }));
    const git = () => ({ status: 1, out: '' });
    const graphRoot = join(root, 'graph');
    const graph = await runGraph(join(process.cwd(), 'graphs/triggers/flow-council.yaml'), {
      input: { vars: { stateRoot: graphRoot } }, quiet: true,
      deps: {
        root,
        runBash: async (_command, opts) => {
          const graphContext = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as Parameters<typeof runFlowNode>[0];
          const output = await runFlowNode(graphContext, start, undefined, undefined, undefined,
            { repo: root, slug: 'sim/test', governorPolicy: null, openPrs: prs, git, left: () => 0 });
          return { exitCode: 0, stdout: JSON.stringify(output), stderr: '' };
        },
        callLLM: async () => JSON.stringify({ choice: 'defer', rationale: 'Overlap not measured' }),
      },
    });
    if (graph.status !== 'done') return simWorldFailure(`graph status: ${graph.status}`, 'real council graph did not complete');
    const graphLines = readFileSync(join(graphRoot, 'flow-council/decisions.jsonl'), 'utf8').trim().split('\n');
    if (graphLines.length !== 1 || JSON.parse(graphLines[0]!).kind !== 'defer') {
      return simWorldFailure(`graph decision lines: ${graphLines.length}`, 'real council graph did not record one decision');
    }
    let successes = 0;
    let worstMs = 0;
    for (let i = 0; i < 48; i++) {
      const now = start + i * 30 * 60_000;
      const before = performance.now();
      const gather = await runFlowNode({ input: { vars: { stateRoot: root } }, nodeInput: { operation: 'gather' }, outputs: {} }, now,
        undefined, undefined, undefined, { repo: root, slug: 'sim/test', governorPolicy: null, openPrs: prs, git, left: () => 0 });
      const duration = performance.now() - before;
      worstMs = Math.max(worstMs, duration);
      if (!('unmeasured' in gather)) return simWorldFailure(`gather ${i}: missing agenda`, 'gather did not return an agenda');
      if (gather.outcome !== 'ok' || duration >= 90_000 || !gather.unmeasured.some(x => /not read|not measured|cut short/i.test(x))) {
        return simWorldFailure(`gather ${i}: ${gather.outcome}, ${Math.round(duration)}ms, unmeasured=${JSON.stringify(gather.unmeasured)}`, 'gather did not finish with unmeasured work');
      }
      const act = await runFlowNode({ input: { vars: { stateRoot: root } }, nodeInput: { operation: 'act' },
        outputs: { gather, chair: { choice: 'defer', rationale: 'Overlap not measured' } } }, now);
      if (act.outcome === 'ok') successes++;
    }
    const lines = readFileSync(join(root, 'flow-council/decisions.jsonl'), 'utf8').trim().split('\n');
    const ratio = successes / 48;
    ctx.recorder.event('simkit.metric', { tasks: 48, completed: successes, timeMs: worstMs });
    if (ratio < 0.95 || lines.length !== 48 || lines.some(line => JSON.parse(line).kind !== 'defer')) {
      return simWorldFailure(`successes=${successes}/48 decisions=${lines.length}`, '24-hour decision record incomplete');
    }
    return { ok: true };
  },
}];
