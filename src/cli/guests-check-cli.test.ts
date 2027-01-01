import { test, expect } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';
import { canDoFile, HOME_GRAPHS } from '../device-door/can-do.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import type { ReadyDeps } from '../device-door/ready-check.js';
import { installedGraphs } from '../exec-requests/planner.js';
import { registerGuestsCheckCommands } from './guests-check-cli.js';
import { registerGuestsCommands } from './guests-cli.js';
import { registerGuestsReportCommand } from './guests-report-cli.js';

test('guests check shares guests command and sets exit status for independent failures', async () => {
  const root = mkdtempSync(`${tmpdir()}/guest-cli-`), previous = process.exitCode;
  try {
    mkdirSync(dirname(canDoFile(root)), { recursive: true }); writeFileSync(canDoFile(root), JSON.stringify({ guests: true, graphs: HOME_GRAPHS }), { mode: 0o600 });
    let ai = true, connected = true, code = -1;
    const deps: ReadyDeps = { root, door: async () => ({ open: true, devices: [{ id: '123', name: 'screen', connected }] }), graphs: installedGraphs, ai: async () => ai ? 'yes' : '', internet: async () => true, power: async () => ({ ac: true, awake: true }), disk: async () => 2 * 1024 ** 3 }; // not-policy: enough free simulated disk for the check
    const call = async () => { const output: string[] = [], p = new Command(); p.command('guests'); registerGuestsCheckCommands(p, deps, (s) => output.push(s), (n) => { code = n; }); expect(p.commands.filter((c) => c.name() === 'guests')).toHaveLength(1); await p.parseAsync(['node', 'eln', 'guests', 'check']); return output; };
    expect((await call()).every((l) => l.startsWith('🟢'))).toBe(true); expect(code).toBe(0);
    ai = false; connected = false; const lines = await call(); expect(code).toBe(1); expect(lines.filter((l) => l.startsWith('고칠 것:'))).toHaveLength(2); expect(lines.join('\n')).toContain('devices.json');
  } finally { process.exitCode = previous ?? 0; rmSync(root, { recursive: true, force: true }); }
});

test('main and readiness registrations share one guests command', () => {
  const program = new Command();
  registerGuestsCommands(program);
  registerGuestsCheckCommands(program);
  const guests = program.commands.filter((command) => command.name() === 'guests');
  expect(guests).toHaveLength(1);
  expect(guests[0]!.commands.map((command) => command.name())).toEqual(['on', 'report', 'off', 'check']);
});

test('existing guest report and closed-day totals share the real command', async () => {
  const root = mkdtempSync(`${tmpdir()}/guest-report-cli-`), prevSource = getElanousConfigDirOverrideSource(), prevDir = prevSource ? getElanousConfigDir() : undefined;
  const logged: string[] = [], origLog = console.log, previousExit = process.exitCode;
  console.log = (...args: unknown[]) => logged.push(args.map(String).join(' '));
  setElanousConfigDir(root);
  try {
    const program = new Command();
    registerGuestsReportCommand(program);
    registerGuestsCommands(program);
    await program.parseAsync(['node', 'eln', 'guests', 'report']);
    expect(program.commands.find(c => c.name() === 'guests')!.commands.filter(c => c.name() === 'report')).toHaveLength(1);
    expect(logged.join('\n')).toContain('Guest wishes captured from closed days: 0; done: 0; failed: 0; not ended: 0');
    expect(logged.join('\n')).toContain('Completed (all closed guest days): 0');
    expect(logged.join('\n')).toContain('Refused at device door (latest guest day): unavailable');
  } finally {
    console.log = origLog;
    process.exitCode = previousExit ?? 0;
    if (prevDir && prevSource) setElanousConfigDir(prevDir, prevSource); else resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});

test('guests CLI reports stay-awake while guests are here and clears it when off', async () => {
  const root = mkdtempSync(`${tmpdir()}/guest-awake-cli-`), prevSource = getElanousConfigDirOverrideSource(), prevDir = prevSource ? getElanousConfigDir() : undefined;
  const logged: string[] = [], origLog = console.log;
  console.log = (...args: unknown[]) => logged.push(args.map(String).join(' '));
  setElanousConfigDir(root);
  try {
    const program = new Command();
    registerGuestsCommands(program);
    await program.parseAsync(['node', 'eln', 'guests']);
    expect(logged.at(-1)).toBe('Guests are not here.');
    await program.parseAsync(['node', 'eln', 'guests', 'on', '--occasion', 'Evening']);
    expect(logged.at(-1)).toContain('잠들지 않게 하고 있습니다');
    await program.parseAsync(['node', 'eln', 'guests', 'off']);
    expect(logged.at(-1)).toBe('Guests are not here.');
  } finally {
    console.log = origLog;
    if (prevDir && prevSource) setElanousConfigDir(prevDir, prevSource); else resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});

test('quiet and absent device lines are not green', async () => {
  const root = mkdtempSync(`${tmpdir()}/guest-lines-`);
  try {
    mkdirSync(dirname(canDoFile(root)), { recursive: true }); writeFileSync(canDoFile(root), JSON.stringify({ guests: true, graphs: HOME_GRAPHS }), { mode: 0o600 });
    const deps: ReadyDeps = { root, door: async () => ({ open: true, devices: [{ id: 'a', name: 'one', connected: true, heardAgoMs: 45001 }, { id: 'b', name: 'two', connected: false, heardAgoMs: null }] }), graphs: installedGraphs, ai: async () => 'yes', internet: async () => true, power: async () => ({ ac: true, awake: true }), disk: async () => 2 * 1024 ** 3 };
    const output: string[] = []; let code = -1; const p = new Command();
    registerGuestsCheckCommands(p, deps, (s) => output.push(s), (n) => { code = n; });
    await p.parseAsync(['node', 'eln', 'guests', 'check']);
    expect(code).toBe(1); expect(output.find((s) => s.includes('one'))).toContain('대답이 없음'); expect(output.find((s) => s.includes('two'))).toContain('연결되지 않음');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
