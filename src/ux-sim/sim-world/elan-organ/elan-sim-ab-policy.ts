import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { runSimKitAb } from '../../simkit/ab.js';
import { runSimKit } from '../../simkit/run.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pack = 'elan/BRD-RATE-VS-STOCK';
// Both policies use the recorded flow measure. Only B removes the breach fallback.
const baseline = '{card: {control_kpi: ready_to_claim_per_hour}}';
const candidate = '{card: {control_kpi: ready_to_claim_per_hour}, rights_turn: {breach: null}}';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-AB-POLICY',
  title: 'Compare BRD policies on identical world facts and detect a regression',
  async run(ctx) {
    const seeds = [ctx.seed];
    const engine = ctx.engine;
    const side = (patch: string) => ({ ref: ctx.universeRoot, env: { ELANOUS_SIMKIT_AGENT_PATCH: patch } });
    const compare = async (name: string, patch: string) => {
      const parent = join(ctx.universeRoot, name);
      return (await runSimKitAb({
        pack, seeds, engine, parent, a: side(baseline), b: side(patch),
        // Already sandboxed. Run the actual pack inline with no checkout or socket binds.
        git: () => ({ status: 1, stdout: '', stderr: '' }),
        runSide: async (id, _dir, _sha, env) => (await runSimKit({
          ref: pack, seeds, engine, parent: join(parent, id), isolate: 'inline', sourceHead: null, publish: () => null,
          isolationDeps: { lockParent: parent, portFree: async () => true },
          runWorlds: options => runSimWorlds({ ...options, env: { ...options.env, ...env } }),
        })).receipt,
      })).receipt;
    };
    const regression = await compare('regression', candidate);
    const same = await compare('same', baseline);
    const counts = (metrics?: Readonly<Record<string, number>>) =>
      [metrics?.['m.expectPass'], metrics?.['m.expectFail'], metrics?.['m.actions'], metrics?.['m.brainCalls']];
    const actual = {
      schema: regression.schema, verdict: regression.verdict, failures: regression.axes?.input.b_new_failures,
      a: counts(regression.axes?.a), b: counts(regression.axes?.b),
      same: same.verdict, sameA: same.axes?.a.pass, sameB: same.axes?.b.pass,
    };
    ctx.recorder.event('elan-sim.ab', actual);
    const expected = {
      schema: 'simkit-ab@1', verdict: 'b-regressed', failures: 1,
      a: [4, 0, 1, 2], b: [1, 3, 0, 1], same: 'tie', sameA: 1, sameB: 1,
    };
    if (!isDeepStrictEqual(actual, expected)) return simWorldFailure(JSON.stringify({ expected, actual }));
    return { ok: true };
  },
}];
