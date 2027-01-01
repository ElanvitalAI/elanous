import { simWorldScenarios as mailScenes } from './TC-MAIL-481421.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const missing = 'Original message boundaries and incident resolution are not established';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-AUTHOR-0F59C25A8CADD01CE14613DA-REST-OPEN',
  title: 'TC mail original boundaries and incident resolution',
  async run(ctx) {
    // Exercise the shipped entry; a passing summary is not evidence of the full incident.
    const existing = mailScenes.find(scene => scene.id === 'TC-MAIL-481421');
    if (!existing) return simWorldFailure('TC-MAIL-481421 entry is missing');
    const result = await existing.run(ctx);
    if (!result.ok) return result;
    ctx.recorder.event('tc-mail-481421.rest-open', {
      summaryIntake: 'passed',
      originalMessage: 'not established',
      incidentResolution: 'not established',
    });
    return simWorldFailure('Observed: summary intake only; expected: original message boundaries and incident resolution.', missing);
  },
}];
