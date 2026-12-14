import { createRequire } from 'node:module';
import pwaManifest from '../../../../apps/pwa/package.json';
import calloutManifest from '../../../../apps/pwa/src/components/vault/plugins/callout/package.json';
import wikiLinkManifest from '../../../../apps/pwa/src/components/vault/plugins/wiki-link/package.json';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-PACKAGE-7AE45A',
  title: 'Render Vault Markdown with independently installed plugins',
  async run() {
    const appDependencies: Record<string, string> = pwaManifest.dependencies;
    if (appDependencies['remark-callout'] || appDependencies['remark-wiki-link'] || !pwaManifest.workspaces) {
      return { ok: false, diff: 'Vault callout and wiki-link dependencies are still owned by the PWA manifest' };
    }

    if (!calloutManifest.dependencies['remark-callout'] || !wikiLinkManifest.dependencies['remark-wiki-link']) {
      return { ok: false, diff: 'Each Vault plugin must declare its own dependency' };
    }

    const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
    const { createElement } = requirePwa('react') as {
      createElement(component: unknown, props: { markdown: string }): unknown;
    };
    const { renderToStaticMarkup } = requirePwa('react-dom/server') as {
      renderToStaticMarkup(element: unknown): string;
    };
    // Keep the PWA's JSX and React types in its own TypeScript project.
    const vaultMarkdownModule = '../../../../apps/pwa/src/components/vault/VaultMarkdown.tsx';
    const { VaultMarkdown } = await import(vaultMarkdownModule) as { VaultMarkdown: unknown };
    const render = (markdown: string) => renderToStaticMarkup(createElement(VaultMarkdown, { markdown }));

    const html = render('> [!note] Plan\n> Review the draft.\n\nSee [[Other note]].');
    if (!html.includes('callout-title note') || !html.includes('Review the draft.') ||
        !/<button[^>]*>Other note<\/button>/.test(html)) {
      return { ok: false, diff: 'Vault Markdown did not render both the callout and the wiki-link button' };
    }

    const plain = render('A **plain** note.');
    if (!plain.includes('A <strong>plain</strong> note.') || plain.includes('callout-title') || plain.includes('<button')) {
      return { ok: false, diff: 'Plain Markdown rendering changed' };
    }

    return { ok: true };
  },
}];
