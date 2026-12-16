// Exercise the shipped supervisor proof through the real health tick and graph node.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { recoveredScene } from '../supervisors/GOAL-HOST-RECOVERED-TRIGGER-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-RECOVERED-TRIGGER',
  title: 'Host recovery triggers authorized waiting experiments',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'host-recovered-'));
    try {
      const { ok, why, observed: o } = await recoveredScene(dir);
      const errors = [...why];
      if (!ok && !errors.length) errors.push('Supervisor proof failed');
      if (o.events.filter(e => e.host === 'sim-lab' && e.down_min === 22).length !== 1) errors.push('Expected one recovery event for sim-lab');
      if (o.secondEvents !== 0) errors.push('Expected no event for a bounce inside 30 minutes');
      if (o.launches.length !== 2 || o.launches.filter(a => a.includes('sim-lab')).length !== 1 || o.launches.some(a => a.includes('sim-personal'))) errors.push('Expected only the two authorized hosts to launch');
      if (o.waitingAfter['sim-lab'] !== 0 || o.waitingAfter['sim-personal'] !== 1) errors.push('Expected the authorized wait consumed and the untagged wait retained');
      if (o.holdRows !== 2 || !o.lines.some(l => l.includes('sim-personal') && l.includes('보류'))) errors.push('Expected holds and an untagged-host notice');
      return errors.length ? simWorldFailure(errors.join('\n'), 'host recovery proof failed') : { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
