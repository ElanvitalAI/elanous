import { simWorldScenarios as hostRoleScenarios } from './host-roles-one-source-rest-remaining-rest-remaining-rest-c1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-3C8EFEEE8E12-PROOF',
  title: 'Host role scene environment typechecks',
  async run(ctx) {
    const scene = hostRoleScenarios.find(s => s.id === 'HOST-ROLES-ONE-SOURCE-REST-REMAINING-REST-REMAINING-REST-C1');
    if (!scene) return { ok: false, diff: 'Host role scene missing' };
    const result = await scene.run(ctx);
    if (result.ok !== true) return result;
    return { ok: true };
  },
}];
