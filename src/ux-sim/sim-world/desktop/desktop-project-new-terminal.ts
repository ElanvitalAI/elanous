// DESKTOP-PROJECT-SESSION-LIST — «New terminal here» on a project row (DESKTOP-SHELL-REDESIGN §3a), over the shipped rules:
// Done when: another project with two remembered panes gains a third pane on the picker, focused, and its sidebar rows keep
//            the two live bodies (the new pane is not a session until an agent is picked);
// Done when: a project at the limit (4) keeps its layout; a project with no layout yet stays without one (its area opens on
//            the picker); the layouts of two projects never mix.
import {
  chooseLauncher, initialPaneLayout, layoutWithNewPane, loadPaneLayout, paneLeaves, projectTerminalRows, savePaneLayout,
  splitPane, terminalLaunchers, type IdMint, type PaneLayout,
} from '../../../../apps/pwa/src/lib/terminal-pane-tree.js';
import type { SimWorldScenario } from '../types.js';

const mint = (prefix: string): IdMint => { let n = 0; return { pane: () => `${prefix}-p${++n}`, terminal: () => `split-${prefix}-t${n}` }; };
class MemoryStorage { readonly map = new Map<string, string>(); getItem(k: string) { return this.map.get(k) ?? null; } setItem(k: string, v: string) { this.map.set(k, v); } }

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-PROJECT-NEW-TERMINAL',
  title: '«New terminal here» on a project row adds one picker pane to that project only',
  async run(ctx) {
    const policy = terminalLaunchers();
    const max = policy.panes.maxPanes;
    const storage = new MemoryStorage();
    const shopMint = mint('shop');
    let shop: PaneLayout = chooseLauncher(initialPaneLayout(shopMint), 'shop-p1', 'claude');
    shop = splitPane(shop, 'shop-p1', 'right', shopMint, max);
    shop = chooseLauncher(shop, shop.focus, 'codex');
    savePaneLayout(storage, policy, 'shop-app', shop);
    const fullMint = mint('full');
    let full: PaneLayout = initialPaneLayout(fullMint);
    for (let i = 0; i < 5; i++) full = splitPane(full, full.focus, 'down', fullMint, max);
    savePaneLayout(storage, policy, 'full-app', full);

    const added = layoutWithNewPane(loadPaneLayout(storage, policy, 'shop-app'), mint('new'), max)!;
    savePaneLayout(storage, policy, 'shop-app', added);
    const back = loadPaneLayout(storage, policy, 'shop-app')!;
    const launchers = paneLeaves(back.root).map((leaf) => leaf.launcher);
    const live = new Map(paneLeaves(back.root).map((leaf) => [leaf.terminalId, { terminalId: leaf.terminalId, alive: true, lastOutputAt: 0 }]));
    const rows = projectTerminalRows(back, policy.launchers, live, 60_000, policy.panes.runningMs).rows.map((row) => row.badge);
    const fullAfter = layoutWithNewPane(loadPaneLayout(storage, policy, 'full-app'), mint('x'), max);
    const none = layoutWithNewPane(loadPaneLayout(storage, policy, 'empty-app'), mint('y'), max);
    const fullUntouched = JSON.stringify(fullAfter) === JSON.stringify(full);
    ctx.recorder.event('desktop.project-new-terminal', { launchers, rows, focus: back.focus, fullUntouched, none });
    const checks = [
      { ok: JSON.stringify(launchers) === JSON.stringify(['claude', 'codex', null]) && back.focus === paneLeaves(back.root)[2]!.id, reason: `the project did not gain one focused picker pane: ${JSON.stringify(launchers)}` },
      { ok: JSON.stringify(rows) === JSON.stringify(['claude', 'codex']), reason: `the sidebar rows changed: ${JSON.stringify(rows)}` },
      { ok: fullUntouched && paneLeaves(full.root).length === max, reason: 'a project at the pane limit was changed' },
      { ok: none === null, reason: 'a project with no layout got one before its area opened' },
    ];
    for (const check of checks) ctx.recorder.event('desktop.project-new-terminal.check', check);
    const failure = checks.find((check) => !check.ok);
    return failure ? { ok: false, reason: failure.reason, diff: failure.reason } : { ok: true };
  },
}];
