import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import type { OfficeMemberDeps } from '../../../land-graph/office-member.js';
import { officeFixture } from './win-virtual-office-clones.js';

test.each(['SIGINT', 'SIGTERM'] as const)('a real %s interrupts a member change without damaging peers', async signal => {
  const root = mkdtempSync(join(tmpdir(), 'office-child-interrupt-'));
  const child = Bun.spawn([process.execPath, join(import.meta.dir, 'win-office-signal-child.ts'), root, signal], { stdout: 'pipe', stderr: 'pipe' });
  try {
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    let output = '';
    let sent = false;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      output += decoder.decode(chunk.value, { stream: true });
      if (!sent && output.includes('OFFICE_SIGNAL_READY')) {
        sent = true;
        child.kill(signal);
      }
    }
    const errors = await new Response(child.stderr).text();
    expect({ exit: await child.exited, sent, errors }).toEqual({ exit: 0, sent: true, errors: '' });
    expect(output).toContain('OFFICE_SIGNAL_RESULT {"aborted":true,"intact":true}');
  } finally {
    child.kill();
    rmSync(root, { recursive: true, force: true });
  }
});

test('replace interrupted after handback retains the original and other members', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-replace-interrupt-'));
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
    const before = JSON.parse(readFileSync(f.journal, 'utf8')) as { members: { name: string; uuid: string }[] };
    const controller = new AbortController();
    deps.signal = controller.signal;
    deps.handBackPart = async () => { controller.abort(); };
    await expect(invoke(['replace', before.members[0]!.name])).rejects.toThrow('aborted');
    const after = JSON.parse(readFileSync(f.journal, 'utf8')) as { members: { name: string; phase: string }[] };
    for (const member of before.members) {
      expect(f.vms.get(member.name)).toBe('running');
      expect(after.members.find(m => m.name === member.name)?.phase).toBe('prepared');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test.each(['SIGINT', 'SIGTERM'] as const)('CLI %s at the handback boundary keeps all original members', async (signal) => {
  const root = mkdtempSync(join(tmpdir(), 'office-cli-interrupt-'));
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
    const before = JSON.parse(readFileSync(f.journal, 'utf8')) as { members: { name: string }[] };
    const listeners = new Set(process.listeners(signal));
    deps.handBackPart = async () => {
      for (const listener of process.listeners(signal)) {
        if (!listeners.has(listener)) listener.call(process, signal);
      }
    };
    await expect(invoke(['replace', before.members[0]!.name])).rejects.toThrow('aborted');
    expect(new Set(process.listeners(signal))).toEqual(listeners);
    const after = JSON.parse(readFileSync(f.journal, 'utf8')) as { members: { name: string; phase: string }[] };
    for (const member of before.members) {
      expect(f.vms.get(member.name)).toBe('running');
      expect(after.members.find(m => m.name === member.name)?.phase).toBe('prepared');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
