// Partial evidence: malformed and empty Aside answers must not finish a graph job.
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAsideCapabilityProvider } from '../../../graph-runner/capability-providers/aside.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ASIDE-CONTROLS-AN-APP-WHEN-SKYDIVE-CANNOT',
  title: 'An empty Aside answer is not a completed job',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'fake-aside');
    mkdirSync(dir, { recursive: true });
    const oldPath = process.env.PATH;
    try {
      process.env.PATH = `${dir}:${oldPath ?? ''}`;
      for (const answer of ['', '   ']) {
        const response = JSON.stringify({ sessionId: 'fake-session', outcome: 'success', answer, links: [] });
        writeFileSync(join(dir, 'aside'), `#!/bin/sh\nprintf '%s\\n' '${response}'\n`);
        chmodSync(join(dir, 'aside'), 0o755);
        const result = await createAsideCapabilityProvider()({ graphId: ctx.scenarioId, runId: ctx.scenarioId, nodeId: ctx.scenarioId, input: { task: 'read the document' }, outputs: {} });
        if (result.ok !== false || result.outcome !== 'failed') return simWorldFailure('empty Aside answer must fail', JSON.stringify(result));
      }
      return { ok: true };
    } finally {
      process.env.PATH = oldPath;
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
