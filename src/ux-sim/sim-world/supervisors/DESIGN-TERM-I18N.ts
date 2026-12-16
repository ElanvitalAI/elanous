import { readFileSync } from 'node:fs';
import { lintWeaveTerms } from '../../../expression/i18n/design-term-lint.js';
import { messagesKo } from '../../../expression/i18n/messages.ko.js';
import { messagesEn } from '../../../expression/i18n/messages.en.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-TERM-I18N',
  title: 'Weave terminology and Design tabs',
  async run({ recorder }) {
    const clean = [...lintWeaveTerms(messagesKo), ...lintWeaveTerms(messagesEn)];
    const rejected = lintWeaveTerms({ synthetic: '캔버스' });
    const weave = readFileSync('apps/pwa/src/components/workflows/WorkflowsPanel.tsx', 'utf8');
    const tabs = readFileSync('apps/pwa/src/components/design/DesignTabs.tsx', 'utf8');
    const labels = [...tabs.matchAll(/label: '([^']+)'/g)].map((m) => m[1]);
    const ok = clean.length === 0 && rejected.join() === 'synthetic' && !weave.includes('캔버스') && labels.join() === 'Canvas,Board,Check';
    recorder.event('design-term-i18n.checked', { clean, rejected, labels });
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ clean, rejected, labels }) };
  },
}];
