import { createRequire } from 'node:module';
import { VAULT_KO } from '../../../../apps/pwa/src/lib/words/vault';
import { screenWords } from '../../../../apps/pwa/src/lib/screen-words';
import { fixedKorean, type FixedKorean } from '../../../../scripts/fixed-korean';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PRODUCT_FILES = [
  'apps/pwa/src/app/credentials/CredentialVaultView.tsx',
  'apps/pwa/src/components/ui/oauth-paste-back.tsx',
  'apps/pwa/src/app/credentials/page.tsx',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EN-SCREENS-VAULT',
  title: 'The credential vault stays English on an English Windows account',
  async run(ctx) {
    const previousNavigator = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { language: 'en-US', platform: 'Win32', userAgent: 'Windows NT 10.0; Win64; x64' },
    });
    try {
      const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
      const { createElement } = requirePwa('react') as { createElement: (component: unknown, props?: unknown) => unknown };
      const { act, create } = requirePwa('react-test-renderer') as {
        act: (fn: () => Promise<void>) => Promise<void>;
        create: (element: unknown) => { toJSON(): unknown; unmount(): void };
      };
      const { CredentialVaultView } = await import(new URL('../../../../apps/pwa/src/app/credentials/CredentialVaultView.tsx', import.meta.url).href);
      const sources = PRODUCT_FILES.map(file => ({ file, source: ctx.readProduct(file) }));
      const fixed: FixedKorean[] = sources.flatMap(({ file, source }) => fixedKorean(file, source));
      const vaultTitleRow = Object.hasOwn(VAULT_KO, 'Credential vault')
        && screenWords('Credential vault', false) === 'Credential vault'
        && screenWords('Credential vault', true) === VAULT_KO['Credential vault'];
      const englishRows = vaultTitleRow && Object.entries(VAULT_KO).every(([key]) => screenWords(key, false) === key);
      const koreanRows = vaultTitleRow && Object.entries(VAULT_KO).every(([key, value]) => screenWords(key, true) === value);
      const fixture = {
        credentials: [
          { id: 'cred:openai.api_key', label: 'OpenAI', present: true, lastCheckedAt: null, healthLabel: 'Ready', registerable: true, registrationPath: '/credentials/register' },
          { id: 'cred:openrouter.api_key', label: 'OpenRouter', present: false, lastCheckedAt: null, registerable: true, registrationPath: '/credentials/register' },
        ],
      };
      let tree!: ReturnType<typeof create>;
      await act(async () => {
        tree = create(createElement(CredentialVaultView, { load: async () => fixture, startOpenRouter: async () => ({ authorizationUrl: 'https://openrouter.ai/auth' }) }));
        await Promise.resolve();
      });
      const screenshotText = JSON.stringify(tree.toJSON());
      const screenshotIsEnglish = !/[가-힣]/u.test(screenshotText)
        && screenshotText.includes('Credential vault')
        && screenshotText.includes('Credential slots')
        && screenshotText.includes('Connect OpenRouter account');
      const conditions = {
        C1: fixed.length === 0 && screenshotIsEnglish,
        E1: screenWords('Credential vault', true) === '자격 금고',
        U1: sources.length === PRODUCT_FILES.length && fixed.length === 0,
      };
      ctx.recorder.event('vault.english-render', {
        device: 'simulated Windows navigator', language: 'en-US', component: 'CredentialVaultView',
        conditions, fixedKorean: fixed.length, englishRows, koreanRows,
      });
      await act(async () => tree.unmount());
      return conditions.C1 && conditions.E1 && conditions.U1 && englishRows && koreanRows
        ? { ok: true }
        : simWorldFailure(`vault English render failed: ${JSON.stringify({ conditions, fixed: fixed.slice(0, 3), englishRows, koreanRows })}`);
    } finally {
      if (previousNavigator) Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previousNavigator });
      else Reflect.deleteProperty(globalThis, 'navigator');
    }
  },
}];
