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
      const count = Number(output.match(/\b(\d+) pass\b/)?.[1] ?? 0);
      return { ok: child.exitCode === 0 && count >= passes && /\b0 fail\b/.test(output), exitCode: child.exitCode, output: output.slice(-2000) };
    };
    const cell = run('apps/pwa/src/components/cells/new-shell-takes-keys.test.tsx', 7);
    const xterm = run('apps/pwa/src/components/terminal/XtermView.test.tsx', 67);
    const shipped = run('apps/pwa/src/components/cells/new-shell-shipped-entry.test.tsx', 2);
    ctx.recorder.event('terminal-focus-check', { cell: cell.ok, xterm: xterm.ok, shipped: shipped.ok, cellExit: cell.exitCode, xtermExit: xterm.exitCode, shippedExit: shipped.exitCode });
    if (!cell.ok || !xterm.ok || !shipped.ok) return { ok: false, diff: `cell: ${cell.output}\nxterm: ${xterm.output}\nshipped: ${shipped.output}`, reason: 'terminal focus regression test failed' };
    return { ok: true };
  },
}];
