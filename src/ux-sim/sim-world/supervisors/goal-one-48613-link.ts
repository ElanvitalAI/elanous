import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-48613-LINK',
  title: 'A normal repository scene source',
  async run() { return { ok: true }; },
}];
