// Exercise the real release graph with outside commands replaced by deterministic devices.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import type { SimWorldScenario } from '../types.js';

const graph = resolve(import.meta.dir, '../../../../graphs/release/release-loop.yaml');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-327AEBA98E825CAF4ABFF4CC-PROOF',
  title: 'Release post-publish writers serialize and join failures',
  async run(ctx) {
    const unrelated = join(ctx.universeRoot, 'unrelated-pr.txt');
    writeFileSync(unrelated, 'unrelated pull request changes\n');
    for (const failing of ['docs-land', 'version-dev-bump']) {
      const events: string[] = [];
      let active = 0;
      let overlap = false;
      const state = await runGraph(graph, {
        quiet: true,
        input: { version: '9.9.9', previousVersion: '0.2.3', cutSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', candidatePath: 'fixture:release-graph' },
        deps: { root: join(ctx.universeRoot, failing), runBash: async (body, opts) => {
          const context = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')) as { nodeId: string; graphId: string };
          const node = context.nodeId;
          const writer = node === 'docs-land' || node === 'version-dev-bump';
          if (writer) {
            events.push(`${node}:start`);
            active++;
            if (active !== 1) overlap = true;
            // Yield to the scheduler while holding the writer so overlap would be visible.
            await new Promise<void>((done) => setImmediate(done));
            active--;
            events.push(`${node}:finish`);
          }
          if (node === 'traffic-failed-restore') events.push('restore');
          const failed = writer && node === failing;
          const output = node === 'pending' ? { outcome: 'legacy', verdict: 'legacy', reason: 'prep-body-pending', receiptPath: '' }
            : node === 'gate-cutover-switch' ? { outcome: 'legacy', verdict: 'pass' }
            : node === 'cutoff' ? { outcome: 'ok', verdict: 'pass', cutoff: { sha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } }
            : { outcome: failed ? 'fail' : 'ok', verdict: failed ? 'fail' : 'pass', summary: failed ? 'writer failed' : 'fake' };
          return { exitCode: failed ? 1 : 0, stdout: JSON.stringify(output) + '\n', stderr: '' };
        } },
      });
      ctx.recorder.event('release-writers', { failing, events, status: state.status, path: state.path });
      if (overlap || events.filter((e) => e.endsWith(':start')).length !== 2 || events.filter((e) => e.endsWith(':finish')).length !== 2)
        return { ok: false, reason: 'writers-not-serialized', diff: JSON.stringify(events) };
      if (state.status !== 'failed' || events.indexOf('restore') < events.indexOf('docs-land:finish') || events.indexOf('restore') < events.indexOf('version-dev-bump:finish') || !events.includes('restore'))
        return { ok: false, reason: 'failure-before-both-finish', diff: JSON.stringify({ events, status: state.status }) };
      if (JSON.stringify(state.path.slice(-3)) !== '["release-post-publish-join","traffic-failed-restore","failed"]')
        return { ok: false, reason: 'failure-route', diff: JSON.stringify(state.path) };
    }
    if (readFileSync(unrelated, 'utf8') !== 'unrelated pull request changes\n') return { ok: false, reason: 'unrelated-change-lost', diff: 'unrelated file changed' };
    return { ok: true };
  },
}];
