// CENTRE-SPEAKS-KOREAN — every word the centre's cells show has a Korean row, and the label of each kind of cell and pane state too.
import { readFileSync } from 'node:fs';
import { expect, test } from 'bun:test';
import { PANE_STATE_LABEL } from '../../../../../src/maturity/desktop-overview';
import { paneKeyAction } from '@/lib/terminal-pane-tree';
import { conductorPolicy } from '@/lib/conductor-view';
import { UNRECOGNISED_PROMPT } from '../../../../../src/els/pane-status';
import { keysHere, launcherLine, screenWords } from '@/lib/screen-words';

const FILES = ['./CellShell.tsx', './CellArea.tsx', './ConductorBar.tsx', '../terminal/LauncherPicker.tsx', '../terminal/AgentMenu.tsx'];

test('no word of the centre stays in English in a Korean app', () => {
  const words = new Set<string>(['Chat', 'Browser', 'Files', 'App', 'Screen', 'New pane', 'Unknown', 'running', 'idle', 'Menu', 'Close', 'Attach files', UNRECOGNISED_PROMPT, conductorPolicy().emptyNote, ...Object.values(PANE_STATE_LABEL)]);
  for (const file of FILES) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const call of source.matchAll(/\bt\(([^()]*(?:\([^()]*\)[^()]*)*)\)/g)) if (!call[1]!.includes('`')) for (const word of call[1]!.matchAll(/'([^'$]+)'/g)) if (/[A-Za-z] ?[a-z{]/.test(word[1]!) && !/^(side|chat|browser|terminal|screen|workflow\.brand)$/.test(word[1]!)) words.add(word[1]!);
    // a word written straight into a title or a name is missed by the table
    expect([...source.matchAll(/(?:title|aria-label|placeholder)="([A-Z][^"]*)"/g)].map((m) => m[1])).toEqual([]);
  }
  expect([...words].filter((word) => screenWords(word, true) === word)).toEqual([]);
  expect(screenWords('At most {count} cells', true, { count: 9 })).toBe('칸은 9개까지 열 수 있습니다');
  expect(screenWords('Close {name}', false, { name: 'Notes' })).toBe('Close Notes');
});

test('why an agent cannot open here reads Korean, with its command as it is', () => {
  const ko = (text: string, values?: Readonly<Record<string, string | number>>) => screenWords(text, true, values);
  const claude = { id: 'claude', label: 'Claude Code', command: 'claude', key: '1', icon: 'claude', install: 'npm install x', installed: false, signedIn: null } as unknown as Parameters<typeof launcherLine>[0];
  expect(launcherLine(claude, ko)).toBe('설치 안 됨 — npm install x');
  expect(launcherLine({ ...claude, installed: true, signedIn: false }, ko)).toBe('로그인 안 됨 — Claude Code 로그인 화면이 열림');
  expect(launcherLine({ ...claude, installed: true, signedIn: true }, ko)).toBeNull();
});

test('a line names the keys this computer has', () => {
  expect(keysHere('칸 닫기 (⌘W)', false)).toBe('칸 닫기 (Alt+Shift+W)');
  expect(keysHere('브라우저 열기 (⌘⇧B)', false)).toBe('브라우저 열기 (Ctrl+Shift+B)');
  expect(keysHere('칸 닫기 (⌘W)', true)).toBe('칸 닫기 (⌘W)');
  expect(['⌘⇧J', '⌘K', '⇧⌘O', '⌘⇧+', '⌘⇧Space', '⌘1', '⌘↵', '⌘\\', '⌥⌘S'].map((keys) => keysHere(`(${keys})`, false)))
    .toEqual(['(Ctrl+Shift+J)', '(Ctrl+K)', '(Ctrl+Shift+O)', '(Ctrl+Shift++)', '(Ctrl+Shift+Space)', '(Ctrl+1)', '(Ctrl+↵)', '(Ctrl+\\)', '(Ctrl+Alt+S)']);
  // the cells' own keys, as the page listens for them outside a Mac
  const press = (key: string) => paneKeyAction({ key, altKey: true, shiftKey: true, ctrlKey: false, metaKey: false }, false)?.kind;
  expect([press('T'), press('W'), press('G')]).toEqual(['new', 'close', 'grid']);
});
