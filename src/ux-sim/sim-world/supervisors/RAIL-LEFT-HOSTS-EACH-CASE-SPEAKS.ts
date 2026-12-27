import { simWorldScenarios as target } from './RAIL-LEFT-HOSTS.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

const ID = 'RAIL-LEFT-HOSTS-EACH-CASE-SPEAKS';

async function run(ctx: SimWorldScenarioContext) {
  const expectedInputs = [
    ['c1', [`hq-${ctx.seed}`, 'left-1', 'ok-1', 'ok-2'], ['left-1']],
    ['e1', [`hq-${ctx.seed}`, 'ok-1', 'ok-2', 'ok-3', 'ok-4', 'ok-5', 'ok-6', 'left-1', 'left-2', 'left-3'], ['left-1', 'left-2', 'left-3']],
  ];
  for (const mode of ['both', 'e1-only'] as const) {
    const calls: unknown[] = [];
    const verifyPartialRail = async (_ctx: SimWorldScenarioContext, label: string, hosts: readonly string[], failed: readonly string[]) => {
      calls.push([label, hosts, failed]);
      return mode === 'both' || label === 'e1'
        ? { ok: false as const, diff: `${label}: expected healthy result, observed planted fault` }
        : { ok: true as const };
    };
    // U1: use the registered scene's real run entry point, not a separate reporting implementation.
    const result = await target[0]!.run({ ...ctx, scenarioId: 'RAIL-LEFT-HOSTS', verifyPartialRail } as SimWorldScenarioContext);
    const expected = mode === 'both'
      ? 'C1 U1: expected healthy result, observed planted fault | E1: expected healthy result, observed planted fault'
      : 'E1: expected healthy result, observed planted fault';
    const observed = result.ok ? 'green' : result.diff;
    if (observed !== expected) return simWorldFailure(`${mode}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    if (JSON.stringify(calls) !== JSON.stringify(expectedInputs)) {
      return simWorldFailure(`${mode}: expected case inputs ${JSON.stringify(expectedInputs)}, observed ${JSON.stringify(calls)}`);
    }
  }
  return { ok: true as const };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'Each failing rail case speaks', run }];
