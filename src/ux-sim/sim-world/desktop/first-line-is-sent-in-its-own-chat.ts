// Partial evidence: the shared first-line scene also checks sending after leaving.
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as firstLine } from './chat-first-line-shows-at-once.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FIRST-LINE-IS-SENT-IN-ITS-OWN-CHAT',
  title: 'The first line remains in its own chat (partial)',
  run: (ctx) => firstLine[0]!.run(ctx),
}];
