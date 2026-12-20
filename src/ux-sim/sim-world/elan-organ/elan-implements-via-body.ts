// The shipped DSP lease graph runs against synthetic board, PR and body doors.
// The supervisor scene also runs the same world with re-leasing disabled.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as proof } from '../supervisors/GOAL-ELAN-IMPLEMENTS-VIA-BODY-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-IMPLEMENTS-VIA-BODY',
  title: 'DSP leases, re-leases and reclaims an implementing body',
  async run(ctx) {
    const result = await proof[0]!.run(ctx);
    if (!result.ok) return result;
    const ledger = readFileSync(join(ctx.universeRoot, 'live', 'elan', 'implement', 'dsp', 'ledger.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);
    const harvest = ledger.filter(row => row.do === 'harvest');
    const row = harvest[0];
    if (harvest.length !== 1 || row?.cell !== 'LAND-REPAIR-48300' || row.pr !== 48300 ||
        row.head !== 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' || row.commits !== 1 || row.body !== 'harness-child') {
      return simWorldFailure(`unexpected harvest: ${JSON.stringify(harvest)}`);
    }
    return { ok: true };
  },
}];
