// GOAL-POST-LAND-CORE-66204-PROOF — Browser toolbar localizes in Korean under script-src self CSP without inline scripts
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { mountToolbarPage } from '../../../harness/browser-act.js';
import type { SimWorldScenario } from '../types.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../..');
const toolbarHtmlPath = join(repoRoot, 'apps/desktop/src/browser-toolbar.html');
const fixedWordsPath = join(repoRoot, 'apps/desktop/src/browser-toolbar/fixed-words.js');

const koState = JSON.stringify({
  language: 'ko',
  url: 'https://example.com',
  canBack: true,
  canForward: true,
  space: 'human',
  tabs: [{ id: 1, title: 'Tab 1', active: true }],
  saveOffer: { host: 'example.com' },
});

const enState = JSON.stringify({
  language: 'en',
  url: 'https://example.com',
  canBack: true,
  canForward: true,
  space: 'human',
  tabs: [{ id: 1, title: 'Tab 1', active: true }],
  saveOffer: { host: 'example.com' },
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-POST-LAND-CORE-66204-PROOF',
    title: 'Browser toolbar localizes in Korean under script-src self CSP without inline scripts',
    async run(ctx) {
      const html = readFileSync(toolbarHtmlPath, 'utf8');
      const inspectDom = new JSDOM(html);
      try {
        const doc = inspectDom.window.document;
        const csp = doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '';
        assert.ok(csp.includes("script-src 'self'"), 'C1 CSP must keep script-src self');
        assert.ok(!csp.includes("'unsafe-inline'") || !/script-src[^;]*'unsafe-inline'/.test(csp), 'C1 CSP must not weaken script-src with unsafe-inline');

        const scripts = [...doc.querySelectorAll('script')];
        assert.ok(scripts.length > 0, 'C1 browser-toolbar.html must load toolbar scripts');
        for (const script of scripts) {
          const src = script.getAttribute('src');
          assert.ok(src && src.startsWith('./browser-toolbar/') && src.endsWith('.js'), `C1 every script must be a same-origin external script under ./browser-toolbar/ (got ${src ?? 'inline'})`);
          assert.ok(existsSync(resolve(dirname(toolbarHtmlPath), src)), `C1 external script must exist on disk: ${src}`);
        }
      } finally {
        inspectDom.window.close();
      }

      const page = await mountToolbarPage(toolbarHtmlPath, () => undefined);
      try {
        const doc = page.window.document;
        page.evaluate(`window.__eln.set(${koState})`);
        assert.equal(doc.documentElement.lang, 'ko', 'C1 document lang switches to ko');
        assert.equal(doc.title, '브라우저 도구 모음', 'C1 document title localizes to Korean');
        assert.equal(doc.getElementById('addr')?.getAttribute('placeholder'), '검색 또는 주소 입력', 'C1 address placeholder localizes to Korean');
        assert.equal(doc.getElementById('addr')?.getAttribute('aria-label'), '주소', 'C1 address aria-label localizes to Korean');
        assert.equal(doc.getElementById('reload')?.getAttribute('title'), '새로고침', 'C1 reload title localizes to Korean');
        assert.equal(doc.getElementById('takeover')?.textContent, '직접 하기', 'C1 takeover label localizes to Korean');
        assert.equal(doc.getElementById('save-offer-save')?.textContent, '저장', 'C1 save-offer label localizes to Korean');

        page.evaluate(`window.__eln.set(${enState})`);
        assert.equal(doc.documentElement.lang, 'en', 'E1 document lang stays en in English mode');
        assert.equal(doc.title, 'Browser toolbar', 'E1 document title stays Browser toolbar in English mode');
        assert.equal(doc.getElementById('addr')?.getAttribute('placeholder'), 'Search or enter address', 'E1 address placeholder stays English');
        assert.equal(doc.getElementById('addr')?.getAttribute('aria-label'), 'Address', 'E1 address aria-label stays English');
        assert.equal(doc.getElementById('reload')?.getAttribute('title'), 'Reload', 'E1 reload title stays English');
        assert.equal(doc.getElementById('takeover')?.textContent, 'Take over', 'E1 takeover label stays English');
        assert.equal(doc.getElementById('save-offer-save')?.textContent, 'Save', 'E1 save-offer label stays English');
      } finally {
        page.close();
      }

      // U1: reproduce the #66204 failure in ctx.universeRoot by inlining fixed-words.js under script-src 'self'.
      const synthDir = join(ctx.universeRoot, 'inline-csp-repro');
      mkdirSync(synthDir, { recursive: true });
      const toolbarLink = join(synthDir, 'browser-toolbar');
      if (!existsSync(toolbarLink)) {
        symlinkSync(join(dirname(toolbarHtmlPath), 'browser-toolbar'), toolbarLink, 'dir');
      }
      const inlineHtml = html.replace(
        '<script src="./browser-toolbar/fixed-words.js"></script>',
        `<script>${readFileSync(fixedWordsPath, 'utf8')}</script>`,
      );
      const synthHtmlPath = join(synthDir, 'browser-toolbar.html');
      writeFileSync(synthHtmlPath, inlineHtml, 'utf8');
      const brokenPage = await mountToolbarPage(synthHtmlPath, () => undefined);
      try {
        const doc = brokenPage.window.document;
        brokenPage.evaluate(`window.__eln.set(${koState})`);
        assert.equal(doc.documentElement.lang, 'en', 'U1 inline localizer under script-src self leaves document lang in English');
        assert.equal(doc.title, 'Browser toolbar', 'U1 inline localizer under script-src self fails to localize title');
      } finally {
        brokenPage.close();
      }

      ctx.recorder.step('browser-toolbar-csp-korean-verified');
      return { ok: true };
    },
  },
];
