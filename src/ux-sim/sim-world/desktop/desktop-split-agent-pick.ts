// DESKTOP-SPLIT-AGENT-PICK — DESKTOP-SHELL-REDESIGN §5 0.4.5 ② acceptance, as one scene over the shipped policies and rules:
// Done when: one tab splits into a 2×2 grid and each pane picks a different body (claude · codex · agy · eln); a fifth split
//            is refused (max 4); closing a middle pane hands its room to the sibling; a pane dragged to its minimum stays ≥ min.
// Done when: the layout survives a restart (saved → read back the same tree, launchers and focus) and two projects keep two
//            separate layouts; the sidebar rows show the body badges of both projects.
// Done when: the picker answers the daemon's facts — agy not installed (greyed, its install line, its key does nothing),
//            claude signed out («Not signed in — opens on Claude Code's sign-in», still pickable) — and the Overview «New pane»
//            chooser shows the same facts with the same keys (one list everywhere); Enter picks the recommended Elanous.
// Done when: selecting an agent (split pane or Overview chooser) brings it to the foreground.
// Scope: rules + the daemon route with fake PATH / sign-in; the real PTYs and the rendered page are out of scope.
import {
  chooseLauncher, clampPaneRatio, closePane, initialPaneLayout, launcherForKey, loadPaneLayout, paneLeaves, projectTerminalRows,
  savePaneLayout, setFocus, splitPane, terminalLaunchers, type IdMint, type PaneLayout,
} from '../../../../apps/pwa/src/lib/terminal-pane-tree.js';
import {
  adoptOpenedTerminal, cellLayoutPolicy, CHAT_CELL_ID, requestOpenTerminal, takeOpenRequest,
} from '../../../../apps/pwa/src/lib/cell-layout.js';
import { cellLayout, defaultCellState, type CellKind } from '../../../maturity/desktop-cell-layout.js';
import { pickerChoiceForKey, pickerChoices, pickerSupply } from '../../../maturity/desktop-picker-supply.js';
import { DESKTOP_OVERVIEW_PANE_PATH, parseDesktopOverviewPolicy } from '../../../maturity/desktop-overview.js';
import { handleDesktopOverviewPane } from '../../../nexus/api/desktop-overview-route.js';
import { handleDesktopTerminalLaunchers, loadDesktopTerminalLaunchers } from '../../../nexus/api/desktop-terminal-launchers-route.js';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { DESKTOP_TERMINAL_LAUNCHERS_PATH, type DesktopTerminalLauncherStatus } from '../../../maturity/desktop-terminal-launchers.js';
import type { SimWorldScenario } from '../types.js';

function mint(prefix: string): IdMint {
  let n = 0;
  return { pane: () => `${prefix}-p${++n}`, terminal: () => `split-${prefix}-t${n}` };
}

