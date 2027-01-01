import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { runUpdateAllStep, type UpdateAllGraphPorts, type UpdateAllStep } from '../../../els/update-all-graph.js';
import { fileWaveIo } from '../../../els/update-all-wave.js';
import { runGraph } from '../../../graph-runner/runner.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-A687D314F531B7731061-REST-OPEN',
  title: 'Replaced approved build retains its failure cause on the graph run',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state');
    const ports: UpdateAllGraphPorts = {
      wave: fileWaveIo(root),
      now: () => new Date('2026-12-23T00:00:00Z'),
      runId: 'replaced-build',
      input: { launch: 'cli', actor: 'OP', sender: 'OP', approved: true, expectedDesired: 'a'.repeat(40) },
      liveActor: () => null,
      rail: { open: () => ({ ok: true, id: 'sim' }), close: () => {} },
      incidents: null,
      deps: sender => ({ sender, target: () => ({ desired: 'b'.repeat(40), installed: 'b'.repeat(40) }), prepare: async () => {} }) as never,
    };
    const run = await runGraph(resolve(import.meta.dir, '../../../../graphs/triggers/els-update-all.yaml'), {
      runId: 'replaced-build', quiet: true, deps: { root, runBash: async body => {
        const match = /node-script src\/els\/update-all-graph-node\.ts (\w+)/.exec(body);
        assert.ok(match, `unexpected graph node: ${body}`);
        const step = match[1] as UpdateAllStep;
        return { stdout: JSON.stringify({ step, ...await runUpdateAllStep(step, ports) }) + '\n', stderr: '', exitCode: 0 };
      } },
    });
    ctx.recorder.event('replaced-build', { status: run.status, path: run.path, reason: run.reason });
    assert.deepEqual(run.path, ['actor', 'install', 'report', 'failed']);
    assert.equal(run.status, 'failed');
    assert.match(run.reason ?? '', /approved-desired-changed/);
    assert.doesNotMatch(run.reason ?? '', /no-reason/);
    return { ok: true };
  },
}];
