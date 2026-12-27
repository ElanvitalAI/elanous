// Partial LOCAL-ONLY-WORKSPACE: the budget dialog must not promise a restriction it does not enforce.
// This scene does not prove workspace policy, request refusal, or cross-surface propagation.
import { createRequire } from 'node:module';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { renderToStaticMarkup } = pwa('react-dom/server');
const component = '../../../../apps/pwa/src/components/settings/BudgetThresholdModal.tsx';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOCAL-ONLY-WORKSPACE',
  title: 'The budget dialog does not promise an unenforced local-only restriction',
  async run(ctx) {
    const { BudgetThresholdModal } = await import(component);
    for (const status of ['warning', 'cap-exceeded']) {
      const html: string = renderToStaticMarkup(createElement(BudgetThresholdModal, {
        status, percent: 80, monthlyUsdCap: 50, monthSoFarUsd: 40,
        recommendedFallback: 'budget', notifyAtPct: 80,
        onApply: () => {}, onAdjustCap: () => {}, onDismiss: () => {},
      }));
      if (html.includes('budget-threshold-choice-local-only') || html.includes('Use local-only models')) {
        return simWorldFailure('budget dialog offers an unenforced local-only choice', 'LOCAL-ONLY-WORKSPACE');
      }
      if (!html.includes('budget-threshold-choice-switch') || !html.includes('budget-threshold-choice-continue')) {
        return simWorldFailure('budget dialog lost a supported choice', 'LOCAL-ONLY-WORKSPACE');
      }
    }
    ctx.recorder.event('budget.local-only-unavailable', { statuses: 2 });
    return { ok: true };
  },
}];
