import { expect, test } from 'bun:test';
import { Option } from 'commander';
import { selectedIndexFastRoot, selectedIndexNextTuiRoot, selectedRootArgs } from './index-root-selection.js';

test('CLI root selection keeps root help and local options on the full registrar', () => {
  expect(selectedIndexFastRoot(['--config-dir', '/isolated', 'where', '--json'], false)).toBe('where');
  expect(selectedIndexFastRoot(['--help', 'where'], false)).toBeUndefined();
  expect(selectedIndexFastRoot(['release', '--json'], false)).toBeUndefined();
  expect(selectedIndexFastRoot(['where'], true)).toBeUndefined();
  expect(selectedIndexFastRoot(['watch', 'add', 'https://example.com', '--when=changed', '--every', '5'], false)).toBe('watch');
  expect(selectedIndexFastRoot(['watch', 'status', '--json'], false)).toBeUndefined();
  expect(selectedIndexFastRoot(['--test=/tmp/state', 'graph', 'variant', 'template.yaml', '--plan', '{}', '--run', '--json'], false)).toBe('graph');
  expect(selectedIndexFastRoot(['graph', 'runs', 'status', 'run-id', '--json'], false)).toBe('graph');
  expect(selectedIndexFastRoot(['graph', 'variant', 'template.yaml', '--unknown'], false)).toBeUndefined();
  expect(selectedIndexFastRoot(['graph', 'run', 'template.yaml', '--json'], false)).toBeUndefined();
  expect(selectedIndexFastRoot(['graph', 'variant', 'template.yaml', '--plan', '{}'], true)).toBeUndefined();
});

test('subtree selection honors Commander argv offsets and required root options', () => {
  const options = [new Option('--remote <url>')];
  expect(selectedRootArgs(options, ['--remote', 'help', 'pr'], 'user'))
    .toEqual({ command: 'pr', next: undefined, rootHelp: false });
  expect(selectedRootArgs(options, ['app', '--help', 'help', 'sim'], 'electron'))
    .toEqual({ command: 'help', next: 'sim', rootHelp: true });
  expect(selectedRootArgs(options, ['bun', 'entry', '--', 'pr', '--help']))
    .toEqual({ command: 'pr', next: '--help', rootHelp: false });
});

test('only a clean Next TUI launch uses its dedicated registrar', () => {
  expect(selectedIndexNextTuiRoot(['--test', '--tui', 'next'])).toBe('__tui_next__');
  expect(selectedIndexNextTuiRoot(['--tui', 'next', '--help'])).toBeUndefined();
  expect(selectedIndexNextTuiRoot(['--tui', 'next', '--legacy'])).toBeUndefined();
});
