// GOAL-CASE-REPAIR-544AEE4D-23102-1-PROOF — openRows settles reserved C0 when device world exists in checkout
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openRows } from '../../../worker/open-rows.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function makeGoal(device: string): string {
  return '## CONTRACT\n```yaml\n' + JSON.stringify({
    contract: 'goal-contract@1',
    sim: { device, status: 'new' },
    core: [{ id: 'C1', claim: 'Feature proof', security4: 'none', proof: { kind: 'sim', ref: 'nexus/OTHER', status: 'new' } }],
    edges: [{ id: 'E1', case: 'Ordinary BUILD-SIM-DEVICE ref', expect: 'pinned', proof: { kind: 'sim', ref: 'nexus/BUILD-SIM-DEVICE', status: 'new' } }],
  }) + '\n```';
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-544AEE4D-23102-1-PROOF',
    title: 'openRows settles reserved C0 when device world exists in checkout',
    async run(ctx) {
      const nexusCheckout = join(ctx.universeRoot, 'checkout-nexus');
      mkdirSync(join(nexusCheckout, 'src/ux-sim/worlds/packs/nexus'), { recursive: true });
      writeFileSync(
        join(nexusCheckout, 'src/ux-sim/worlds/packs/nexus/OTHER.yaml'),
        'schema: 1\nworld: nexus\nscenarios:\n  - id: OTHER\n    module: src/ux-sim/sim-world/nexus/other.ts\n',
      );

      const called: string[][] = [];
      const nexusRows = await openRows({
        goal: makeGoal('nexus'),
        checkout: nexusCheckout,
        reply: 'REST: C0',
        signal: new AbortController().signal,
        run: async (_cwd, argv) => {
          called.push([...argv]);
          return { code: 0, out: 'PASS' };
        },
      });
      ctx.recorder.event('c0.nexus', { openIds: nexusRows.map(r => r.id), called });
      if (nexusRows.some(r => r.id === 'C0')) {
        return simWorldFailure('C0 stayed open on nexus checkout', `C0 should be settled: ${JSON.stringify(nexusRows)}`);
      }
      if (called.some(argv => argv.includes('nexus/BUILD-SIM-DEVICE'))) {
        return simWorldFailure('BUILD-SIM-DEVICE was run for C0', `unexpected run: ${JSON.stringify(called)}`);
      }
      if (!called.some(argv => argv.includes('nexus/OTHER'))) {
        return simWorldFailure('C1 proof was not checked', `expected nexus/OTHER run, got ${JSON.stringify(called)}`);
      }
      if (nexusRows.length !== 1 || nexusRows[0]?.id !== 'E1' || nexusRows[0]?.reason !== 'scene nexus/BUILD-SIM-DEVICE is missing') {
        return simWorldFailure('ordinary BUILD-SIM-DEVICE row mismatch', `got ${JSON.stringify(nexusRows)}`);
      }

      const absentRows = await openRows({
        goal: makeGoal('fleet'),
        checkout: nexusCheckout,
        reply: '',
        signal: new AbortController().signal,
        run: async () => ({ code: 0, out: 'PASS' }),
      });
      ctx.recorder.event('c0.absent', { openIds: absentRows.map(r => r.id) });
      if (!absentRows.some(r => r.id === 'C0' && r.reason === 'scene fleet/BUILD-SIM-DEVICE is missing')) {
        return simWorldFailure('absent world C0 was not kept open', `got ${JSON.stringify(absentRows)}`);
      }

      const noRegistryCheckout = join(ctx.universeRoot, 'checkout-empty');
      mkdirSync(noRegistryCheckout, { recursive: true });
      const unmeasuredRows = await openRows({
        goal: makeGoal('nexus'),
        checkout: noRegistryCheckout,
        reply: '',
        signal: new AbortController().signal,
      });
      ctx.recorder.event('c0.unmeasured', { openIds: unmeasuredRows.map(r => r.id) });
      if (!unmeasuredRows.some(r => r.id === 'C0' && r.unmeasured === true)) {
        return simWorldFailure('unavailable registry C0 was not unmeasured', `got ${JSON.stringify(unmeasuredRows)}`);
      }

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: called.length });
      return { ok: true };
    },
  },
];
