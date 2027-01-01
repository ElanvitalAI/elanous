import { join } from 'node:path';
import { type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SITE-PASSWORD-CHANGED-IN-THE-APP-1-REST-OPEN',
  title: 'Pending password change survives a process restart',
  async run(ctx) {
    const fixture = join(import.meta.dir, 'fixtures/password-restart.ts');
    for (const phase of ['write', 'read']) {
      const child = Bun.spawnSync([process.execPath, fixture, ctx.universeRoot, phase], { stdout: 'pipe', stderr: 'pipe' });
      if (child.exitCode !== 0) return { ok: false, diff: `Process ${phase} failed: ${child.stderr.toString()}` };
    }
    ctx.recorder.event('password-restart', { separateProcesses: true, unanswered: true });
    return { ok: true };
  },
}];
