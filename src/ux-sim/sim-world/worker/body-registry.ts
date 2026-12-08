// Done-when: the handler loads every shipped body from the copilot policy and follows changes to those rows (the count is the policy's — 7 since child-harness joined).
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from 'yaml';
import { COPILOT_GOAL_POLICY_PATH } from '../../../copilot/goal.js';
import { loadBodyHandlerPolicy, parseBodyHandlerPolicy } from '../../../graph-runner/body-handler.js';
import type { SimWorldScenario } from '../types.js';

const id = 'HETERO-M2-BODY-ADAPTER-1';

interface PolicyBody {
  readonly bin: string | null;
  readonly fit: Readonly<Record<string, number>>;
}

export async function bodyRegistry() {
  const source = parse(readFileSync(COPILOT_GOAL_POLICY_PATH, 'utf8')) as { bodies: Record<string, PolicyBody> };
  const expected = Object.fromEntries(Object.entries(source.bodies).map(([name, { bin, fit }]) => [name, { bin, fit }]));
  const shipped = loadBodyHandlerPolicy().bodies;
  const removed = Object.keys(expected)[0]!;
  const added = 'sim-body';
  const row = { bin: null, fit: { doc: 0.5 } };
  const synthetic: Record<string, PolicyBody> = { ...expected, [added]: row };
  delete synthetic[removed];
  const updated = parseBodyHandlerPolicy(stringify({ ...source, bodies: synthetic })).bodies;
  const observed = { shippedBodies: Object.keys(shipped), syntheticEdit: { removed, added, row }, syntheticBodies: Object.keys(updated) };

  if (Object.keys(expected).length === 0 || !isDeepStrictEqual(shipped, expected)) {
    return { ok: false, reason: 'The loader did not return the shipped copilot body rows', observed };
  }
  if (!isDeepStrictEqual(updated, synthetic)) {
    return { ok: false, reason: 'The parser did not follow the synthetic addition and removal in the policy', observed };
  }
  return { ok: true, observed };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'The body-policy loader follows the shared copilot body registry',
  async run(ctx) {
    const result = await bodyRegistry();
    ctx.recorder.event('body-registry.policy-edited', result.observed.syntheticEdit);
    ctx.recorder.event('body-registry.loaded', result.observed);
    return result.ok ? { ok: true } : { ok: false, diff: JSON.stringify(result.observed), reason: result.reason };
  },
}];
