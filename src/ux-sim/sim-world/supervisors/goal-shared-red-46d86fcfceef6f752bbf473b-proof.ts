import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { decideGraphApproval, runGraph, type GraphRunOptions } from '../../../graph-runner/runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const opsNode = 'ops-upgrade';
const approvalNode = 'approve-win-signed-upload';
const graph = join(import.meta.dir, '../../../../graphs/release/release-loop.yaml');
const repo = join(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-46D86FCFCEEF6F752BBF473B-PROOF',
  title: 'Release continues after a host upgrade failure',
  async run(ctx) {
    try {
      const check = spawnSync('bun', ['test', 'scripts/release-loop/release-loop-graph-publish.test.ts', '-t', 'ops-upgrade runs after verify and a failed host does not undo publication or dev bump'], { cwd: repo, encoding: 'utf8' });
      if (check.status !== 0 || !check.stdout.concat(check.stderr).includes('1 pass')) throw new Error('named release check failed');
      for (const verifyFails of [false, true]) {
        const root = join(ctx.universeRoot, verifyFails ? 'verify-fails' : 'host-fails');
        const deps: NonNullable<GraphRunOptions['deps']> = {
          root, log: () => {},
          runBash: async (_body, options) => {
            const node = JSON.parse(readFileSync(options.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')).nodeId as string;
            let result: Record<string, unknown> = { outcome: 'ok', verdict: 'pass' };
            if (node === 'gate-cutover-switch') result = { outcome: 'legacy' };
            if (node === 'cutoff') result = { outcome: 'ok', cutoff: { sha: 'cut' } };
            if (node === 'verify' && verifyFails) result = { outcome: 'fail', verdict: 'fail' };
            if (node === 'ops-upgrade') result = { outcome: 'fail', verdict: 'fail', hosts: [{ host: 'host-a', ok: true }, { host: 'host-b', ok: false }] };
            return { exitCode: result.outcome === 'fail' ? 1 : 0, stdout: JSON.stringify(result), stderr: '' };
          },
        };
        let state = await runGraph(graph, { input: { version: '9.9.9', previousVersion: '0.2.3' }, deps });
        if (state.status === 'awaiting-approval' && state.pending?.nodeId === approvalNode) {
          decideGraphApproval(state.graphId, state.runId, 'approved', 'sim', root);
          state = await runGraph(graph, { resumeRunId: state.runId, deps });
        }
        if (verifyFails) {
          if (state.path.includes('ops-upgrade')) throw new Error('ops-upgrade ran after failed verify');
        } else {
          const verify = state.path.indexOf('verify');
          const ops = state.path.indexOf('ops-upgrade');
          if (verify < 0 || ops <= verify || state.status !== 'done') throw new Error('release ordering or completion failed');
          if (!state.path.includes('publish') || !state.path.includes('npm-publish') || state.path.includes('traffic-failed-restore')) throw new Error('publication was not retained');
          if (state.fanOuts?.['traffic-npm-published:ok']?.branches['version-dev-bump']?.status !== 'done') throw new Error('development bump not completed');
          const output = JSON.parse(String(state.nodes.find(node => node.nodeId === opsNode)?.output));
          if (output.outcome !== 'fail' || output.hosts?.[1]?.host !== 'host-b' || output.hosts?.[1]?.ok !== false) throw new Error('failed host not recorded');
        }
        ctx.recorder.event('release.proof', { verifyFails, path: state.path, status: state.status });
      }
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), 'release failure proof failed');
    }
  },
}];
