import { runOpsValuesGate } from '../../../../scripts/ratchets/ops-values-yaml-only.js';
import { simWorldScenarios as prior } from './LAND-REPAIR-50774-REST-REMAINING.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-50774-REST-REMAINING-REST-REMAINING',
  title: 'The previous landing proof and registry ratchet both pass',
  async run(ctx) {
    const previous = await prior[0]!.run(ctx);
    if (!previous.ok) return previous;
    const messages: string[] = [];
    const status = runOpsValuesGate({ log: message => messages.push(message), prBody: '' });
    ctx.recorder.event('land.repair.50774.registry-ratchet', { status, messages });
    return status === 0 ? { ok: true } : { ok: false, reason: 'Registry ratchet is red', diff: messages.join('\n') };
  },
}];
