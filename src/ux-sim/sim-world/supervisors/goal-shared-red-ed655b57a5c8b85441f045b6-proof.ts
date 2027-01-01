import { resolve } from 'node:path';
import { verifyReleaseOrder } from '../../../../scripts/release-loop/sim-checklist-order.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-ED655B57A5C8B85441F045B6-PROOF',
  title: 'Release cutoff checklist ordering',
  async run(ctx) {
    try {
      await verifyReleaseOrder(ctx.universeRoot);
      const check = Bun.spawn(['bun', 'test', 'scripts/release-loop/release-loop-graph.test.ts', '-t', 'cutoff routes through checklist-gate before the costly gate'], { cwd: resolve('.'), stdout: 'pipe', stderr: 'pipe' });
      const [stdout, stderr, code] = await Promise.all([new Response(check.stdout).text(), new Response(check.stderr).text(), check.exited]);
      if (code !== 0 || !stderr.includes('1 pass')) return simWorldFailure(`ordering check failed: ${stdout} ${stderr}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
