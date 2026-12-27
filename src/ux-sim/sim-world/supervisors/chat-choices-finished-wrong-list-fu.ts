// The cell uses the same real desktop scene and checks; do not maintain a second model of the card.
import { simWorldScenarios as desktop } from '../desktop/page-drafts-appear-one-by-one.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-CHOICES-FINISHED-WRONG-LIST-FU',
  title: 'Finished choices, mounted waiting, and nested page sections',
  async run(ctx) { return desktop[0]!.run(ctx); },
}];
