// The real cell picker and xterm boot are exercised with fake UI / daemon boundaries.
import { resolve } from 'node:path';
import { sceneChildTestCommand, sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-NEW-SHELL-TAKES-KEYS',
  title: 'A picked shell takes keyboard focus',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const run = (file: string, passes: number) => {
      const child = Bun.spawnSync(sceneChildTestCommand([file]), { cwd: root, stdout: 'pipe', stderr: 'pipe', env: { ...sceneChildTestEnv(), TMPDIR: ctx.universeRoot } });
      const output = child.stdout.toString() + child.stderr.toString();
      return { ok: child.exitCode === 0 && output.includes(`${passes} pass`) && output.includes('0 fail'), exitCode: child.exitCode, output: output.slice(-2000) };
    };
    const cell = run('apps/pwa/src/components/cells/new-shell-takes-keys.test.tsx', 3);
    const xterm = run('apps/pwa/src/components/terminal/XtermView.test.tsx', 55);
    ctx.recorder.event('terminal-focus-check', { cell: cell.ok, xterm: xterm.ok, cellExit: cell.exitCode, xtermExit: xterm.exitCode });
    if (!cell.ok || !xterm.ok) return { ok: false, diff: `cell: ${cell.output}\nxterm: ${xterm.output}`, reason: 'terminal focus regression test failed' };
    return { ok: true };
  },
}];
