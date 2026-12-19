import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installWindowsChildHide } from '../../../platform/windows-child-hide.js';
import type { SimWorldScenario } from '../types.js';

type Start = { cmd?: string[]; windowsHide?: boolean; env?: Record<string, string | undefined>; detached?: boolean; stdio?: number[] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-DESKTOP-BLACK-CONSOLE-FLASH',
  title: 'Timer, apply-code and Open Codex children stay hidden on native Windows',
  async run() {
    const source = (path: string) => readFileSync(new URL('../../../../' + path, import.meta.url), 'utf8')
      .split('\n').map(line => line.trim()).find(line => line && !line.startsWith('#!') && !line.startsWith('//'));
    assert.equal(source('bin/elanous.mjs'), "(await import('../src/platform/windows-child-hide.ts')).installWindowsChildHide();");
    for (const path of ['main.ts', 'studio-mcp/entry.ts']) {
      const base = path.includes('/') ? '..' : '.';
      assert.equal(source('apps/desktop/src/' + path), `import '${base}/windows-child-hide-install.js';`);
    }
    const starts: Start[] = [];
    const failure = new Error('ENOENT');
    function record(command: string[] | Start, options: Start = {}) {
      const start = Array.isArray(command) ? options : command;
      starts.push(start);
      if (start.cmd?.[0] === 'missing') throw failure;
      return start;
    }
    const bun = { spawn: record, spawnSync: record };
    const childProcess = { spawn: (_file: string, options: Start = {}) => options };
    installWindowsChildHide({ platform: 'darwin', bun, childProcess });
    assert.equal(bun.spawn, record);
    const win = { platform: 'win32', bun, childProcess, env: {} } as const;
    installWindowsChildHide(win);
    const first = childProcess.spawn;
    installWindowsChildHide(win);
    assert.equal(childProcess.spawn, first);
    const explicit = Object.freeze({ windowsHide: false });
    assert.equal(childProcess.spawn('cmd').windowsHide, true);
    assert.equal(childProcess.spawn('cmd', explicit).windowsHide, false);

    // Model Bun's child_process lowering, including its implicit false.
    const spawn = (file: string, args: string[]) => bun.spawn({ cmd: [file, ...args], windowsHide: false });
    const execFileSync = (file: string, args: string[]) => bun.spawnSync({ cmd: [file, ...args], windowsHide: false });
    const exec = (command: string) => spawn('cmd.exe', ['/c', command]);
    const execSync = (command: string) => execFileSync('cmd.exe', ['/c', command]);
    spawn('git.exe', ['status', '--porcelain']);
    execFileSync('where.exe', ['codex']);
    exec('powershell.exe -NoProfile -Command Get-Date');
    execSync('where.exe git');
    bun.spawn(['codex.exe', '--version']);
    const stdio = [0, 1, 2];
    const args = ['cmd.exe', '/c', 'start', '', 'codex.exe'];
    const detached = bun.spawn(args, Object.freeze({ detached: true, stdio }));
    assert.equal(detached.detached, true);
    assert.equal(detached.stdio, stdio);
    assert.deepEqual(args, ['cmd.exe', '/c', 'start', '', 'codex.exe']);
    assert.throws(() => bun.spawnSync({ cmd: ['missing'] }), error => error === failure);
    assert.equal(starts.length, 7);
    for (const start of starts) assert.equal(start.windowsHide, true);

    const env = Object.freeze({ ELANOUS_CHILD_VISIBLE: '1', KEEP: '1' });
    const visible = bun.spawn(['cmd.exe'], { env, windowsHide: false });
    assert.equal(visible.windowsHide, false);
    assert.deepEqual(visible.env, { KEEP: '1' });
    assert.equal(env.ELANOUS_CHILD_VISIBLE, '1');
    return { ok: true };
  },
}];
