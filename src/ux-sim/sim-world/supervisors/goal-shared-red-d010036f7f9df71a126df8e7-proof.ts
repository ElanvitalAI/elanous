import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { decideGraphApproval, runGraph } from '../../../graph-runner/runner.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-D010036F7F9DF71A126DF8E7-PROOF',
  title: 'Partial public publish pauses and resumes without republishing',
  async run(ctx) {
    const graph = resolve(import.meta.dir, '../../../../graphs/release/release-loop.yaml');
    const unrelated = join(ctx.universeRoot, 'unrelated-pr.txt');
    writeFileSync(unrelated, 'unrelated change\n');
    const calls: string[] = [];
    const deps = { root: ctx.universeRoot, runBash: async (command: string, opts: { env?: NodeJS.ProcessEnv }) => {
      const context = opts.env?.ELANOUS_GRAPH_CONTEXT ? JSON.parse(readFileSync(opts.env.ELANOUS_GRAPH_CONTEXT, 'utf8')) : {};
      const id = context.nodeId;
      calls.push(id);
      let result: Record<string, unknown> = { outcome: 'ok', verdict: 'pass', summary: 'fixture' };
      if (id === 'publish') result = { outcome: 'error', verdict: 'fail', partialPublish: { tag: 'v9.9.9', published: true }, publishProcess: { status: null, stdout: '{"published":true}', stderr: 'timeout' } };
      if (id === 'pending' || id === 'gate-cutover-switch') result = { outcome: 'legacy', verdict: 'legacy', reason: 'fixture' };
      if (id === 'cutoff') result.cutoff = { sha: 'a'.repeat(40) };
      if (id === 'desktop-win-sign') result = { outcome: 'partial', verdict: 'pass', signed: false };
      return { exitCode: id === 'publish' ? 2 : 0, stdout: JSON.stringify(result) + '\n', stderr: '' };
    } };
    const first = await runGraph(graph, { quiet: true, input: { version: '9.9.9', previousVersion: '0.2.3' }, deps });
    if (first.status !== 'awaiting-approval' || JSON.stringify([first.pending?.nodeId]) !== JSON.stringify(['approve-continue']) || calls.filter(x => x === 'publish').length !== 1 || calls.includes('npm-publish'))
      return { ok: false, diff: `expected one publish and approval before npm, got ${first.status} ${first.pending?.nodeId} ${calls.join(',')}` };
    decideGraphApproval(first.graphId, first.runId, 'approved', 'human-fixture', ctx.universeRoot);
    const resumed = await runGraph(graph, { quiet: true, resumeRunId: first.runId, deps });
    if (resumed.runId !== first.runId || resumed.status !== 'done' || !resumed.path.includes('npm-publish') || calls.filter(x => x === 'publish').length !== 1)
      return { ok: false, diff: `expected same run done after npm and one publish, got ${resumed.status} ${calls.join(',')}` };
    if (readFileSync(unrelated, 'utf8') !== 'unrelated change\n') return { ok: false, diff: 'unrelated PR change was altered' };
    ctx.recorder.event('partial-publish.checked', { status: resumed.status, publishCalls: calls.filter(x => x === 'publish').length });
    return { ok: true };
  },
}];
