// GOAL-SHARED-RED-2F1FC41FFB390AF6E0DE2851-PROOF — Every action of the one list, pressed on the phone with its own key, is followed to its end
import { simWorldScenarios as phoneActionsScenarios } from '../nexus/PHONE-ACTIONS-ONE-LIST.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SHARED-RED-2F1FC41FFB390AF6E0DE2851-PROOF',
    title: 'Every action of the one list, pressed on the phone with its own key, is followed to its end',
    brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
    async run(ctx) {
      const target = phoneActionsScenarios.find((s) => s.id === 'PHONE-ACTIONS-ONE-LIST');
      if (!target) return simWorldFailure('missing PHONE-ACTIONS-ONE-LIST scenario', 'C1: target scenario missing');
      const result = await target.run(ctx);
      if (!result.ok) return result;
      ctx.recorder.event('phone-actions-one-list.verified', { scenario: target.id, ok: true });
      return { ok: true };
    },
  },
];
