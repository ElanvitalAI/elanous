import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleGraphsCreate } from '../../../nexus/api/graphs-api.js';
import { handleGraphRunRoute, type GraphRunView } from '../../../graph-runner/graph-run-api.js';
import { decideGraphApproval, runGraph } from '../../../graph-runner/runner.js';
import { defaultGraphsDir } from '../../../self-implement/graph-templates.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GRAPH = `graph_id: approved-publish-proof
version: 1
entry_node: collect
terminal_nodes: [done, failed]
nodes:
  - { node_id: collect, kind: agent, recipe: 'cmd:collect', max_visits: 1 }
  - { node_id: approve, kind: hitl, recipe: 'approval:approve', max_visits: 1 }
  - { node_id: publish, kind: agent, recipe: 'cmd:publish', max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: collect, on: outcome, map: { ok: approve, fail: failed } }
  - { from: approve, on: outcome, map: { ok: publish, fail: failed } }
  - { from: publish, on: outcome, map: { ok: done, fail: failed } }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-2A6ABA10878CD4B987ABF086-PROOF',
  title: 'Approved real graph commands publish after the approval boundary',
  async run(ctx) {
    const mineDir = join(ctx.universeRoot, 'mine');
    mkdirSync(mineDir, { recursive: true });
    const bin = join(ctx.universeRoot, 'fake-elanous');
    const published = join(ctx.universeRoot, 'published');
    writeFileSync(bin, `#!/bin/sh\nif [ "$5" = publish ]; then printf '%s\\n' "$5" >> '${published}'; fi\nprintf '{"outcome":"ok"}\\n'\n`);
    chmodSync(bin, 0o755);
    process.env.ELANOUS_WIZARD_BIN = bin;
    const created = await handleGraphsCreate(new Request('http://sim/v1/graphs', { method: 'POST', body: JSON.stringify({
      id: 'approved-publish-proof', yaml: GRAPH, steps: {
        collect: { step: 'custom', arg: 'collect' },
        publish: { step: 'custom', arg: 'publish' },
      },
    }) }), { coreDir: defaultGraphsDir(), mineDir });
    if (created.status !== 201) return simWorldFailure(`save returned ${created.status}`);
    const recipesFile = join(ctx.universeRoot, 'editor-recipes.yaml');
    writeFileSync(recipesFile, 'approve:\n  approval: "Publish?"\n');
    const deps = { root: ctx.universeRoot, mineDir, recipesFile };
    const response = handleGraphRunRoute('POST', '/v1/graphs/approved-publish-proof/run', deps)!;
    if (response.status !== 202) return simWorldFailure(`run returned ${response.status}`);
    const { runId } = await response.json() as { runId: string };
    const read = async (): Promise<GraphRunView> => await handleGraphRunRoute(
      'GET', `/v1/graphs/approved-publish-proof/runs/${runId}`, deps)!.json() as GraphRunView;
    let view = await read();
    // source: 내부 문서 `SIMKIT`
    for (let i = 0; i < 200 && view.status !== 'awaiting-approval'; i++) { // bounded poll for the asynchronous real API run
      await Bun.sleep(25); // reason: the API starts the real runner asynchronously
      view = await read();
    }
    const stoppedBeforeApproval = view.status === 'awaiting-approval' && view.path.join(',') === 'collect,approve'
      && !existsSync(published);
    ctx.recorder.event('approval-boundary', { status: view.status, path: view.path, publishedBeforeApproval: existsSync(published) });
    if (!stoppedBeforeApproval) return simWorldFailure('real graph did not stop before publish at approval');
    decideGraphApproval('approved-publish-proof', runId, 'approved', 'human', ctx.universeRoot);
    await runGraph(join(ctx.universeRoot, 'graph-run-work', 'approved-publish-proof', runId, 'graph.yaml'), {
      resumeRunId: runId, deps: { root: ctx.universeRoot }, quiet: true,
    });
    view = await read();
    const publishedAfterApproval = view.status === 'done' && view.path.join(',') === 'collect,approve,publish,done'
      && readFileSync(published, 'utf8') === 'publish\n';
    ctx.recorder.event('approved-publish', { status: view.status, path: view.path, publishedAfterApproval });
    return stoppedBeforeApproval && publishedAfterApproval ? { ok: true } : simWorldFailure('approved command did not publish through the real graph path');
  },
}];
