import { AgentRegistry } from '../../../agent/registry.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { runFleetBatch, type BatchGoal, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49853', title: 'Batch input reaches the real subagent isolation decision',
  async run(ctx) {
    const cases: { name: string; params: Record<string, unknown>; goal?: Partial<BatchGoal>; level: string; tag: string }[] = [
      { name: 'files', params: { files: ['/etc/hosts'] }, level: 'L3', tag: 'risk:host-env' },
      { name: 'expectedMinutes', params: { expectedMinutes: 31 }, level: 'L3', tag: 'risk:long' },
      { name: 'security4', params: { security4: 'sensitive' }, level: 'L3', tag: 'risk:security4' },
      { name: 'ordinary', params: { files: ['docs/readme.md'], expectedMinutes: 1, security4: 'none' }, level: 'L1', tag: 'verb:verify' },
      { name: 'goal-override', params: { files: ['/etc/hosts'], expectedMinutes: 31, security4: 'sensitive' }, goal: { files: ['docs/readme.md'], expectedMinutes: 1, security4: 'none' }, level: 'L1', tag: 'verb:verify' },
    ];
    const failures: string[] = [];
    const policy = loadWorkerFleetPolicy().drivers.subagent!;
    for (const c of cases) {
      let decision: { level: string; tag: string } | undefined;
      let calls = 0;
      const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), () => ({ definition: { name: 'sim', systemPrompt: '' }, tools: [], dispatchTool: async () => '' }), undefined, {}, {
        read: () => undefined, record: row => { decision = row; },
      });
      const fleet: RunFleetBatchInput['fleet'] = {
        async spawn(req) {
          calls++;
          try {
            await driver.spawn({ ...req, owner: 'sim', params: { ...req.params, workdir: { repo: null, stateRoot: ctx.universeRoot, base: { ref: 'HEAD', sha: null }, env: {} } } }, policy, () => { throw new Error('decision observed'); });
          } catch { /* stop after the real driver recorded its decision */ }
          return { ok: false, refused: 'decision observed', selection: null };
        },
        async collect() { throw new Error('no body started'); },
        async stop() { return { ok: true, detail: 'stopped' }; },
      };
      const out = await runFleetBatch({ goals: [{ id: c.name, goal: c.name, ...c.goal }], kind: 'subagent', fleet,
        params: { isolationTags: ['verb:verify'], ...c.params },
        host: { hostname: 'sim', totalRamMb: 32768, freeRamMb: 32768, cpus: 8, load1: 0 },
        policy: { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, pollMs: 1, goalTimeoutMin: 90, refuseLocalOnHq: true } });
      const got = decision ? `${decision.level}/${decision.tag}` : 'no decision';
      const expected = `${c.level}/${c.tag}`;
      for (const row of ['C1', 'E1', 'U1']) if (got !== expected || calls !== 1 || out.envelopes[0]?.state !== 'refused')
        failures.push(`${row} ${c.name}: expected ${expected} at one real spawn, observed ${got} at ${calls} spawns (envelope ${out.envelopes[0]?.state ?? 'missing'})`);
    }
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
