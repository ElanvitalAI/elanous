import { simWorldScenarios as spotScenarios } from './spot-stuck-think-no-answer-dd0e44-rest-w3.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62110-PROOF',
  title: 'Spot preparation refuses an unread note or an unanswered brain',
  run: ctx => spotScenarios[0]!.run(ctx),
}];
