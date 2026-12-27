// Done when: with Claude at 3% left and Codex at 70% (synthetic /v1/usage), the New pane chooser lists Elanous first as
// «Recommended», marks Claude low and points to Codex, and marks Codex «Most left».
// Done when: with no usage reported, nothing claims a share (never 100%) and Elanous is still recommended.
// Requires the PWA's dependencies: cd apps/pwa && bun install --frozen-lockfile.
import type { SimWorldScenario } from '../types.js';
import { renderPwa, textOf } from './overview-render.js';
import { launcherStatuses } from '../../../maturity/desktop-terminal-launchers.js';
import { terminalLaunchers } from '../../../../apps/pwa/src/lib/terminal-pane-tree.js';

const usageRows = [
  { provider: 'claude', account: '', subscription: { status: 'available', remainingPercent: 3 } },
  { provider: 'codex', account: '1', subscription: { status: 'available', remainingPercent: 70 } },
  { provider: 'gemini', account: '', subscription: { status: 'unavailable', reason: 'not signed in' } },
];

async function chooserFor(usage: unknown) {
  const page = await renderPwa('../../../../apps/pwa/src/components/overview/DesktopOverview.tsx', 'DesktopOverview', (path) => {
    if (path === '/v1/desktop/overview') return { panes: [], elans: { ok: true, items: [] } };
    if (path === '/v1/projects') return { projects: [] };
    if (path === '/v1/sessions/store') return { sessions: [] };
    if (path === '/v1/usage') return usage;
    // This synthetic machine has the launchers installed and their sign-in status unknown.
    if (path === '/v1/desktop/terminal-launchers') return { launchers: launcherStatuses(terminalLaunchers(), () => true) };
    return new Error(`unexpected fake request ${path}`);
  });
  await page.act(() => { (page.doc.querySelector('[data-elanous-new-pane]') as HTMLButtonElement).click(); });
  await page.settle();
  const items = [...page.doc.querySelectorAll('[data-elanous-picker-item]')].map((b) => ({
    id: b.getAttribute('data-elanous-picker-item'),
    low: b.getAttribute('data-low') === 'true',
    recommended: b.getAttribute('data-recommended') === 'true',
    mostLeft: b.getAttribute('data-most-left') === 'true',
    text: b.textContent?.replace(/\s+/g, ' ').trim() ?? '',
  }));
  const dialog = textOf(page.doc, '[data-elanous-new-pane-dialog]');
  await page.close();
  return { items, dialog };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-PICKER-SUPPLY-HINT',
  title: 'New pane chooser shows each subscription window, recommends Elanous first, and steers away from a low one',
  async run(ctx) {
    const withUsage = await chooserFor({ ok: true, rows: usageRows });
    const none = await chooserFor({ ok: false });
    const by = (list: typeof withUsage.items, id: string) => list.find((i) => i.id === id);
    const checks: Array<{ name: string; ok: boolean; observed: unknown }> = [
      { name: 'Elanous is listed first and recommended', ok: withUsage.items[0]?.id === 'eln' && withUsage.items[0].recommended && withUsage.items.filter((i) => i.recommended).length === 1, observed: withUsage.items.map((i) => i.id) },
      { name: 'Claude at 3% is low and points to Codex', ok: !!by(withUsage.items, 'claude')?.low && (by(withUsage.items, 'claude')?.text.includes('3% left — low, try Codex') ?? false), observed: by(withUsage.items, 'claude') },
      { name: 'Codex at 70% is «Most left»', ok: !!by(withUsage.items, 'codex')?.mostLeft && (by(withUsage.items, 'codex')?.text.includes('70% left') ?? false), observed: by(withUsage.items, 'codex') },
      { name: 'an unreported window says so', ok: by(withUsage.items, 'agy')?.text.includes('No usage reported') ?? false, observed: by(withUsage.items, 'agy') },
      { name: 'with no usage at all nothing claims a share and Elanous stays recommended', ok: none.items[0]?.recommended === true && none.items.every((i) => !i.mostLeft && !i.low) && !none.dialog.includes('100%'), observed: none.items },
      { name: 'the chooser says a plain folder works', ok: withUsage.dialog.includes('git is not needed'), observed: withUsage.dialog },
    ];
    for (const check of checks) ctx.recorder.event('desktop.picker-supply.check', check);
    const failed = checks.find((check) => !check.ok);
    if (failed) return { ok: false, reason: failed.name, diff: `${failed.name}: ${JSON.stringify(failed.observed)}` };
    return { ok: true };
  },
}];
