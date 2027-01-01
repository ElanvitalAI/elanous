import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerWinOfficeCommands } from '../cli/win-office-cli.js';
import { officeFixture } from '../ux-sim/sim-world/supervisors/win-virtual-office-clones.js';

test('office reads each clone before its first start', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-clone-isolation-'));
  try {
    const f = officeFixture(root, 'happy');
    const program = new Command().exitOverride();
    registerWinOfficeCommands(program, async () => f.d);
    await program.parseAsync(['win', 'office', 'up', '--carrier', 'sim-carrier', '--n', '3'], { from: 'user' });
    const starts = f.calls.filter(args => args[0] === 'start');
    expect(starts).toHaveLength(3);
    const folderSets = f.calls.filter(args => args[0] === 'set' && args[2] === '--shf-host-defined');
    expect(folderSets).toHaveLength(3);
    for (const start of starts) {
      const before = f.calls.slice(0, f.calls.indexOf(start));
      expect(before).toContainEqual(['set', start[1], '--shf-host-defined', 'off', '--shf-host', 'off']);
      expect(before.some(args => args[0] === 'list' && args[1] === '-i' && args[2] === '-j' && args[3] === start[1])).toBe(true);
    }
  } finally { process.exitCode = 0; rmSync(root, { recursive: true, force: true }); }
});

for (const [label, answer] of [
  ['unreadable', { status: 1, stdout: '' }],
  ['timeout', { status: null, stdout: '', timedOut: true }],
  ['malformed', { status: 0, stdout: '{' }],
  ['unknown', { status: 0, stdout: '[]' }],
  ['unknown clipboard', { status: 0, stdout: JSON.stringify([{ 'Miscellaneous Sharing': { 'Shared clipboard mode': 'unknown' }, 'Startup and Shutdown': { 'Startup view': 'headless' } }]) }],
  ['clipboard', { status: 0, stdout: JSON.stringify([{ 'Miscellaneous Sharing': { 'Shared clipboard mode': 'on' }, 'Startup and Shutdown': { 'Startup view': 'headless' } }]) }],
  ['window', { status: 0, stdout: JSON.stringify([{ 'Miscellaneous Sharing': { 'Shared clipboard mode': 'off' }, 'Startup and Shutdown': { 'Startup view': 'window' } }]) }],
] as const) test(`office refuses ${label} clone before start`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-clone-refusal-'));
  try {
    const f = officeFixture(root, 'happy');
    const run = f.d.run;
    f.d.run = (args, timeout) => args[0] === 'list' && args[1] === '-i' && args[2] === '-j' ? answer : run(args, timeout);
    const program = new Command().exitOverride();
    registerWinOfficeCommands(program, async () => f.d);
    await expect(program.parseAsync(['win', 'office', 'up', '--carrier', 'sim-carrier', '--n', '3'], { from: 'user' })).rejects.toThrow('refusing to start');
    expect(f.calls.filter(args => args[0] === 'start')).toHaveLength(0);
  } finally { process.exitCode = 0; rmSync(root, { recursive: true, force: true }); }
});

test('office refuses to start if folder sharing cannot be disabled', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-clone-setting-error-'));
  try {
    const f = officeFixture(root, 'happy');
    const run = f.d.run;
    f.d.run = (args, timeout) => args[0] === 'set' && args.includes('--shf-host-defined')
      ? { status: 1, stdout: '' } : run(args, timeout);
    const program = new Command().exitOverride();
    registerWinOfficeCommands(program, async () => f.d);
    await expect(program.parseAsync(['win', 'office', 'up', '--carrier', 'sim-carrier', '--n', '3'], { from: 'user' })).rejects.toThrow('Carrier operation failed: set');
    expect(f.calls.filter(args => args[0] === 'start')).toHaveLength(0);
  } finally { process.exitCode = 0; rmSync(root, { recursive: true, force: true }); }
});

test('office refuses a clone when the reader throws', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-clone-read-error-'));
  try {
    const f = officeFixture(root, 'happy');
    const run = f.d.run;
    f.d.run = (args, timeout) => {
      if (args[0] === 'list' && args[1] === '-i' && args[2] === '-j') throw Error('reader failed');
      return run(args, timeout);
    };
    const program = new Command().exitOverride();
    registerWinOfficeCommands(program, async () => f.d);
    await expect(program.parseAsync(['win', 'office', 'up', '--carrier', 'sim-carrier', '--n', '3'], { from: 'user' })).rejects.toThrow('reader failed');
    expect(f.calls.filter(args => args[0] === 'start')).toHaveLength(0);
  } finally { process.exitCode = 0; rmSync(root, { recursive: true, force: true }); }
});