class MemoryStorage {
  readonly map = new Map<string, string>();
  getItem(key: string): string | null { return this.map.get(key) ?? null; }
  setItem(key: string, value: string): void { this.map.set(key, value); }
  removeItem(key: string): void { this.map.delete(key); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-SPLIT-AGENT-PICK',
  title: 'Split into four agents, restart, two projects, and one picker that knows what is installed and signed in',
  async run(ctx) {
    const policy = terminalLaunchers();
    const max = policy.panes.maxPanes;
    // (a) 2×2 with four bodies.
    const ids = mint('shop');
    let layout: PaneLayout = initialPaneLayout(ids);
    const first = layout.focus;
    layout = splitPane(layout, first, 'right', ids, max);
    const second = layout.focus;
    layout = splitPane(layout, first, 'down', ids, max);
    const third = layout.focus;
    layout = splitPane(layout, second, 'down', ids, max);
    const fourth = layout.focus;
    const bodies: Array<[string, string]> = [[first, 'claude'], [second, 'codex'], [third, 'agy'], [fourth, 'eln']];
    for (const [pane, launcher] of bodies) layout = chooseLauncher(layout, pane, launcher);
    const grid = paneLeaves(layout.root).map((leaf) => leaf.launcher);
    const fifth = splitPane(layout, fourth, 'right', ids, max);
    const refusedFifth = paneLeaves(fifth.root).length === max;
    const closedMiddle = closePane(layout, second);
    const afterClose = closedMiddle ? paneLeaves(closedMiddle.root).map((leaf) => leaf.launcher) : [];
    const minRatio = clampPaneRatio(0.001, 600, policy.panes.minPanePx);
    ctx.recorder.event('desktop.split-pick.grid', { grid, refusedFifth, afterClose, minRatio });

    // (b) restart + two projects.
    const storage = new MemoryStorage();
    savePaneLayout(storage, policy, 'shop-app', layout);
    const other = chooseLauncher(initialPaneLayout(mint('docs')), 'docs-p1', 'codex');
    savePaneLayout(storage, policy, 'docs-site', other);
    const restored = loadPaneLayout(storage, policy, 'shop-app');
    const restoredHq = loadPaneLayout(storage, policy, 'docs-site');
    const live = (l: PaneLayout | null) => new Map(paneLeaves(l!.root).map((leaf) => [leaf.terminalId, { terminalId: leaf.terminalId, alive: true, lastOutputAt: 0 }]));
    const shopRows = projectTerminalRows(restored, policy.launchers, live(restored), 60_000, policy.panes.runningMs).rows.map((row) => row.badge);
    const hqRows = projectTerminalRows(restoredHq, policy.launchers, live(restoredHq), 60_000, policy.panes.runningMs).rows.map((row) => row.badge);
    ctx.recorder.event('desktop.split-pick.restart', { same: JSON.stringify(restored) === JSON.stringify(layout), shopRows, hqRows });

    // (c) one picker: the daemon's facts (agy missing · claude signed out) in the split picker and the Overview chooser.
    const res = await handleDesktopTerminalLaunchers(new Request(new URL(DESKTOP_TERMINAL_LAUNCHERS_PATH, 'http://sim.invalid')), {
      authorize: () => true,
      policy: () => loadDesktopTerminalLaunchers(),
      which: (command) => (command === 'agy' ? null : command),
      agyOptions: { env: { PATH: '' }, checkExecutable: () => 'missing' },
      signIn: async () => ({ claude: false, codex: true, agy: null }),
    });
    const statuses = ((await res.json()) as { launchers: DesktopTerminalLauncherStatus[] }).launchers;
    const agyKey = statuses.find((s) => s.id === 'agy')!.key;
    const splitAgyPick = launcherForKey(statuses, agyKey);
    const overviewPolicy = parseDesktopOverviewPolicy(parse(readFileSync(new URL('../../../../graphs/policies/desktop-overview.yaml', import.meta.url), 'utf8')));
    const choices = pickerChoices(pickerSupply([], overviewPolicy), statuses);
    const by = (id: string) => choices.find((c) => c.id === id)!;
    const sameKeys = choices.every((c) => c.key === statuses.find((s) => s.id === c.id)?.key);
    ctx.recorder.event('desktop.split-pick.picker', {
      agy: { installed: by('agy').installed, fix: by('agy').fix, splitPick: splitAgyPick, overviewPick: pickerChoiceForKey(choices, agyKey) },
      claude: { fix: by('claude').fix, pick: pickerChoiceForKey(choices, by('claude').key!) },
      enter: pickerChoiceForKey(choices, 'Enter'), sameKeys,
    });

    // (d) selecting an agent brings it to the foreground (split focus + Overview chooser -> focus cell).
    const splitFocusedOnPick = chooseLauncher(setFocus(layout, first), second, 'codex').focus === second;
    const projectDir = join(ctx.universeRoot, 'shop-app');
    mkdirSync(projectDir, { recursive: true });
    const spawnedList: Array<{ cwd: string; command: string }> = [];
    const openRes = await handleDesktopOverviewPane(
      new Request(new URL(DESKTOP_OVERVIEW_PANE_PATH, 'http://sim.invalid'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ launcher: 'claude', projectId: 'shop-app' }),
      }),
      {
        authorize: () => true,
        policy: () => overviewPolicy,
        projectFolder: async (id) => (id === 'shop-app' ? projectDir : null),
        defaultFolder: () => ctx.universeRoot,
        spawnPane: async (opts) => {
          spawnedList.push(opts);
          return 'split-picked-claude';
        },
      },
    );
    const spawned = spawnedList[0] ?? null;
    const opened = (await openRes.json()) as { terminalId?: string; launcher?: string; cwd?: string };
    const cellPolicy = cellLayoutPolicy();
    if (opened.terminalId) requestOpenTerminal(storage, cellPolicy, 'shop-app', opened.terminalId);
    const requestedId = takeOpenRequest(storage, cellPolicy, 'shop-app');
    const secondReadNull = takeOpenRequest(storage, cellPolicy, 'shop-app') === null;
    let cellSeq = 0;
    const mintCell = (kind: CellKind): string => (kind === 'chat' ? CHAT_CELL_ID : `${kind}-${++cellSeq}`);
    const baseCells = defaultCellState(cellPolicy, mintCell);
    const adopted = requestedId ? adoptOpenedTerminal(baseCells, requestedId, cellPolicy, mintCell) : baseCells;
    const foreground = cellLayout(cellPolicy, adopted, 1440, 900);
    ctx.recorder.event('desktop.split-pick.foreground', {
      splitFocusedOnPick,
      opened,
      spawned,
      requestedId,
      focus: adopted.focus,
      slots: foreground.slots.map((s) => `${s.role}:${s.id}`),
      strip: foreground.strip?.items.map((i) => i.id) ?? [],
    });

