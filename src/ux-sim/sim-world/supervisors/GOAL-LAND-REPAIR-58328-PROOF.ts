import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { alarmReadiness, scheduledSweep, sweepStep } from '../../../../graphs/loop-agents/guardian/nodes/host-readiness.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { acquireLockAsync } from '../../../storage/file-lock.js';
import type { SimWorldScenario } from '../types.js';

// Wait briefly inside fake SSH so the sweep deadline cuts off remaining hosts deterministically.
const waitMs = (ms: number) => new Promise<void>(r => { setTimeout(r, ms); }); // source: #58328

const mkHosts = (): HostFact[] => ['a', 'b', 'c'].map(host => ({
  host,
  roles: ['gate'],
  paid: true,
  paidApproved: true,
  hq: false,
  health: 'healthy',
  priority: 1,
  ncpu: 8,
  note: null,
  source: 'ledger',
  preemptible: true,
}));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58328-PROOF',
  title: 'Host-readiness sweeps report early, honor deadlines/locks, prioritize left hosts, and alarm once per baseline',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'readiness');
    mkdirSync(join(root, 'host-readiness'), { recursive: true });
    const base = loadReadinessPolicy();
    // source: #58328
    const policy = { ...base, sweep: { ...base.sweep, concurrency: 1, startWithinS: 0.35, endsWithinS: 0.45, probeTimeoutS: 1 } };
    const hosts = mkHosts();
    const asked: string[] = [];

    const makeSsh = (delayFor: (host: string) => number) => async (host: string) => {
      asked.push(host);
      const t = Date.now();
      const d = delayFor(host);
      if (d > 0) await waitMs(d);
      const epoch = Math.floor(Date.now() / 1000);
      return {
        status: 0,
        stderr: '',
        startMs: t,
        endMs: Date.now(),
        stdout: `os=Linux\narch=aarch64\nbun=1.3.4\nnode=v26.0.0\ngit=git version 2.43.0\ntailnet=ok\nrepo=/work\nmodules=/work\nnative=ok\ndisk_free_kb=209715200\nmem_total_kb=33554432\nepoch=${epoch}\nhead_epoch=${epoch}`,
      };
    };

    // 1. Expired deadline before start returns error without probing.
    const expired = await scheduledSweep(root, 0, undefined, {
      policy,
      // source: #58328
      began: Date.now() - 1000,
      hosts,
      writeRows: () => 1,
      ssh: makeSsh(() => 0),
    });
    assert.equal(expired.outcome, 'error');
    assert.equal(asked.length, 0);

    // 2. Early report is written before afterReport finishes, and unstarted hosts go into `left` and run first next round.
    let reportDuringAfter: { results: unknown[]; left?: string[] } | null = null;
    const file = join(root, 'host-readiness/last.json');
    const first = await scheduledSweep(root, 0, undefined, {
      policy,
      began: Date.now(),
      loadHosts: () => hosts,
      writeRows: rows => rows.length,
      // source: #58328
      ssh: makeSsh(h => (h === 'a' ? 20 : 400)),
      afterReport: async () => {
        reportDuringAfter = JSON.parse(readFileSync(file, 'utf8'));
      },
    });
    assert.ok(reportDuringAfter !== null, 'last.json must be written before afterReport');
    assert.ok((reportDuringAfter as { results: unknown[] }).results.length > 0);
    const left = (reportDuringAfter as { left?: string[] }).left ?? [];
    assert.ok(left.length > 0, `expected leftover hosts, got ${JSON.stringify(first)}`);

    // 3. Held lock past startWithinS returns error and preserves last.json.
    const beforeLock = readFileSync(file, 'utf8');
    const held = await acquireLockAsync(join(root, 'host-readiness/sweep.lock'));
    // source: #58328
    const blocked = await scheduledSweep(root, 0, undefined, {
      policy,
      // source: #58328
      began: Date.now() - 320,
      loadHosts: () => hosts,
      writeRows: rows => rows.length,
      ssh: makeSsh(() => 0),
    });
    held.release();
    assert.equal(blocked.outcome, 'error');
    assert.equal(readFileSync(file, 'utf8'), beforeLock);

    // 4. Next sweep prioritizes the first leftover host.
    asked.length = 0;
    const fast = await sweepStep(root, {
      policy,
      hosts,
      writeRows: rows => rows.length,
      ssh: makeSsh(() => 0),
    });
    assert.equal(fast.outcome, 'ok');
    assert.equal(asked[0], left[0]);

    // 5. alarmReadiness emits one alarm per baseline when overdue.
    const alarmRoot = join(ctx.universeRoot, 'alarm');
    const at = Date.now();
    alarmReadiness(alarmRoot, base, at);
    // source: #58328
    const age = Math.min(...[...base.lifecycle!.values()].map(x => x.verdictMaxAgeS), ...base.capabilityAge!.values(), base.office!.maxAgeS) * 500;
    alarmReadiness(alarmRoot, base, at + age + 1);
    alarmReadiness(alarmRoot, base, at + age + 2);
    const alarms = readFileSync(join(alarmRoot, base.sweep.alarmFile!), 'utf8').trim().split('\n');
    assert.equal(alarms.length, 1);

    ctx.recorder.event('goal-land-repair-58328-proof', {
      expiredOutcome: expired.outcome,
      leftCount: left.length,
      nextFirst: asked[0],
      blockedOutcome: blocked.outcome,
      alarms: alarms.length,
    });
    return { ok: true };
  },
}];
