import { describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withCtrlCForChildren } from './bun-native-pty.js';

function fake(off: boolean) {
  const seen: string[] = [];
  return { seen, isOff: () => off, set: (v: boolean) => { off = v; seen.push(v ? 'off' : 'on'); }, start: () => { seen.push(`start ${off ? 'off' : 'on'}`); return 7; } };
}

describe('Ctrl+C reaches the program in a Windows terminal', () => {
  test('it is on while the shell starts, and the service gets back what it had', () => {
    const detached = fake(true);
    expect(withCtrlCForChildren(detached.start, detached)).toBe(7);
    expect(detached.seen).toEqual(['on', 'start on', 'off']);
    const own = fake(false);
    withCtrlCForChildren(own.start, own);
    expect(own.seen).toEqual(['start on']);
  });

  test('a shell that does not start still gives the service its setting back', () => {
    const detached = fake(true);
    expect(() => withCtrlCForChildren(() => { throw new Error('no such shell'); }, detached)).toThrow('no such shell');
    expect(detached.isOff()).toBe(true);
  });

  test('when Windows cannot be asked, the terminal opens as before', () => {
    const none = () => { throw new Error('no such function'); };
    expect(withCtrlCForChildren(() => 7, { isOff: none, set: none })).toBe(7);
    expect(withCtrlCForChildren(() => 7, { isOff: () => true, set: none })).toBe(7);
    expect(withCtrlCForChildren(() => 7, null)).toBe(7);
  });

  // The real thing: a detached parent, as the desktop app starts the service, opens a terminal and presses Ctrl+C in it.
  test.skipIf(process.platform !== 'win32')('a detached service stops ping in PowerShell and in cmd, and all three live on', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ctrl-c-'));
    const out = join(dir, 'out.txt');
    const file = join(dir, 'service.ts');
    writeFileSync(file, `
      import { writeFileSync } from 'node:fs';
      import { bunSpawnPty, windowsCtrlC } from ${JSON.stringify(join(import.meta.dir, 'bun-native-pty.ts'))};
      const own = windowsCtrlC(); const said = [own.isOff()];
      for (const shell of ['powershell.exe', 'cmd.exe']) {
        let text = ''; const pty = bunSpawnPty(shell, []); pty.onData(d => { text += d; });
        const count = () => (text.match(/127\\.0\\.0\\.1:/g) ?? []).length;
        await Bun.sleep(4000); pty.write('ping -t 127.0.0.1\\r'); await Bun.sleep(4000);
        const running = count() > 0; pty.write('\\x03'); await Bun.sleep(1500); const then = count(); await Bun.sleep(3000);
        const stopped = count() === then; text = ''; pty.write('echo still-^here\\r'.replace('^', shell === 'cmd.exe' ? '^' : '')); await Bun.sleep(1500);
        said.push([shell, running, stopped, text.includes('still-here')]); pty.kill();
      }
      said.push(own.isOff());
      writeFileSync(${JSON.stringify(out)}, JSON.stringify(said)); process.exit(0);`);
    try {
      const service = spawn(process.execPath, [file], { detached: true, windowsHide: true, stdio: 'ignore' });
      await new Promise(done => service.once('exit', done));
      expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual([true, ['powershell.exe', true, true, true], ['cmd.exe', true, true, true], true]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);
});
