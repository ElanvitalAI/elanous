import { test, expect } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerDeviceCommands, type DeviceCliDeps } from './device-cli.js';

test('page writes standalone screen only when the local door is on', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'spare-page-'));
  try {
    const file = join(dir, 'screen.html');
    const invoke = async (call: NonNullable<DeviceCliDeps['call']>) => {
      const lines: string[] = [], errors: string[] = [], program = new Command().exitOverride();
      registerDeviceCommands(program, { call, out: (s) => lines.push(s), fail: (s) => errors.push(s) });
      await program.parseAsync(['device', 'page', file], { from: 'user' });
      return { lines, errors };
    };
    const good = async () => ({ status: 200, body: { state: 'on', address: '127.0.0.1', port: 31418, key: 'private-sentinel', digits: '916384', name: 'owner-sentinel' } });
    expect((await invoke(good)).errors).toEqual([]);
    const html = await readFile(file, 'utf8');
    expect(html).toContain('예비 화면');
    expect(html).not.toContain('private-sentinel'); expect(html).not.toContain('916384'); expect(html).not.toContain('owner-sentinel');
    expect(html).not.toContain('<script src='); expect(html).not.toContain('<link rel="stylesheet"');
    expect((await invoke(async () => ({ status: 503, body: {} }))).errors.length).toBe(1);
    expect(await readFile(file, 'utf8')).toBe(html);
    expect((await invoke(async () => { throw new Error('read failed'); })).errors).toEqual(['read failed']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
