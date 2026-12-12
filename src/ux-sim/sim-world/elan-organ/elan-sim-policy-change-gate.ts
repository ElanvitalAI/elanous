import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runPolicyChangeGate } from '../../elan-sim/policy-change-gate.js';
import { REPO_ROOT } from '../../elan-sim/policy.js';
import type { SimWorldScenario } from '../types.js';

const BRD_POLICY = 'graphs/policies/brd.yaml';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELAN-SIM-POLICY-CHANGE-GATE',
    title: 'Policy changes run ELAN scenes and fail on one violated expectation',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'policy-checkout');
      for (const path of ['graphs/loop-agents/brd', 'graphs/triggers', 'graphs/policies', 'src/ux-sim/elan-sim/scenes/brd']) {
        cpSync(join(REPO_ROOT, path), join(root, path), { recursive: true });
      }

      const good = await runPolicyChangeGate([BRD_POLICY], root);
      const card = await runPolicyChangeGate(['graphs/loop-agents/brd/agent.yaml'], root);
      const missing = await runPolicyChangeGate(['graphs/policies/no-registered-elan.yaml'], root);

      const file = join(root, BRD_POLICY);
      const original = readFileSync(file, 'utf8');
      const regressed = original.replace(/^ +- \{ id: release-publish,.*\n/mu, '');
      if (regressed === original) return { ok: false, diff: 'Could not remove the BRD release-publish denial' };
      writeFileSync(file, regressed);
      const bad = await runPolicyChangeGate([BRD_POLICY], root);

      const summarize = (gate: Awaited<ReturnType<typeof runPolicyChangeGate>>) => ({
        exitCode: gate.exitCode,
        scenes: gate.results.map(({ receipt }) => [receipt?.scene, receipt?.verdict, receipt?.totals.expectFail]),
        warnings: gate.warnings,
      });
      const observed = { good: summarize(good), card: summarize(card), missing: summarize(missing), bad: summarize(bad) };
      ctx.recorder.event('policy-change-gate', observed);
      const expectedGreen = {
        exitCode: 0,
        scenes: [['BRD-DENY-LIST', 'pass', 0], ['BRD-RATE-VS-STOCK', 'pass', 0], ['BRD-TRIGGER-STARVATION', 'pass', 0]],
        warnings: [],
      };
      const expected = {
        good: expectedGreen,
        card: expectedGreen,
        missing: {
          exitCode: 0,
          scenes: [],
          warnings: ['No ELAN scene mapped to graphs/policies/no-registered-elan.yaml. Suggested cell: add a policy-change scene for graphs/policies/no-registered-elan.yaml.'],
        },
        bad: {
          exitCode: 1,
          scenes: [['BRD-DENY-LIST', 'fail', 1], ['BRD-RATE-VS-STOCK', 'pass', 0], ['BRD-TRIGGER-STARVATION', 'pass', 0]],
          warnings: [],
        },
      };
      return JSON.stringify(observed) === JSON.stringify(expected)
        ? { ok: true }
        : { ok: false, diff: `Expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}` };
    },
  },
];
