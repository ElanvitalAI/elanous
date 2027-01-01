import { simWorldScenarios as memberCreditScenarios } from './LIVE-EYES-MEMBER-CREDITS.js';
import type { SimWorldScenario } from '../types.js';

const proof = memberCreditScenarios[0]!;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-CREDIT-RESERVATION',
  title: proof.title,
  run: proof.run,
}];
