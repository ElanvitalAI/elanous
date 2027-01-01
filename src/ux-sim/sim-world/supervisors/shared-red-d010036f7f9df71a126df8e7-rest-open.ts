import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { decideGraphApproval, runGraph } from '../../../graph-runner/runner.js';
import { BLOCKING_METRIC_NAMES } from '../../../../scripts/release-loop/auto-approve-node.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SHARED-RED-D010036F7F9DF71A126DF8E7-REST-OPEN',
  title: 'Partial public publish waits for approval and resumes once',
  async run(ctx) {
    try {
      const root = ctx.universeRoot;
      const graph = join(import.meta.dir, '../../../../graphs/release/release-loop.yaml');
      const declared = parseYaml(readFileSync(graph, 'utf8')) as { nodes: Array<{ id: string }> };
      const node = (id: string) => {
        const found = declared.nodes.find(candidate => candidate.id === id);
        if (!found) throw new Error(`missing release node: ${id}`);
        return found.id;
      };
      const ids = { switch: node('gate-cutover-switch'), tui: node('tui'), approval: node('auto-approve'), publish: node('publish'), npm: node('npm-publish'), windows: node('desktop-win-sign') };
      let publishCalls = 0;
      let npmCalls = 0;
      const runBash = async (_body: string, opts: { env?: NodeJS.ProcessEnv }) => {
        const context = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as { nodeId: string; runId: string };
        let output: object = { outcome: 'ok', verdict: 'pass' };
        if (context.nodeId === ids.switch) output = { outcome: 'legacy' };
        if (context.nodeId === ids.tui) output = { outcome: 'ok', regress: { pass: 7, fail: 0, results: Array.from({ length: 7 }, (_, i) => ({ id: `R${i + 1}`, title: 'check', ok: true, reason: 'measured' })) } };
        if (context.nodeId === ids.approval) output = { outcome: 'ok', runId: context.runId, decidedBy: 'release-loop metrics', tuiSubcheck: { runId: context.runId, level: 'ok', fail: 0, failedCheckIds: [], approvalRequired: false }, metrics: [...BLOCKING_METRIC_NAMES.map(name => ({ name, verdict: 'pass' })), { name: 'tui-regress', verdict: 'pass' }, { name: 'mac-smoke', verdict: 'pass' }] };
        if (context.nodeId === ids.publish) { publishCalls++; output = { outcome: 'partial', partialPublish: { published: true } }; }
        if (context.nodeId === ids.npm) npmCalls++;
        if (context.nodeId === ids.windows) output = { outcome: 'partial', verdict: 'pass' };
        return { exitCode: 0, stdout: JSON.stringify(output), stderr: '' };
      };
      const deps = { root, runBash };
      const first = await runGraph(graph, { input: { version: '0.2.19', previousVersion: '0.2.18', branchCut: true }, deps });
      assert.equal(first.status, 'awaiting-approval');
      assert.equal(first.pending?.nodeId, 'approve-continue');
      assert.equal(publishCalls, 1);
      assert.equal(npmCalls, 0);
      decideGraphApproval(first.graphId, first.runId, 'approved', 'human', root);
      const resumed = await runGraph(graph, { resumeRunId: first.runId, deps });
      assert.equal(resumed.status, 'done');
      assert.equal(resumed.runId, first.runId);
      assert.equal(publishCalls, 1);
      assert.equal(npmCalls, 1);
      ctx.recorder.event('partial-publish-resumed', { publishCalls, npmCalls });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error), 'Partial publication does not safely resume');
    }
  },
}];
