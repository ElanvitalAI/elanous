import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { AdvancedSetupMap } from '../../../../apps/pwa/src/components/settings/AdvancedSetupMap';
import { BuildInfoCard } from '../../../../apps/pwa/src/components/settings/BuildInfoCard';
import { screenWords } from '../../../../apps/pwa/src/lib/screen-words';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const require = createRequire(import.meta.url);
const { act, createElement, Fragment } = require('../../../../apps/pwa/node_modules/react') as {
  act: (cb: () => Promise<void> | void) => Promise<void>;
  createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown;
  Fragment: unknown;
};
const { createRoot } = require('../../../../apps/pwa/node_modules/react-dom/client') as {
  createRoot: (container: Element) => { render: (el: unknown) => void; unmount: () => void };
};

const GLOBAL_KEYS = ['window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'Event', 'CustomEvent'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-60012-PROOF',
  title: 'Merged settings cards render localized English and Korean copy via screen-words',
  async run(ctx) {
    const prevAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
    const saved = Object.fromEntries(GLOBAL_KEYS.map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
    let root: { render: (el: unknown) => void; unmount: () => void } | undefined;
    try {
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
      const dom = new JSDOM('<!doctype html><div id="r"></div>', { url: 'http://localhost/' });
      const navigator = { userAgent: 'Electron/38.0.0', platform: 'MacIntel', language: 'en-US' };
      for (const k of GLOBAL_KEYS) {
        Object.defineProperty(globalThis, k, {
          configurable: true,
          writable: true,
          value: k === 'window' ? dom.window : k === 'navigator' ? navigator : (dom.window as unknown as Record<string, unknown>)[k],
        });
      }
      root = createRoot(dom.window.document.getElementById('r')!);
      await act(async () => {
        root!.render(createElement(Fragment, null, createElement(AdvancedSetupMap), createElement(BuildInfoCard)));
      });
      const enText = dom.window.document.body.textContent ?? '';
      await act(async () => {
        navigator.language = 'ko-KR';
        dom.window.dispatchEvent(new dom.window.Event('languagechange'));
      });
      const koText = dom.window.document.body.textContent ?? '';
      await act(async () => {
        navigator.language = 'en-US';
        dom.window.dispatchEvent(new dom.window.Event('languagechange'));
      });
      const restoredText = dom.window.document.body.textContent ?? '';
      const wordsCheck = {
        en: screenWords('Settings', false),
        ko: screenWords('Settings', true),
      };
      ctx.recorder.event('settings-screen-words-merged', {
        enHasSetup: enText.includes('Where each thing is set up'),
        enHasBuild: enText.includes('Build information'),
        koHasSetup: koText.includes('무엇을 어디서 정하나'),
        koHasBuild: koText.includes('지금 판'),
        restoredHasSetup: restoredText.includes('Where each thing is set up'),
        wordsCheck,
      });
      if (!enText.includes('Where each thing is set up') || !enText.includes('Build information')) {
        return simWorldFailure('English settings copy did not render', enText);
      }
      if (!koText.includes('무엇을 어디서 정하나') || !koText.includes('지금 판')) {
        return simWorldFailure('Korean settings copy did not update on languagechange', koText);
      }
      if (!restoredText.includes('Where each thing is set up') || wordsCheck.ko !== '설정' || wordsCheck.en !== 'Settings') {
        return simWorldFailure('Settings copy did not restore to English', restoredText);
      }
      return { ok: true };
    } finally {
      if (root) await act(async () => { root!.unmount(); });
      for (const k of GLOBAL_KEYS) {
        const d = saved[k];
        if (d) Object.defineProperty(globalThis, k, d);
        else delete (globalThis as Record<string, unknown>)[k];
      }
      if (prevAct === undefined) delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
      else (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevAct;
    }
  },
}];
