import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dispatchLaneRoom, dispatchOnce, fileDeskStore, finish, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { admitLaneLaunch, loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { readTriggerDecl } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-DESK-UNDERFILL-1209',
  title: 'Gate desk sustained pregate refill',
  async run(ctx) {
    const fail = (reason: string, detail: unknown) => ({ ok: false as const, reason, diff: JSON.stringify(detail) });
    const decl = readTriggerDecl('graphs/triggers/gate-desk.yaml', repo);
    const policy = loadRunTimeoutPolicy();
    const holders = Array.from({ length: policy.hqMax }, (_, i) => ({ graphId: `think-${i}`, live: true, lane: 'think' as const }));
    if (decl.lane !== 'reflex' || decl.condition?.maxWaitMin !== 1 || decl.condition?.onMaxWait !== 'fire' ||
        policy.reserve?.graphs.includes('gate-desk') || !policy.reflex || !admitLaneLaunch(policy, 'gate-desk', 'reflex', holders).ok)
      return fail('desk reflex cadence or admission', { decl, policy });
    const kinds = parseJobKinds(readFileSync(join(repo, 'graphs/policies/job-kinds.yaml'), 'utf8'));
    let now = Date.UTC(2026, 11, 9);
    const store = fileDeskStore(join(ctx.universeRoot, `desk-${ctx.engine}`), () => now);
    for (let i = 0; i < 36; i++) {
      const job = submit(store, kinds, { kind: 'pregate-light', by: 'TC', params: { pr: String(i + 1), head: 'a'.repeat(40) } }, now).job;
      if (i < 6) store.write({ ...job, status: 'running', host: 'sim-host', startedAt: new Date(now).toISOString() });
    }
    const loaded = dispatchLaneRoom('pregate', [{ host: 'sim-host', free: 0, slotCap: 8 }], store.list().filter(j => j.status === 'running'), kinds);
    if (loaded.total !== 0) return fail('loaded host must close', loaded.total);
    const samples: number[] = [];
    for (let minute = 0; minute <= 10; minute++) {
      // 16 effective cores minus base load 4 and one core per running job. The measured room already includes these jobs.
      const running = store.list().filter(j => j.status === 'running');
      const measured = Math.max(0, 12 - running.length);
      const report = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'sim-runner', alive: () => true, kill: () => {}, launch: () => 1234,
        room: () => [{ host: 'sim-host', free: measured, slotCap: 8 }] });
      const after = store.list().filter(j => j.status === 'running');
      const queued = store.list().filter(j => j.status === 'queued').length;
      samples.push(after.length);
      if (queued > 8 && after.length < 8) return fail('underfilled while queue exceeds eight', { minute, samples, queued, report });
      if (minute < 10) {
        const job = after[0];
        if (!job) return fail('nothing running', samples);
        finish(store, job.key, job.attempt, { rc: 0 }, now + 30_000);
        now += 60_000;
      }
    }
    ctx.recorder.event('desk.samples', { samples });
    return { ok: true };
  },
}];
