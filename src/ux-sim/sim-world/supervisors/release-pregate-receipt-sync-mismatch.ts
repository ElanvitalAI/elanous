import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const toolsDir = resolve(import.meta.dir, '../../../../seat-state/RES/tools');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUP-RELEASE-PREGATE-RECEIPT-SYNC-MISMATCH',
  title: 'A release cut earns GREEN after the worker runs stages and the controller persists its receipt',
  async run(ctx) {
    // Real controller, worker and Git refs. SSH, SCP and the installed gate tools are synthetic.
    const probe = spawnSync('python3', ['-B', '-m', 'unittest', 'discover', '-s', toolsDir, '-p', 'test_release_pregate.py'], {
      encoding: 'utf8',
      timeout: 30_000,
    });
    if (probe.status !== 0) {
      return { ok: false, reason: 'release-pregate-failed', diff: probe.stderr || String(probe.error ?? probe.signal ?? probe.status) };
    }
    const result = JSON.parse(probe.stdout.trim()) as {
      exit: number; status: string; stages: string[]; lane: string; head: string; host: string;
    };
    if (result.exit !== 0 || result.status !== 'GREEN' || result.stages.length === 0
      || result.lane !== `PREGATE-RELEASE/${result.head}-${result.host}`) {
      return { ok: false, reason: 'release-pregate-done-when', diff: probe.stdout };
    }
    ctx.recorder.event('sup:release-pregate-receipt-sync', result);
    return { ok: true };
  },
}];
