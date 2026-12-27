import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { registerDesktopVerbs } from '../cli/browser-door.js';
import { ASIDE_ABILITY_ROWS, validateAsideAbilityRows } from './aside-abilities.js';

test('validateAsideAbilityRows accepts default ASIDE_ABILITY_ROWS against registered browser commands', () => {
  const browser = new Command('browser');
  registerDesktopVerbs(browser, () => {}, () => {}, {});
  const available = new Set(browser.commands.map(c => c.name()));
  expect(validateAsideAbilityRows(ASIDE_ABILITY_ROWS, available)).toEqual(ASIDE_ABILITY_ROWS);
});

test('validateAsideAbilityRows refuses a row naming an unknown command and identifies the row by name', () => {
  const available = new Set(['open', 'snapshot']);
  expect(() =>
    validateAsideAbilityRows(
      [
        { name: 'open', command: 'open' },
        { name: 'teleport-tab', command: 'nonexistent_command' },
      ],
      available,
    ),
  ).toThrow('teleport-tab');
});

test('validateAsideAbilityRows refuses empty or missing command with the row name, and accepts an empty list', () => {
  const available = new Set(['open']);
  expect(validateAsideAbilityRows([], available)).toEqual([]);
  expect(() => validateAsideAbilityRows([{ name: 'blank-cmd', command: '' }], available)).toThrow('blank-cmd');
  expect(() => validateAsideAbilityRows([{ name: 'space-cmd', command: '   ' }], available)).toThrow('space-cmd');
});

test('registerDesktopVerbs refuses asideAbilities containing a command the application does not provide', () => {
  const browser = new Command('browser');
  expect(() =>
    registerDesktopVerbs(browser, () => {}, () => {}, {
      asideAbilities: [
        { name: 'open', command: 'open' },
        { name: 'ghost-ability', command: 'no_such_browser_cmd' },
      ],
    }),
  ).toThrow('ghost-ability');
});