    const checks = [
      { ok: JSON.stringify(grid) === JSON.stringify(['claude', 'agy', 'codex', 'eln']), reason: `the 2×2 grid does not hold four different bodies: ${JSON.stringify(grid)}` },
      { ok: refusedFifth, reason: `a fifth pane was added past max_panes ${max}` },
      { ok: JSON.stringify(afterClose) === JSON.stringify(['claude', 'agy', 'eln']), reason: `closing the middle (codex) pane left ${JSON.stringify(afterClose)}` },
      { ok: minRatio * 600 >= policy.panes.minPanePx - 0.5, reason: `a pane dragged to its minimum is ${minRatio * 600} px, under ${policy.panes.minPanePx}` },
      { ok: JSON.stringify(restored) === JSON.stringify(layout), reason: 'the four-pane layout did not come back the same after a restart' },
      { ok: shopRows.length === 4 && hqRows.join() === 'codex', reason: `two projects do not keep their own sessions: shop ${shopRows} · hq ${hqRows}` },
      { ok: by('agy').installed === false && (by('agy').fix ?? '').startsWith('Not installed — ') && splitAgyPick === null && pickerChoiceForKey(choices, agyKey) === null, reason: 'a not-installed agy is pickable or shows no install line' },
      { ok: by('claude').fix === "Not signed in — opens on Claude Code's sign-in" && pickerChoiceForKey(choices, by('claude').key!) === 'claude', reason: 'a signed-out claude is not marked or cannot be picked' },
      { ok: sameKeys && pickerChoiceForKey(choices, 'Enter') === 'eln', reason: 'the Overview chooser does not use the split picker keys, or Enter is not Elanous' },
      {
        ok: splitFocusedOnPick
          && openRes.status === 200
          && opened.terminalId === 'split-picked-claude'
          && spawned?.command === 'claude'
          && spawned?.cwd === projectDir
          && requestedId === 'split-picked-claude'
          && secondReadNull
          && adopted.focus === 'terminal-1'
          && JSON.stringify(foreground.slots.map((s) => `${s.role}:${s.id}`)) === JSON.stringify(['focus:terminal-1'])
          && JSON.stringify(foreground.strip?.items.map((i) => i.id)) === JSON.stringify([CHAT_CELL_ID]),
        reason: 'selecting an agent did not bring it to the foreground',
      },
    ];
    for (const check of checks) ctx.recorder.event('desktop.split-pick.check', check);
    const failure = checks.find((check) => !check.ok);
    return failure ? { ok: false, reason: failure.reason, diff: failure.reason } : { ok: true };
  },
}];
