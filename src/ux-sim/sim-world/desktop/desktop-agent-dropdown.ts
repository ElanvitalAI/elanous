// DESKTOP-AGENT-DROPDOWN (대표 12-06 16:1x «새 터미널을 띄울 때 아이콘이 있는 드롭다운이 클릭하자마자 보이고 고르면 바로 뜨게» · 16:2x
// «분할하자마자 아이콘이 있는 codex · claude · eln 이 보이게») — sim scene over the REAL launcher policy and the REAL pane rules
// (apps/pwa/src/lib/terminal-pane-tree.ts): the menu's list needs no network to show; a pick makes exactly one new pane that
// starts that agent at once; keys 1–5 and ⏎ (the last pick) pick; a not-installed agent never starts; a split's new pane
// shows the icon tiles (no launcher yet).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  defaultLauncher, initialPaneLayout, loadTerminalLaunchers, menuKeyPick, paneLeaves, parseTerminalPanesCommand, pickedLauncherToStart, splitPane,
  unknownLauncherStatuses, type IdMint,
} from '../../../../apps/pwa/src/lib/terminal-pane-tree.js';
import { defaultCellState, openCell, parseDesktopCellLayout } from '../../../maturity/desktop-cell-layout.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-AGENT-DROPDOWN',
  title: 'New terminal: icon menu at once · a pick starts that agent in one new pane · 1–5 / ⏎ last · split = icon tiles in the new pane',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const policy = loadTerminalLaunchers(parse(readFileSync(join(REPO_ROOT, 'graphs/policies/desktop-terminal-launchers.yaml'), 'utf8')));
    let p = 0; let t = 0;
    const mint: IdMint = { pane: () => `p${++p}`, terminal: () => `split-t${++t}` };

    // 1 · the menu shows before the daemon answers: the policy's list, each with its icon and key.
    const offline = unknownLauncherStatuses(policy);
    check('menu list without waiting for the daemon (icons · keys)', offline.map((l) => `${l.key}:${l.id}:${l.icon}`),
      ['1:claude:sparkles', '2:codex:code', '3:agy:rocket', '4:eln:infinity', '5:shell:terminal']);
    // The daemon's answer: agy not installed.
    const statuses = offline.map((l) => (l.id === 'agy' ? { ...l, installed: false } : l));

    // 2 · a pick on the menu → the page asks for a new cell WITH that agent → exactly one new cell, already started (CellShell).
    const cellPolicy = parseDesktopCellLayout(parse(readFileSync(join(REPO_ROOT, 'graphs/policies/desktop-layout.yaml'), 'utf8')));
    {
      const cmd = parseTerminalPanesCommand({ action: 'new', launcher: 'codex' });
      const before = defaultCellState(cellPolicy, (k) => `${k}-1`);
      const startNow = pickedLauncherToStart(cmd && cmd.action === 'new' ? cmd.launcher : undefined, statuses);
      const after = openCell(before, { id: 't-new', kind: 'terminal', terminalId: 'split-new', launcher: startNow }, cellPolicy);
      check('a pick → one new cell, started with that agent (no tiles step), in focus', { cmd, cells: after.cells.map((c) => `${c.id}:${c.launcher ?? '-'}`), focus: after.focus },
        { cmd: { action: 'new', launcher: 'codex' }, cells: ['chat-1:-', 't-new:codex'], focus: 't-new' });
    }

    // 3 · keys: 1–5 pick (installed only) · ⏎ = the last pick · a stray key nothing.
    check('keys 1–5 · ⏎ = last · not installed / stray = nothing', [
      menuKeyPick(statuses, '4', 'codex'), menuKeyPick(statuses, 'Enter', defaultLauncher(statuses, 'codex')), menuKeyPick(statuses, '3', 'codex'),
      menuKeyPick(statuses, 'x', 'codex'), menuKeyPick(statuses, 'Enter', defaultLauncher(statuses, 'agy')),
    ], ['eln', 'codex', null, null, 'claude']);

    // 4 · a not-installed agent never starts; a bad id is no launcher.
    {
      check('not installed → the cell waits on its icon tiles', [pickedLauncherToStart('agy', statuses), pickedLauncherToStart(undefined, statuses)], [null, null]);
      check('a malformed launcher id in the command is dropped', parseTerminalPanesCommand({ action: 'new', launcher: 'rm -rf' }), { action: 'new' });
    }

    // 5 · ⌘D / ⌘⇧D / the pane header split: the new pane shows the icon tiles right there (launcher null), nothing to reopen.
    {
      let l3 = initialPaneLayout(mint, { terminalId: 'split-z', launcher: 'eln' });
      l3 = splitPane(l3, l3.focus, 'down', mint, policy.panes.maxPanes);
      const leaves = paneLeaves(l3.root);
      check('a split\'s new pane holds the focus and waits on its icon tiles', { focus: l3.focus === leaves[1]!.id, launcher: leaves[1]!.launcher }, { focus: true, launcher: null });
    }

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
