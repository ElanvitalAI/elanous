import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { alarmReadiness, scheduledSweep } from '../../../../graphs/loop-agents/guardian/nodes/host-readiness.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { acquireLockAsync } from '../../../storage/file-lock.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const hosts: HostFact[] = ['a', 'b', 'c', 'd'].map(host => ({ host, roles: ['gate'], paid: true, paidApproved: true,
  hq: false, health: 'healthy', priority: 1, ncpu: 8, note: null, source: 'ledger', preemptible: true }));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'READINESS-ROUND-ENDS-BEFORE-ITS-CUT', title: 'Loaded rounds report before the graph cuts them',
  async run(ctx) {
    // One real second represents 100 fleet seconds; lock, setup, answers and deadlines all use the same moving clock.
    const root = join(ctx.universeRoot, 'readiness'); mkdirSync(join(root, 'host-readiness'), { recursive: true });
    const base = loadReadinessPolicy();
    const policy = { ...base, sweep: { ...base.sweep, concurrency: 1, startWithinS: 0.75, endsWithinS: 0.95, probeTimeoutS: 1 } };
    const lock = await acquireLockAsync(join(root, 'host-readiness/sweep.lock'));
    const asked: string[] = []; const started = Date.now();
    const opts = { policy, began: started, done: null, tipEpoch: null, loadHosts: () => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); return hosts;
    }, writeRows: () => 1, ssh: async (host: string) => {
      asked.push(host); const t = Date.now(); await sleep(host === 'a' ? 50 + ctx.seed * 10 : 330 + ctx.seed * 20);
      const epoch = Math.floor(Date.now() / 1000);
      return { status: 0, stderr: '', startMs: t, endMs: Date.now(), stdout: `os=Linux\narch=aarch64\nbun=1.3.4\nnode=v26.0.0\ngit=git version 2.43.0\ntailnet=ok\nrepo=/work\nmodules=/work\nnative=ok\ndisk_free_kb=209715200\nmem_total_kb=33554432\nepoch=${epoch}\nhead_epoch=${epoch}` };
    } };
    setTimeout(() => lock.release(), 400);
    const first = await scheduledSweep(root, 0, undefined, opts);
    const elapsed = Date.now() - started;
    const file = join(root, 'host-readiness/last.json');
    const report = JSON.parse(readFileSync(file, 'utf8'));
    const left: string[] = report.left ?? [];
    const firstAsked = [...asked]; asked.length = 0;
    // The report must be visible while a later step is still blocked.
    let release!: () => void; const hold = new Promise<void>(r => { release = r; });
    let entered!: () => void; const after = new Promise<void>(r => { entered = r; });
    const second = scheduledSweep(root, 0, undefined, { ...opts, began: Date.now(), loadHosts: () => hosts,
      afterReport: async () => { entered(); await hold; } });
    await after;
    const during = JSON.parse(readFileSync(file, 'utf8')); const secondAsked = [...asked]; release(); await second;
    const held = await acquireLockAsync(join(root, 'host-readiness/sweep.lock'));
    const before = readFileSync(file, 'utf8');
    const blocked = await scheduledSweep(root, 0, undefined, { ...opts, began: Date.now() - 740, loadHosts: () => hosts });
    held.release();
    const unchanged = readFileSync(file, 'utf8') === before;
    asked.length = 0;
    await scheduledSweep(root, 0, undefined, { ...opts, began: Date.now(), loadHosts: () => hosts });
    const thirdAsked = [...asked];
    const alarmRoot = join(ctx.universeRoot, 'alarm');
    const at = Date.now(); alarmReadiness(alarmRoot, base, at);
    const age = Math.min(...[...base.lifecycle!.values()].map(x => x.verdictMaxAgeS), ...base.capabilityAge!.values(), base.office!.maxAgeS) * 500;
    alarmReadiness(alarmRoot, base, at + age + 1); alarmReadiness(alarmRoot, base, at + age + 2);
    const alarms = readFileSync(join(alarmRoot, base.sweep.alarmFile!), 'utf8').trim().split('\n');
    const obs = { seed: ctx.seed, scale: 100, lockSeconds: 40, setupSeconds: 20, elapsedSeconds: elapsed / 10,
      first, read: firstAsked, left, secondAsked, thirdAsked, blocked, unchanged, reportDuringLaterStep: during.at, alarms: alarms.length };
    ctx.recorder.event('readiness.rounds', obs);
    return elapsed < 1300 && report.results.length > 0 && left.length > 0 && secondAsked[0] === left[0] &&
      blocked.outcome === 'error' && unchanged && thirdAsked[0] === (during.left?.[0] ?? thirdAsked[0]) && alarms.length === 1
      ? { ok: true } : simWorldFailure(JSON.stringify(obs), 'readiness clock, report, recovery or alarm');
  },
}];
