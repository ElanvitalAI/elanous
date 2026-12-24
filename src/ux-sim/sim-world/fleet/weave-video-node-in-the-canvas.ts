// Partial cell evidence: a provider's empty result is not accepted as a generated file.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGenJob, type GenPorts, type GenProvider } from '../../../graph-runner/gen-job.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { emptyGraphCapabilityRegistry } from '../../../graph-runner/capabilities.js';
import { registerDesignGenJob } from '../../../graph-runner/capability-providers/genjob-design.js';
import { addDesignGenNode, emptyGraph, toYaml } from '../../../../apps/pwa/src/components/editor/graph-canvas-model.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-VIDEO-NODE-IN-THE-CANVAS', title: 'Generation refuses empty provider files',
  async run(ctx) {
    let row: { provider: string; jobId: string } | null = null;
    let submissions = 0, empty = true;
    const path = join(ctx.universeRoot, 'generated-video');
    const ports: GenPorts = {
      now: Date.now, sleep: async () => {},
      store: async bytes => { writeFileSync(path, bytes); return { mediaRef: path }; },
      ledger: { load: () => row, save: (_key, value) => { row = value; }, clear: () => { row = null; } },
      log: () => {},
    };
    const provider: GenProvider = {
      name: 'video', submit: async () => { submissions++; return { jobId: 'job-1' }; },
      poll: async () => ({ state: 'done', resultId: 'result-1' }),
      fetch: async () => ({ bytes: new Uint8Array(empty ? [] : [7, 8]), mime: 'video/mp4' }),
      cost: async () => ({ usd: 1, credits: null, payer: 'owner' }),
    };
    const request = { key: 'run-node', input: {}, options: {}, providers: [provider], pollMs: 1, timeoutMs: 10 };
    const first = await runGenJob(request, ports);
    if (first.exit !== 'needs-human' || first.why !== 'The result is ready but could not be kept: Provider returned an empty file') return simWorldFailure(JSON.stringify(first), 'empty file accepted');
    empty = false;
    const second = await runGenJob(request, ports);
    if (second.exit !== 'done' || submissions !== 1 || JSON.stringify([...readFileSync(path)]) !== '[7,8]') return simWorldFailure(JSON.stringify(second), 'retry did not reuse provider job and store its file');
    const graphFile = join(ctx.universeRoot, 'graph.yaml');
    const designFile = join(ctx.universeRoot, 'design.txt');
    writeFileSync(graphFile, toYaml(addDesignGenNode(emptyGraph('design-canvas')).graph));
    writeFileSync(join(ctx.universeRoot, 'recipes.yaml'), '{}\n');
    let ask: unknown;
    const designPorts: GenPorts = { ...ports, store: async bytes => { writeFileSync(designFile, bytes); return { mediaRef: 'media:design' }; } };
    const registry = registerDesignGenJob(emptyGraphCapabilityRegistry(), {
      findSystem: async () => null,
      submit: async value => { ask = value.ask; return { jobId: 'design-job' }; },
      poll: async () => ({ state: 'done', resultId: 'design-result' }),
      fetch: async () => ({ bytes: new TextEncoder().encode('design file'), mime: 'text/plain' }),
      cost: async () => ({ usd: null, credits: null, payer: 'owner' }),
    }, designPorts, { pollMs: 1, timeoutMs: 100 });
    const graph = await runGraph(graphFile, { runId: 'design-run', input: { ask: 'A shop' }, quiet: true,
      deps: { root: join(ctx.universeRoot, 'state'), capabilityProviders: registry } });
    if (graph.status !== 'done' || ask !== 'A shop' || readFileSync(designFile, 'utf8') !== 'design file') return simWorldFailure(JSON.stringify({ status: graph.status, ask }), 'design palette did not run its provider');
    ctx.recorder.event('gen-job.empty-file', { rejected: true, submissions, designGraph: graph.status });
    return { ok: true };
  },
}];
