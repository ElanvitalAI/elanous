// Partial evidence: the real side-panel page paints Korean and English names; JSDOM does not measure layout.
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PANEL-FITS-SMALL-WINDOW',
  title: 'Side panel names follow the device language (layout not measured)',
  async run(ctx) {
    const html = readFileSync(new URL('../../../../apps/desktop/src/right-panel-strip.html', import.meta.url), 'utf8');
    try {
      for (const [language, expected] of [
        ['ko-KR', ['브라우저', '파일', '작업', '나누기']],
        ['en-US', ['Browser', 'Files', 'Work', 'Split']],
      ] as const) {
        const dom = new JSDOM(html, { runScripts: 'dangerously', beforeParse(w) {
          Object.defineProperty(w.navigator, 'language', { value: language });
          Object.defineProperty(w.navigator, 'platform', { value: 'Win32' });
        } });
        try {
          const panel = (dom.window as unknown as { __elnPanel: { set(state: object): void } }).__elnPanel;
          const state = { browser: true, files: true, work: true, mode: 'tabs', active: 'browser', splitEnabled: true };
          panel.set(state); panel.set(state);
          const actual = ['browser-text', 'go-files', 'work-text', 'layout'].map(id => dom.window.document.getElementById(id)?.textContent);
          if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure(`${language}: names differ`, JSON.stringify(actual));
          // source: graphs/policies/desktop-panels-layout.yaml — a 1024px window opens a 358px panel.
          const sheets = Array.from(dom.window.document.styleSheets);
          const compact = sheets.flatMap(sheet => Array.from(sheet.cssRules)).find(rule => rule instanceof dom.window.CSSMediaRule && rule.conditionText === '(max-width: 400px)') as CSSMediaRule | undefined;
          if (!compact || !Array.from(compact.cssRules).some(rule => rule.cssText.includes('.tab.open:not(.on) .x') && rule.cssText.includes('display: none'))) return simWorldFailure('compact panel rule missing', 'the 358px panel no longer uses compact tabs');
          ctx.recorder.event('panel-language', { language, names: actual });
        } finally { dom.window.close(); }
      }
      return simWorldFailure('layout and AI labels not measured', 'layout and AI labels not measured');
    } catch (error) { return simWorldFailure('panel page could not be tested', String(error)); }
  },
}];
