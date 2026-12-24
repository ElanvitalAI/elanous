// An installed, lint-clean kind without a simulation binder must remain unsupported.
import { parseElanSimScene } from '../../elan-sim/scene.js';
import { exitCodeOf, runElanSimScene } from '../../elan-sim/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-UNBOUND-KIND-UNSUPPORTED',
  title: 'A kind without a simulation binder remains unsupported',
  async run(ctx) {
    const parsed = parseElanSimScene(`schema: elan-sim-scene@1
id: UNBOUND-OBLIGATION-LEDGER
agent: admin
start: "2026-12-12T00:00:00Z"
ticks: [{}]
expect: [{ kind: acted, none: true }]
`);
    if (!parsed.scene) return simWorldFailure(parsed.errors.join('\n'), 'Scene must parse');
    const receipt = await runElanSimScene(parsed.scene, { universeRoot: ctx.universeRoot });
    ctx.recorder.event('unbound-kind', { verdict: receipt.verdict, kind: receipt.kind, lint: receipt.lint });
    if (receipt.verdict !== 'unsupported' || receipt.kind !== 'obligation-ledger.observe' || receipt.lint?.ok !== true ||
        !receipt.reason?.startsWith('unsupported-kind obligation-ledger.observe') ||
        exitCodeOf([{ file: 'synthetic', receipt, errors: [] }]) !== 2)
      return simWorldFailure(JSON.stringify(receipt), 'An unbound kind must be unsupported, not a passing evaluation');
    return { ok: true };
  },
}];
