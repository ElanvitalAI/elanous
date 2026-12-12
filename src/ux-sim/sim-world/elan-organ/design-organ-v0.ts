import fs from 'node:fs/promises';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { observeDesignOrganLifecycle } from './design-organ-v0-tick.js';

const EXPECTED_OUTCOMES = resolve(import.meta.dir, '../../worlds/expect/elan-organ/design-organ-v0.json');

export async function runDesignOrganScenario(
  ctx: SimWorldScenarioContext,
  expectedFile = EXPECTED_OUTCOMES,
): Promise<SimWorldScenarioOutcome> {
  let expected: unknown;
  try {
    const table = JSON.parse(await fs.readFile(expectedFile, 'utf8')) as { outcomes?: unknown };
    expected = table.outcomes;
  } catch (error) {
    return { ok: false, reason: 'Could not read design organ expected outcomes', diff: String(error) };
  }

  const result = await observeDesignOrganLifecycle(ctx);
  if (!result.ok) return result;
  const { actual } = result;
  const matches = isDeepStrictEqual(actual, expected);
  ctx.recorder.event('design-organ.outcomes', { actual, matches });
  return matches
    ? { ok: true }
    : { ok: false, reason: 'Design organ outcomes differ', diff: `expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-ORGAN-V0',
  title: 'Five seeds confirm design organ formation, captain decomposition, and dissolution',
  run: runDesignOrganScenario,
}];
