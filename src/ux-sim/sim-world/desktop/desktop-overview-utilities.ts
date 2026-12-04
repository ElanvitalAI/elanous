// DESKTOP-OVERVIEW-UTILITIES — the Overview lists the Utilities of the one registry (graphs/policies/desktop-utilities.yaml).
// Done when: the Overview shows a Utilities section after the Elans, one card per utility the registry offers (Absorb · Notes),
//            each with its summary and where it stands: Notes without a vault folder says «Choose your vault folder».
// Done when: once the vault folder is picked (the same per-device choice the Notes page writes), Notes reads «Ready».
// Done when: a manifest added to the registry shows up in the list with no page edit; a hidden one (visible: false,
//            requires: [advanced]) stays hidden; each card opens the same page as the rail (/utility/?id=<id>).
// Requires the PWA's dependencies: cd apps/pwa && bun install --frozen-lockfile.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { parseDesktopUtilities } from '../../../maturity/desktop-utilities.js';
import type { SimWorldScenario } from '../types.js';
import { renderPwa, textOf } from './overview-render.js';

const REGISTRY = new URL('../../../../graphs/policies/desktop-utilities.yaml', import.meta.url);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-OVERVIEW-UTILITIES',
  title: 'Overview lists the registry\'s Utilities after the Elans, with each one\'s setup step or Ready',
  async run(ctx) {
    const overview = { panes: [], summary: { panes: 0, running: 0, needsYou: 0 }, strip: [], elans: { ok: true, items: [{ id: 'elan-1', title: 'Keep the site green', steps: 2, lastTickAt: '2026-12-04T00:59:00.000Z' }] } };
    const answer = (path: string) => {
      if (path === '/v1/desktop/overview') return overview;
      if (path === '/v1/projects') return { projects: [] };
      if (path === '/v1/sessions/store') return { sessions: [] };
      if (path === '/v1/usage') return { ok: true, rows: [] };
      return new Error(`unexpected fake request ${path}`);
    };
    const checks: Array<{ name: string; ok: boolean; observed: unknown }> = [];
    const cards = (doc: Document) => [...doc.querySelectorAll('[data-elanous-overview-utility]')].map((c) => ({
      id: c.getAttribute('data-elanous-overview-utility'), state: c.getAttribute('data-utility-state'), href: c.getAttribute('href'), text: c.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    }));

    // 1 · the shipped registry on the real Overview page
    const page = await renderPwa('../../../../apps/pwa/src/components/overview/DesktopOverview.tsx', 'DesktopOverview', answer);
    try {
      const doc = page.doc;
      const section = doc.querySelector('[data-elanous-overview-utilities]');
      const elans = doc.querySelector('[data-elanous-overview-elans]');
      const first = cards(doc);
      checks.push({ name: 'Utilities section after the Elans: Absorb and Notes with their summaries',
        ok: !!section && !!elans && (elans.compareDocumentPosition(section) & 4) !== 0 && textOf(doc, '[data-elanous-overview-utilities] h2') === 'Utilities'
          && JSON.stringify(first.map((c) => c.id)) === JSON.stringify(['absorb', 'notes']) && first[0]!.text.includes('Drop links or text here.'),
        observed: first });
      checks.push({ name: 'Notes without a vault folder shows its setup step; Absorb is ready',
        ok: first[1]?.state === 'setup' && first[1]!.text.endsWith('Choose your vault folder') && first[0]?.state === 'ready' && first[0]!.text.endsWith('Ready'),
        observed: first.map((c) => [c.id, c.state, c.text.slice(-30)]) });
      // the Notes page writes this key when the person picks the vault (desktop-utilities.ts writeUtilityFolder)
      await page.act(() => {
        page.window.localStorage.setItem('elanous.utility.folder.vault', '/mnt/d/Notes/Vault');
        page.window.dispatchEvent(new page.window.Event('elanous:utility-folders'));
      });
      await page.settle();
      const after = cards(doc);
      checks.push({ name: 'once the vault folder is picked, Notes reads Ready', ok: after[1]?.state === 'ready' && after[1]!.text.endsWith('Ready'), observed: after.map((c) => [c.id, c.state]) });
      // next/link may drop the slash before the query (same page): compare the page and its id
      const pages = after.map((c) => (c.href ?? '').replace(/\/(?=\?)/, ''));
      checks.push({ name: 'each card opens the same page as the rail', ok: JSON.stringify(pages) === JSON.stringify(['/utility?id=absorb', '/utility?id=notes']), observed: after.map((c) => c.href) });
    } finally {
      await page.close();
    }

    // 2 · a registry with one added manifest and one hidden one — no page edit
    const added = `${readFileSync(REGISTRY, 'utf8')}\n  - id: clipper\n    title: Clipper\n    summary: Pages you clipped from the web.\n    icon: globe\n    entry: { view: notes }\n    needs:\n      - daemon\n      - { folder: clips, label: Clips folder, hint: Pick the folder your web clipper saves into. }\n    visible: true\n    requires: []\n  - id: labs\n    title: Labs\n    summary: Not ready.\n    icon: globe\n    entry: { view: notes }\n    needs: [daemon]\n    visible: false\n    requires: [advanced]\n`;
    const registry = parseDesktopUtilities(parse(added));
    const list = await renderPwa('../../../../apps/pwa/src/components/overview/OverviewUtilities.tsx', 'OverviewUtilities', answer, { daemonUp: true, registry });
    try {
      const got = cards(list.doc);
      checks.push({ name: 'an added manifest appears with its setup step; a hidden one stays hidden',
        ok: JSON.stringify(got.map((c) => c.id)) === JSON.stringify(['absorb', 'notes', 'clipper']) && got[2]!.text.endsWith('Choose your clips folder'),
        observed: got.map((c) => [c.id, c.state, c.text.slice(-30)]) });
    } finally {
      await list.close();
    }

    for (const check of checks) ctx.recorder.event('desktop.overview-utilities.check', check);
    const failed = checks.find((check) => !check.ok);
    if (failed) return { ok: false, reason: failed.name, diff: `${failed.name}: ${JSON.stringify(failed.observed)}` };
    return { ok: true };
  },
}];
