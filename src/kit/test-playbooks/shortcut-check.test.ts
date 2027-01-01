import { expect, test } from 'bun:test';
import { checkPlaybookSource } from './store.js';
import { resolveStepForSystem } from './per-system.js';
import { matchesExpectation } from './expectations.js';

const recipe = (machines: string, keys: string) => `schema: recipe@1
kind: test
id: shortcut
title: { en: Shortcut, ko: 단축키 }
why: test
area: desktop
machines: [${machines}]
steps:
  - id: first
    do: press
    keys: Enter
    expect: { not_empty: true }
  - id: open
    do: press
    keys: ${keys}
    expect: { not_empty: true }
`;

test('dual-system Cmd shortcut is refused on its own source line', () => {
  const result = checkPlaybookSource(recipe('mac, windows', 'Cmd+K'));
  expect(result.issues).toContainEqual({ line: 15, message: 'step open uses Cmd on both systems; use Mod instead' });
});

test('dual-system system-specific modifiers are refused with their source line and a replacement', () => {
  for (const key of ['Ctrl', 'Control', 'Option', 'Win', 'Windows', 'Super']) {
    const result = checkPlaybookSource(recipe('mac, windows', `${key}+K`));
    expect(result.ok).toBe(false);
    expect(result.issues.some(issue => issue.line === 15 && issue.message.includes('mac/windows pair'))).toBe(true);
    expect(checkPlaybookSource(recipe('windows', `${key}+K`)).ok).toBe(true);
  }
  const list = checkPlaybookSource(recipe('mac, windows', '[Enter, Ctrl+K]'));
  expect(list.issues.some(issue => issue.line === 15 && issue.message.includes('mac/windows pair'))).toBe(true);
  expect(checkPlaybookSource(recipe('mac, windows', 'Alt+K')).ok).toBe(true);
  expect(checkPlaybookSource(recipe('mac, windows', 'Shift+K')).ok).toBe(true);
});

test('single-system Cmd and dual-system plain keys keep their meaning', () => {
  expect(checkPlaybookSource(recipe('mac', 'Cmd+K')).ok).toBe(true);
  expect(checkPlaybookSource(recipe('mac, windows', 'Enter')).ok).toBe(true);
  expect(resolveStepForSystem({ id: 'old', do: 'press', keys: 'Enter' }, 'windows').keys).toBe('Enter');
});

test('complete pairs resolve and incomplete pairs are rejected', () => {
  expect(checkPlaybookSource(recipe('mac, windows', '{ mac: Cmd+K, windows: Ctrl+K }')).ok).toBe(true);
  expect(checkPlaybookSource(recipe('mac, windows', '{ mac: Cmd+K }')).ok).toBe(false);
  expect(checkPlaybookSource(recipe('mac, windows', '{ windows: Ctrl+K }')).ok).toBe(false);
  expect(checkPlaybookSource(recipe('mac, windows', '{ mac: "", windows: Ctrl+K }')).ok).toBe(false);
  const make = () => ({ id: 'open', do: 'press' as const, keys: { mac: 'Cmd+K', windows: 'Ctrl+K' }, expect: { text: { mac: 'Command', windows: 'Control' } } });
  const mac = resolveStepForSystem(make(), 'mac');
  const windows = resolveStepForSystem(make(), 'windows');
  expect(mac.keys).toBe('Cmd+K');
  expect(windows.keys).toBe('Ctrl+K');
  expect(matchesExpectation(mac.expect, { text: 'Command' })).toBe(true);
  expect(matchesExpectation(windows.expect, { text: 'Control' })).toBe(true);
  expect(matchesExpectation(windows.expect, { text: 'Command' })).toBe(false);
  expect(() => resolveStepForSystem(make(), 'linux')).toThrow('not-measured');
});

test('Mod arrays resolve without changing unrelated keys', () => {
  const step = resolveStepForSystem({ id: 'open', do: 'press', keys: ['Mod+K', 'Enter'] }, 'windows');
  expect(step.keys).toEqual(['Ctrl+K', 'Enter']);
});
