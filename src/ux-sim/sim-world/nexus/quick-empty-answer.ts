// The real Quick page keeps a sentence when an action answers with nothing (carried from #63899).
import { checkQuickEmptyAnswer } from '../../../../apps/pwa/src/test-devices/quick-empty-answer';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'QUICK-EMPTY-ANSWER',
  title: 'Quick actions refuse an empty answer',
  async run() {
    try { await checkQuickEmptyAnswer(); return { ok: true }; }
    catch (error) { return { ok: false, diff: error instanceof Error ? error.message : String(error) }; }
  },
}];
