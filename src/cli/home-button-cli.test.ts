import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { registerHomeCommands } from './home-cli.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { readHomeButton } from '../home/button.js';

test('home registers the wall button command with press and hold options', () => {
  const program = new Command();
  registerHomeCommands(program);
  const home = program.commands.find(command => command.name() === 'home');
  expect(home, 'Expected home command; observed no home command').toBeDefined();
  const button = home?.commands.find(command => command.name() === 'button');
  expect(button, `Expected home button command; observed ${home?.commands.map(command => command.name()).join(', ')}`).toBeDefined();
  const options = button?.options.map(option => option.long);
  expect(options, `Expected --press and --hold; observed ${JSON.stringify(options)}`).toContain('--press');
  expect(options, `Expected --press and --hold; observed ${JSON.stringify(options)}`).toContain('--hold');
});

test('home button saves the host configuration', async () => {
  const root = mkdtempSync(join(tmpdir(), 'home-button-'));
  setElanousConfigDir(root);
  try {
    const program = new Command(); registerHomeCommands(program);
    await program.parseAsync(['node', 'eln', 'home', 'button', '바 옆', '--press', '커피 한 잔 주세요', '--hold', 'pause']);
    expect(readHomeButton('바 옆', root)).toEqual({ place: '바 옆', press: '커피 한 잔 주세요', hold: 'pause' });
    expect(readHomeButton('other', root)).toBeUndefined();
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});
