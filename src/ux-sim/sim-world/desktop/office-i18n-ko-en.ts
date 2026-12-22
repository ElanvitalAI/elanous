import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { officeCatalog, officeText } from '../../../../apps/desktop/src/office/i18n.js';
import { officePresentation } from '../../../../apps/desktop/src/office/presentation.js';
import { officeRoot, runOfficeI18nLint } from '../../../../scripts/office-i18n-lint.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-OFFICE-I18N-KO-EN-PROOF', title: 'Desktop office copy resolves in ko and en; lint findings are advisory',
    async run(ctx) {
      const issues = runOfficeI18nLint();
      const en = officePresentation('en');
      const ko = officePresentation('ko');
      const ok = en.office === 'Office' && ko.office === '사무실'
        && en.needsHuman === 'Human assistance required' && ko.needsHuman === '사람의 도움 필요'
        && Object.values(en).every((value, i) => value !== Object.values(ko)[i]);
      ctx.recorder.event('desktop.office-i18n', { issues, ok });
      return ok ? { ok: true } : { ok: false, diff: 'Expected localized office copy' };
    },
  },
  {
    id: 'OFFICE-I18N-MISSING-KEY', title: 'L2: missing Korean key falls back to English and lint turns red',
    async run(ctx) {
      const pack = structuredClone(officeCatalog);
      delete pack.locales.ko['office.needsHuman'];
      const text = officeText('ko', 'office.needsHuman', pack);
      const issues = runOfficeI18nLint(officeRoot, pack);
      const ok = text === 'Human assistance required'
        && issues.some(x => x.code === 'catalog-invalid') && issues.some(x => x.code === 'missing-ko');
      ctx.recorder.event('desktop.office-i18n-missing', { ok, issues });
      return ok ? { ok: true } : { ok: false, diff: 'Expected English fallback and missing-ko lint' };
    },
  },
  {
    id: 'OFFICE-I18N-CUSTOMER-LITERAL', title: 'L2: synthetic customer literal rejected at desktop lint entry',
    async run(ctx) {
      const root = mkdtempSync(join(tmpdir(), 'office-i18n-'));
      try {
        mkdirSync(join(root, 'apps/desktop/src/helpdesk'), { recursive: true });
        mkdirSync(join(root, 'src'));
        mkdirSync(join(root, 'graphs/policies'), { recursive: true });
        writeFileSync(join(root, 'graphs/policies/office-ui-strings.yaml'),
          readFileSync(join(officeRoot, 'graphs/policies/office-ui-strings.yaml')));
        // Deliberately synthetic; the linter must not echo this value into evidence/logs.
        writeFileSync(join(root, 'apps/desktop/src/helpdesk/card.ts'),
          'export const title = "Synthetic customer workspace";');
        const issues = runOfficeI18nLint(root);
        const ok = issues.some(x => x.code === 'literal') && !JSON.stringify(issues).includes('Synthetic customer');
        ctx.recorder.event('desktop.office-i18n-literal', { ok, issues });
        return ok ? { ok: true } : { ok: false, diff: 'Expected redacted literal rejection' };
      } finally { rmSync(root, { recursive: true, force: true }); }
    },
  },
];
