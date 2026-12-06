// DESKTOP-FIRST-SCREEN — the first screen's badges and Resume need each pane's CLI: read from the page's own pane memory.
import { expect, test } from 'bun:test';
import { DESKTOP_OVERVIEW, launchersFromMemory } from './desktop-overview';

test('launchers come from the pane layouts and the cells memory; broken entries are skipped', () => {
  const store = new Map<string, string>([
    ['elanous.desktop.termPanes.p1', JSON.stringify({ root: { kind: 'split', a: { kind: 'pane', id: 'a', terminalId: 'split-a', launcher: 'claude' }, b: { kind: 'pane', id: 'b', terminalId: 'split-b', launcher: null } } })],
    ['elanous.desktop.cells.v1.none', JSON.stringify({ cells: [{ id: 't', kind: 'terminal', terminalId: 'split-c', launcher: 'codex' }] })],
    ['elanous.desktop.termPanes.broken', '{nope'],
    ['other.key', JSON.stringify({ terminalId: 'split-z', launcher: 'eln' })],
  ]);
  const keys = [...store.keys()];
  const storage = { length: keys.length, key: (i: number) => keys[i] ?? null, getItem: (k: string) => store.get(k) ?? null };
  expect([...launchersFromMemory(storage)].sort()).toEqual([['split-a', 'claude'], ['split-c', 'codex']]);
  expect(launchersFromMemory(null).size).toBe(0);
});

test('the first screen policy: Elanous answers the one line by default; Claude and Codex can resume and take a prompt', () => {
  expect(DESKTOP_OVERVIEW.firstScreen.askDefault).toBe('eln');
  const byId = Object.fromEntries(DESKTOP_OVERVIEW.picker.launchers.map((l) => [l.id, [l.resume, l.promptArg]]));
  expect(byId).toEqual({ eln: ['', false], claude: ['--continue', true], codex: ['resume --last', true], agy: ['', false], shell: ['', false] });
});
