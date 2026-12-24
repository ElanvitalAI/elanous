import { describe, expect, test } from 'bun:test';
import { bunSpawnPty, endPtyChild } from './bun-native-pty.js';

const child = () => {
  const calls: string[] = [];
  return { calls, kill: (signal?: string) => { calls.push(`kill ${signal}`); },
    terminal: { closed: false, write: () => 0, resize: () => undefined, close: () => { calls.push('close'); } } };
};

describe('ending a terminal', () => {
  test('Windows: a hang-up ends the shell and closes its console', () => {
    for (const signal of ['SIGHUP', 'SIGTERM', 'SIGKILL', undefined]) {
      const proc = child();
      endPtyChild(proc, signal, 'win32');
      expect(proc.calls).toEqual(['kill SIGKILL', 'close']);
    }
  });
  test('Windows: an interrupt is passed on and the terminal stays', () => {
    const proc = child();
    endPtyChild(proc, 'SIGINT', 'win32');
    expect(proc.calls).toEqual(['kill SIGINT']);
  });
  test('Windows: a shell that is already gone still gets its console closed', () => {
    const proc = child();
    proc.kill = () => { throw new Error('gone'); };
    endPtyChild(proc, 'SIGHUP', 'win32');
    expect(proc.calls).toEqual(['close']);
  });
  test('elsewhere the signal is sent as asked', () => {
    const proc = child();
    endPtyChild(proc, 'SIGHUP', 'darwin');
    expect(proc.calls).toEqual(['kill SIGHUP']);
  });
  test('here: a hang-up ends a real shell and the silent command in it', async () => {
    const pty = bunSpawnPty('/bin/sh', ['-c', 'sleep 31; echo never'], { cols: 80, rows: 24 });
    await Bun.sleep(300);
    const ended = new Promise<boolean>((resolve) => { pty.onExit(() => resolve(true)); });
    pty.kill('SIGHUP');
    expect(await Promise.race([ended, Bun.sleep(5_000).then(() => false)])).toBe(true);
  }, 10_000);
});
