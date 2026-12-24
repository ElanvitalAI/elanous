import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-LAUNCH-GIT-OUTPUT-LIMIT',
  title: 'Repair bundle launch with large git output and safe overflow diagnosis',
  async run(ctx) {
    const r = spawnSync(process.execPath, ['test', 'src/worker/spot-repair-git-output-limit.test.ts'], {
      cwd: process.cwd(), encoding: 'utf8', timeout: 120_000, maxBuffer: 1024 * 1024,
    });
    ctx.recorder.event('repair.git-output-limit', { status: r.status, signal: r.signal });
    return r.status === 0 ? { ok: true } : simWorldFailure(`focused scene failed (status=${r.status}, signal=${r.signal})`, 'repair output scene failed');
  },
}];
