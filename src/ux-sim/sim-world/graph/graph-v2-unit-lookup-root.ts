import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ImportDropResult } from '../../../graph-v2/import-drop.js';
import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import { handleGraphsV2 } from '../../../nexus/api/graphs-v2-api.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const text = readFileSync(join(import.meta.dir,
  '../../../../plugins/marketplace-market-data/sims/n8n/execute-workflow-default.json'), 'utf8');
const path = '/v1/graphs/import';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-V2-UNIT-LOOKUP-ROOT',
  title: 'Graph v2 unit lookup ignores the daemon working directory',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'checkout');
    const empty = join(ctx.universeRoot, 'empty');
    const nested = join(repo, 'unrelated', 'fixtures');
    mkdirSync(nested, { recursive: true });
    mkdirSync(empty, { recursive: true });
    // A recursive cwd index would pick this broken declaration before the packaged plugin.
    writeFileSync(join(nested, 'market-quote.unit.yaml'), 'graph_id: market-quote\nversion: 1\nunit: {}\n');
    const original = process.cwd();
    const samples = { repo: [] as number[], empty: [] as number[] };
    try {
      // Warm both paths, then take paired medians to limit scheduler and GC noise.
      for (let round = 0; round <= 3; round++) {
        for (const cwd of ['empty', 'repo'] as const) {
          process.chdir(cwd === 'repo' ? repo : empty);
          const response = await handleGraphsV2('POST', path, new Request(`file://${path}`, {
            method: 'POST', body: JSON.stringify({ name: 'quote.json', text }),
          }), { root: ctx.universeRoot });
          const result = await response.json() as ImportDropResult;
          if (response.status !== 200 || result.format !== 'n8n' || !result.graphYaml)
            return simWorldFailure(`${cwd}: expected n8n graph, got HTTP ${response.status} ${JSON.stringify(result.report)}`);
          const start = performance.now();
          const lowered = lowerGraphV2(result.graphYaml);
          if (round) samples[cwd].push(performance.now() - start);
          const node = lowered.template?.nodes.find(n => n.call);
          // One capability and four terminal gates in the packaged market-quote unit.
          if (lowered.errors.length || node?.call !== 'market-quote@^1' || node.budget?.innerSteps !== 5)
            return simWorldFailure(`${cwd}: expected market-quote@^1 with five steps, got ${JSON.stringify({ node, errors: lowered.errors })}`);
        }
      }
    } finally {
      process.chdir(original);
    }
    const median = (times: number[]) => times.sort((a, b) => a - b)[1]!;
    const rootMs = median(samples.repo);
    const emptyMs = median(samples.empty);
    ctx.recorder.event('graph.unit-lookup', { rootMs, emptyMs });
    return Math.max(rootMs, emptyMs) < 2 * Math.min(rootMs, emptyMs)
      ? { ok: true } : simWorldFailure(`Expected lowering within 2x, got root=${rootMs}ms empty=${emptyMs}ms`);
  },
}];
