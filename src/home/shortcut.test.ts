import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { registerHomeCommands } from '../cli/home-cli.js';
import { allowHomeShortcut, forgetHomeShortcut, listHomeShortcuts, matchHomeShortcut } from './shortcut.js';

test('host list preserves exact names and fails closed for guests and ambiguous phrases', () => {
  const root = mkdtempSync(join(tmpdir(), 'home-shortcut-'));
  try {
    allowHomeShortcut({ name: 'Music quieter', phrases: ['quiet please'], guests: true }, root);
    allowHomeShortcut({ name: 'Private', phrases: ['private'], guests: false }, root);
    expect(matchHomeShortcut('quiet please', true, root)?.name).toBe('Music quieter');
    expect(matchHomeShortcut('private', true, root)).toBeUndefined();
    expect(matchHomeShortcut('private', false, root)?.name).toBe('Private');
    expect(matchHomeShortcut('quiet please now', false, root)).toBeUndefined();
    allowHomeShortcut({ name: 'Other', phrases: ['quiet please'], guests: false }, root);
    expect(matchHomeShortcut('quiet please', false, root)).toBeUndefined();
    expect(() => allowHomeShortcut({ name: 'Private', phrases: ['private'], guests: true }, root)).toThrow();
    expect(listHomeShortcuts(root).find(row => row.name === 'Private')?.guests).toBe(false);
    forgetHomeShortcut('Other', root);
    expect(matchHomeShortcut('quiet please', false, root)?.name).toBe('Music quieter');
    const path = join(root, 'home-shortcuts', readdirSync(join(root, 'home-shortcuts'))[0]!);
    writeFileSync(path, '{');
    expect(() => matchHomeShortcut('quiet please', true, root)).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('real home CLI stores and removes a host-only exact-name entry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'home-shortcut-cli-')); setElanousConfigDir(root);
  try {
    const program = new Command(); registerHomeCommands(program);
    await program.parseAsync(['node', 'eln', 'home', 'shortcut', 'allow', 'Music quieter', '--says', 'quiet please, softer']);
    expect(listHomeShortcuts(root)).toEqual([{ name: 'Music quieter', phrases: ['quiet please', 'softer'], guests: false }]);
    await program.parseAsync(['node', 'eln', 'home', 'shortcut', 'forget', 'Music quieter']);
    expect(listHomeShortcuts(root)).toEqual([]);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('host must explicitly mark a shortcut for guests', async () => {
  const root = mkdtempSync(join(tmpdir(), 'home-shortcut-guest-')); setElanousConfigDir(root);
  try {
    const program = new Command(); registerHomeCommands(program);
    await program.parseAsync(['node', 'eln', 'home', 'shortcut', 'allow', 'Music quieter', '--says', 'quiet please', '--guests']);
    expect(matchHomeShortcut('quiet please', true, root)?.name).toBe('Music quieter');
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});
