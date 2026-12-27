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
  // A real /bin/sh and sleep: Windows has neither, and its own ending is measured in the real app.
  test.skipIf(process.platform === 'win32')('here: a hang-up ends a real shell and the silent command in it', async () => {
    const pty = bunSpawnPty('/bin/sh', ['-c', 'sleep 31 & echo "command $!"; wait; echo never'], { cols: 80, rows: 24 });
    const ended = new Promise<boolean>((resolve) => { pty.onExit(() => resolve(true)); });
    let shown = '';
    pty.onData((data) => { shown += data; });
    const within = async (done: () => boolean) => {
      for (let i = 0; i < 100 && !done(); i++) await Bun.sleep(50);
      return done();
    };
    expect(await within(() => /command \d+\s/.test(shown))).toBe(true);
    const command = Number(shown.match(/command (\d+)/)![1]);
    // A process that ended but was not yet collected by its parent still has a number: `Z`.
    const runs = () => /^[^Z\s]/.test(Bun.spawnSync(['ps', '-o', 'stat=', '-p', String(command)]).stdout.toString().trim());
    try {
      expect(runs()).toBe(true);
      pty.kill('SIGHUP');
      expect(await Promise.race([ended, Bun.sleep(5_000).then(() => false)])).toBe(true);
      expect(await within(() => !runs())).toBe(true);
      expect(shown).not.toContain('never');
    } finally {
      if (runs()) process.kill(command, 'SIGKILL');
    }
  }, 20_000);
});
