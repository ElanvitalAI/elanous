import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../src/graph-runner/runner.js';

export async function verifyReleaseOrder(root: string): Promise<void> {
      for (const failChecklist of [false, true]) {
        const calls: string[] = [];
        await runGraph(resolve('graphs/release/release-loop.yaml'), {
          quiet: true,
          input: { version: '9.9.9', previousVersion: '0.2.3', cutSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', candidatePath: 'fixture:release-graph', graphCutover: 'audit', graphCutoverEvidenceId: 'test-hard-rehearsal-and-shadow' },
          deps: { root: join(root, failChecklist ? 'failed' : 'passed'), runBash: async (_command, options) => {
            const context = JSON.parse(readFileSync(options.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as { nodeId: string; graphId: string };
            calls.push(context.nodeId);
            if (context.graphId === 'pod-reuse-prep' && context.nodeId === 'pending')
              return { exitCode: 0, stdout: JSON.stringify({ outcome: 'legacy', verdict: 'legacy', reason: 'prep-body-pending', receiptPath: '' }), stderr: '' };
            const fail = failChecklist && context.nodeId === 'checklist-gate';
            const outcome = fail ? 'fail' : context.graphId === 'pod-reuse-prep' ? 'legacy' : 'ok';
            return { exitCode: fail ? 1 : 0, stdout: JSON.stringify({ outcome, verdict: fail ? 'fail' : 'pass', cutoff: { sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }, summary: 'fixture' }), stderr: '' };
          } },
        });
        const cutoff = calls.indexOf('cutoff');
        const checklist = calls.indexOf('checklist-gate');
        const gate = calls.indexOf('gate');
        if (cutoff < 0 || checklist <= cutoff || (failChecklist ? gate !== -1 : gate <= checklist))
          throw new Error(`release gate ordering failed: ${calls.join(',')}`);
      }
}
