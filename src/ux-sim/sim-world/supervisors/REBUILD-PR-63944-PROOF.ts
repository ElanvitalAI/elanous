import { simWorldScenarios as mailScenarios } from '../desktop/mail-file-is-read.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-63944-PROOF',
  title: 'Saved mail and its attachments are read through chat',
  async run(ctx) {
    return mailScenarios[0]!.run(ctx);
  },
}];
