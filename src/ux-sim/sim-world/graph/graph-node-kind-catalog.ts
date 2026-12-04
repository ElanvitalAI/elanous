// Done when: the shipped catalog describes when to use prompt, code, decision, gate, hitl, fan-out, subgraph, autopsy and recover, and lists verbs.
// Done when: `eln graph kinds` exposes those descriptions and examples to a person.
// Done when: a harness graph author receives the catalog guidance automatically in the model prompt.
// Done when: the graph-variant planning author also receives the catalog guidance automatically in its model prompt.
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { join } from 'node:path';
import { loadNodeKindCatalog } from '../../../graph-kinds/catalog.js';
import { designGraphVariantPlan, generateGraphFromPrompt } from '../../../graph-wizard/generate.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-NODE-KIND-CATALOG',
  title: 'Graph node kinds are discoverable and injected into agent contexts',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, ok: boolean, reason: string) => {
      ctx.recorder.step(name);
      ctx.recorder.event('graph-kinds.check', { name, ok });
      if (!ok) failures.push(reason);
    };
    const { catalog, errors } = loadNodeKindCatalog();
    const required = ['prompt', 'code-body', 'decision', 'gate', 'hitl', 'fan-out', 'subgraph', 'autopsy@1', 'recover@1'];
    check('catalog', !!catalog && errors.length === 0 && required.every((kind) => {
      const row = catalog.kinds.find((item) => item.kind === kind);
      return !!row?.when && !!row.avoid && !!row.example;
    }) && ['watch', 'research', 'decide', 'make', 'execute', 'verify', 'remember'].every((verb) => catalog.verbs.some((v) => v.verb === verb)),
    'catalog does not describe all required kinds and verbs');

    const cli = spawnElanousSync(['graph', 'kinds'], {
      cwd: ctx.universeRoot, stateDir: join(ctx.universeRoot, 'state'), encoding: 'utf8', timeout: 30000,
      env: { ...process.env, HOME: ctx.universeRoot, ELANOUS_CONFIG_DIR: join(ctx.universeRoot, 'config') },
    });
    const text = String(cli.stdout ?? '');
    check('cli', cli.status === 0 && ['prompt [core]', 'decision [core]', 'code-body [pattern]', 'gate [core]', 'hitl [core]', 'fan-out [pattern]', 'subgraph [core]', 'autopsy@1 [unit]', 'recover@1 [unit]', 'verb-verify@1', 'avoid:', 'e.g.'].every((s) => text.includes(s)),
      'graph kinds does not display all required kinds, verbs and guidance');

    let authorPrompt = '';
    await generateGraphFromPrompt({ prompt: 'Create a graph', kind: 'harness' }, {
      graphsDir: join(ctx.universeRoot, 'empty-graphs'), existingIds: () => new Set(), maxAttempts: 1,
      callLLM: async (prompt) => { authorPrompt = prompt; return '{}'; },
    });
    check('harness-author', ['[decision] decision:', '[code]', '[flow]', '[unit]', '[verbs]'].every((s) => authorPrompt.includes(s)),
      'harness graph author prompt lacks catalog guidance');

    let planningPrompt = '';
    await designGraphVariantPlan({ goal: 'Create a graph', prompt: 'Choose node kinds', knownUnits: [], template: {
      graphId: ctx.scenarioId, version: 1, entryNode: 'done', terminalNodes: ['done'], nodes: [], edges: [],
    } }, { callLLM: async (prompt) => { planningPrompt = prompt; return '{}'; } });
    check('variant-planner', ['[decision] decision:', '[code]', '[flow]', '[unit]', '[verbs]'].every((s) => planningPrompt.includes(s)),
      'graph variant planner prompt lacks catalog guidance');
    return failures.length ? { ok: false, diff: failures[0], reason: failures[0] } : { ok: true };
  },
}];
