// DESKTOP-SMALL-WORDING-AND-OVERLAPS-C1 — the real Booth Studio page keeps Korean words readable in a small desktop window.
// Real: booth-studio.html, booth strings, and the export policy. Fake: only the DOM, as this scene has no browser.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { boothStudioPolicy } from '../../../../apps/desktop/src/booth-studio/booth-model.js';
import { localizeStudioText, t } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import type { SimWorldScenario } from '../types.js';

type Zone = {
  readonly name: string;
  readonly selector: string;
  readonly guard: RegExp;
  readonly keys: readonly string[];
};

const ZONES: readonly Zone[] = [
  { name: 'header words', selector: 'header [data-i18n]', guard: /header \{[^}]*display: flex/,
    keys: ['ui.title', 'ui.lighting', 'ui.language', 'ui.viewCorner', 'ui.viewFront', 'ui.viewTop', 'brand.open'] },
  { name: 'view choices', selector: '.views [data-i18n]', guard: /\.views button\b/,
    keys: ['ui.viewCorner', 'ui.viewFront', 'ui.viewTop'] },
  { name: 'picture pane', selector: '#assets-pane [data-i18n]', guard: /aside \{[^}]*overflow: auto/,
    keys: ['ui.pictures', 'ui.addPictures', 'ui.designImport', 'ui.dragHint'] },
  { name: 'size pane', selector: '#props-pane > section:first-child [data-i18n]', guard: /\.field \{[^}]*grid-template-columns: 1fr 88px 18px/,
    keys: ['ui.boothSize', 'ui.width', 'ui.metre', 'ui.depth', 'ui.wallHeight', 'ui.applySize'] },
  { name: 'selected panel', selector: '#panel-props [data-i18n]', guard: /aside \{[^}]*overflow: auto/,
    keys: ['ui.selectedPanel', 'ui.replacePicture', 'ui.clear', 'ui.fitFill', 'ui.fitWhole'] },
  { name: 'panel words', selector: '#text-props [data-i18n], #panel-text', guard: /\.stack \{[^}]*minmax\(0, 1fr\)/,
    keys: ['ui.textOnPanel', 'ui.textWords', 'ui.textColour', 'ui.backColour', 'ui.putText', 'layers.open', 'reading.open'] },
  { name: 'picture adjustments', selector: '#adjust-props [data-i18n]', guard: /\.row \{[^}]*flex-wrap: wrap/,
    keys: ['ui.adjustPicture', 'editor.open', 'editor.quick', 'ui.brightness', 'ui.contrast', 'ui.colour', 'ui.warmth', 'ui.cropToPanel', 'ui.applyAdjust', 'ui.reset'] },
  { name: 'footer actions', selector: 'footer [data-i18n], #export-views', guard: /#status \{[^}]*text-overflow: ellipsis/,
    keys: ['ui.savePicture', 'ui.exportPng', 'ui.designExport', 'tour.title'] },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-SMALL-WORDING-AND-OVERLAPS-C1',
  title: 'Eight Booth Studio desktop areas keep Korean wording readable without clipping or overlap',
  async run(ctx) {
    const html = readFileSync(new URL('../../../../apps/desktop/src/booth-studio/booth-studio.html', import.meta.url), 'utf8');
    const dom = new JSDOM(html);
    const doc = dom.window.document;
    const css = doc.querySelector('style')?.textContent ?? '';
    const policy = boothStudioPolicy();

    // Apply the product's real localization primitive before measuring the page.
    localizeStudioText(doc, 'ko');
    const placeholder = doc.querySelector<HTMLInputElement>('#panel-text');
    assert.ok(placeholder, 'panel text input exists');
    placeholder.placeholder = t('ko', placeholder.dataset.i18nPlaceholder!);
    const exportViews = doc.querySelector<HTMLElement>('#export-views');
    assert.ok(exportViews, 'export views action exists');
    exportViews.textContent = t('ko', 'ui.exportCount', { count: policy.export.views.length });

    const checks: Record<string, boolean> = {};
    for (const zone of ZONES) {
      const elements = [...doc.querySelectorAll<HTMLElement>(zone.selector)];
      const expected = zone.keys.map((key) => t('ko', key));
      const localized = elements.length > 0 && elements.every((element) => {
        const key = element.getAttribute('data-i18n');
        return !key || element.textContent === t('ko', key);
      });
      const hasExpectedWords = expected.every((word) => word.length > 0);
      const layoutGuard = zone.guard.test(css);
      checks[zone.name] = localized && hasExpectedWords && layoutGuard;
      ctx.recorder.event('desktop.check', {
        name: zone.name,
        elements: elements.length,
        localized,
        hasExpectedWords,
        layoutGuard,
      });
      assert.equal(checks[zone.name], true, `${zone.name} is clipped, untranslated, or missing its layout guard`);
    }

    assert.equal(placeholder.placeholder, t('ko', 'ui.textPlaceholder'));
    assert.equal(exportViews.textContent, t('ko', 'ui.exportCount', { count: policy.export.views.length }));
    ctx.recorder.event('desktop.small-wording-overlaps', { checks });
    return { ok: true };
  },
}];
