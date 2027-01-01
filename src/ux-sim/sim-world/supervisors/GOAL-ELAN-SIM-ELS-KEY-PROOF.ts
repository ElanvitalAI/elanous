// Exercise the actual attach app and simulation door in an isolated test universe.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ELAN-SIM-ELS-KEY-PROOF',
  title: 'The selected tab opens its simulation and remote titles never receive keys',
  async run(ctx) {
    const tmp = join(ctx.universeRoot, 'tmp');
    mkdirSync(tmp, { recursive: true });
    const child = Bun.spawn([process.execPath, 'test', 'src/els/right-panel-attach.test.ts'], {
      cwd: root, env: { ...process.env, TMPDIR: tmp }, stdout: 'pipe', stderr: 'pipe',
    });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    const output = `${out}\n${err}`;
    const cases = [
      'app: ctrl+b I targets the selected seat and never sends input to the pane',
      'app: ctrl+b I targets the real sim door and runs the selected Elan scene',
      'app: remote tab without a seat resolves its title and never sends keys',
      'app: remote tab with no matching scene shows a notice without sending keys',
    ];
    const missing = cases.filter(name => !output.includes(`(pass) ${name}`));
    if (code !== 0 || missing.length) return { ok: false, reason: `ELS proof failed (exit ${code}; missing: ${missing.join(', ')})`, diff: output };
    ctx.recorder.step('selected-seat-and-engine');
    ctx.recorder.event('els.sim.selected-and-engine', { tests: cases.slice(0, 2), exitCode: code });
    ctx.recorder.step('remote-title-and-no-keys');
    ctx.recorder.event('els.sim.remote-title', { tests: cases.slice(2), exitCode: code });
    return { ok: true };
  },
}];
