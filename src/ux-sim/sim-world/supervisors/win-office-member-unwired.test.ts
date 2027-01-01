import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import type { OfficeMemberDeps } from '../../../land-graph/office-member.js';
import { officeFixture } from './win-virtual-office-clones.js';

test('member preparation failure is reported without exposing external diagnostics', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-prepare-failure-'));
  const f = officeFixture(root, 'happy');
  f.d.freeGb = () => Number.MAX_SAFE_INTEGER;
  const invoke = async (args: string[]) => {
    const cli = new Command().exitOverride();
    registerWinOfficeCommands(cli, async () => f.d);
    await cli.parseAsync(['win', 'office', ...args, '--carrier', 'sim-carrier'], { from: 'user' });
  };
  try {
    await invoke(['up', '--n', '4']);
    const before = JSON.parse(readFileSync(f.journal, 'utf8')) as { members: { name: string }[] };
    f.d.prepare = async () => { throw Error('private external diagnostic'); };
    Object.assign(f.d, { handBackPart: async () => {} });
    let error = '';
    try { await invoke(['replace', before.members[0]!.name]); } catch (e) { error = String(e); }
    expect(error).toContain('Guest preparation failed');
    expect(error).not.toContain('private external diagnostic');
    expect(readFileSync(f.journal, 'utf8')).not.toContain('private external diagnostic');
    for (const member of before.members) expect(f.vms.get(member.name)).toBe('running');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('failed handback leaves the office intact and permits a later retry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-handback-retry-'));
  const f = officeFixture(root, 'happy');
  f.d.freeGb = () => Number.MAX_SAFE_INTEGER;
  const deps: OfficeMemberDeps = f.d;
  const invoke = async (args: string[]) => {
    const cli = new Command().exitOverride();
    registerWinOfficeCommands(cli, async () => deps);
    await cli.parseAsync(['win', 'office', ...args, '--carrier', 'sim-carrier'], { from: 'user' });
  };
  try {
    await invoke(['up', '--n', '4']);
    const before = readFileSync(f.journal, 'utf8');
    const members = JSON.parse(before).members as { name: string; uuid: string }[];
    const selected = members[0]!;
    deps.handBackPart = async () => { throw Error('handback failed'); };
    f.calls.length = 0;
    await expect(invoke(['remove', selected.name, '--now'])).rejects.toThrow('handback failed');
    expect(f.calls).toEqual([]);
    expect(readFileSync(f.journal, 'utf8')).toBe(before);
    for (const member of members) expect(f.vms.get(member.name)).toBe('running');
    const handed: string[] = [];
    deps.handBackPart = async member => { handed.push(member); };
    await invoke(['remove', selected.name, '--now']);
    expect(handed).toEqual([selected.name]);
    for (const member of members.slice(1)) {
      expect(f.vms.get(member.name)).toBe('running');
      expect(f.calls.some(args => args.includes(member.name) || args.includes(member.uuid))).toBe(false);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('office member changes refuse to destroy work when the live handback or drain is unavailable', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-unwired-'));
  const f = officeFixture(root, 'happy');
  f.d.freeGb = () => Number.MAX_SAFE_INTEGER;
  const invoke = async (args: string[]) => {
    const p = new Command().exitOverride();
    registerWinOfficeCommands(p, async () => f.d);
    await p.parseAsync(['win', 'office', ...args, '--carrier', 'sim-carrier'], { from: 'user' });
  };
  try {
    await invoke(['up', '--n', '4']);
    const before = readFileSync(f.journal, 'utf8');
    const member = JSON.parse(before).members[0].name as string;
    f.calls.length = 0;
    await expect(invoke(['remove', member, '--now'])).rejects.toThrow('work handback is unavailable');
    await expect(invoke(['remove', member])).rejects.toThrow('work drain is unavailable');
    await expect(invoke(['replace', member])).rejects.toThrow('work handback is unavailable');
    expect(f.calls).toEqual([]);
    expect(readFileSync(f.journal, 'utf8')).toBe(before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
