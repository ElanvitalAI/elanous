import { simWorldScenarios as memberCreditScenarios } from './LIVE-EYES-MEMBER-CREDITS.js';
import type { SimWorldScenario } from '../types.js';

// Each contract reference runs the existing HTTP-boundary proof in its entirety.
const proof = memberCreditScenarios[0]!;
export const simWorldScenarios: readonly SimWorldScenario[] = [
  'LIVE-EYES-MEMBER-CREDITS-1-C1',
  'LIVE-EYES-MEMBER-CREDITS-1-C2',
  'LIVE-EYES-MEMBER-CREDITS-1-C3',
].map((id) => ({ id, title: proof.title, run: proof.run }));
