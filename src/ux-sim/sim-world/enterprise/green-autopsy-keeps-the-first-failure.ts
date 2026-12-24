import { simWorldScenarios as original } from './subagent-fleet-autopsy-row.js';
import { simWorldScenarios as evidence } from '../supervisors/AUTOPSY-KEEPS-THE-FIRST-FAILURE.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Exercise the shipped scene as well as the existing independently pinned C1/E1/U1 cases.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-AUTOPSY-KEEPS-THE-FIRST-FAILURE',
  title: 'The first failure survives an unwritable autopsy row',
  async run(ctx) {
    const results = [await original[0]!.run(ctx), await evidence[0]!.run(ctx)];
    const failures = results.filter(result => !result.ok);
    if (failures.length) return simWorldFailure(failures.map(result => result.diff.replaceAll('\\u2028', '\u2028')).join('\u2028'), '');
    return { ok: true };
  },
}];
