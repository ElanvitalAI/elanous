// Done when: A one-sentence work request produces validated harness graph YAML.
// Done when: Script work is rejected outside a graph code node.
// Done when: Generated graph and recipes run through the graph runner to done.
// Scope: wizard authoring and execution boundary; this does not prove adoption by every client.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { generateGraphFromPrompt } from '../../../graph-wizard/generate.js';
import { runGraph } from '../../../graph-runner/runner.js';
import type { SimWorldScenario } from '../types.js';

const graph = `graph_id: scene-work
loop: { title: Work }
version: 1
entry_node: work
terminal_nodes: [done, failed]
nodes:
  - { node_id: work, kind: agent, recipe: 'cmd:work', max_visits: 1 }  # Work | llm | Summarize the request
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }  # Done
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }  # Failed
edges:
  - { from: work, on: outcome, map: { ok: done, fail: failed } }
`;
const reply = (yaml: string) => `SLUG: scene-work\nSUMMARY: work\n\`\`\`yaml\n${yaml}\`\`\``;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-FIRST-AUTHORING',
  title: 'Graph wizard authors runnable graph-first work from one sentence',
  async run(ctx) {
    const graphsDir = join(ctx.universeRoot, 'templates');
    mkdirSync(graphsDir, { recursive: true });
    const prompts: string[] = [];
    const deps = { graphsDir, existingIds: () => new Set<string>(), maxAttempts: 1,
      callLLM: async (prompt: string) => { prompts.push(prompt); return reply(graph); } };
    ctx.recorder.step('one-sentence');
    const result = await generateGraphFromPrompt({ prompt: 'Summarize this work request.' }, deps);
    const parsed = parseYaml(result.yaml) as { nodes?: Array<{ node_id?: string }> } | null;
    ctx.recorder.event('wizard.generated', { ok: result.ok, issues: result.issues, calls: prompts.length });
    if (!result.ok || prompts.length !== 1 || !prompts[0]?.includes('Summarize this work request.') || JSON.stringify(parsed?.nodes?.map(node => node.node_id)) !== JSON.stringify(['work', 'done', 'failed']))
      return { ok: false, diff: 'one sentence did not produce validated graph YAML', reason: 'one sentence did not produce validated graph YAML' };

    ctx.recorder.step('script-boundary');
    const scriptGraph = graph.replace('Work | llm | Summarize the request', 'Work | custom | scripts/report.ts');
    const script = await generateGraphFromPrompt({ prompt: 'Run scripts/report.ts.' }, { ...deps, callLLM: async () => reply(scriptGraph) });
    ctx.recorder.event('wizard.script-boundary', { accepted: script.ok, issues: script.issues });
    if (script.ok) return { ok: false, diff: 'wizard accepts script work in an agent node instead of a code node', reason: 'wizard accepts script work in an agent node instead of a code node' };

    ctx.recorder.step('run-generated');
    if (!result.recipes) return { ok: false, diff: 'wizard omitted recipes', reason: 'wizard omitted recipes' };
    const path = join(ctx.universeRoot, 'work.yaml');
    writeFileSync(path, result.yaml);
    writeFileSync(join(ctx.universeRoot, 'recipes.yaml'), result.recipes);
    const run = await runGraph(path, { deps: { root: join(ctx.universeRoot, 'runs'),
      runBash: async () => ({ stdout: '{"outcome":"ok"}\n', stderr: '', exitCode: 0 }) } });
    ctx.recorder.event('wizard.run', { status: run.status, path: run.path });
    if (run.status !== 'done' || JSON.stringify(run.path) !== JSON.stringify(['work', 'done']))
      return { ok: false, diff: 'generated graph did not run work then done', reason: 'generated graph did not run work then done' };
    return { ok: true };
  },
}];
