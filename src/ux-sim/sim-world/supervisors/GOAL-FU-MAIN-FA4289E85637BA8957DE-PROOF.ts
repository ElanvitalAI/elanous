import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { hostObservation, liveHostHealthTick, loadHostObservationPolicy, recordHostObservations } from '../../../kit/host-liveness/observations.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Process lifecycle (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd):
// n/a; this scene exercises host-liveness ledger/mail handoff in ctx.universeRoot and runs the pinned bun test.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-FA4289E85637BA8957DE-PROOF',
  title: 'Host failure observations spaced by probeTimeoutSec reach HEAL and recur cleanly',
  async run(ctx) {
    const root = ctx.universeRoot;
    const ledgerPath = join(root, 'world.jsonl');
    const policy = loadHostObservationPolicy();
    const now = new Date('2026-12-24T12:00:00.000Z');
    const spacedHost = `synthetic-spaced-${ctx.seed}`;
    const burstHost = `synthetic-burst-${ctx.seed}`;

    for (const name of [spacedHost, burstHost]) {
      const added = writeHost(
        { op: 'add', host: name, by: 'GUARDIAN', reason: 'Synthetic fixture', addTags: ['role:test'], health: 'ready' },
        { ledgerPath, now },
      );
      if (added.result !== 'applied') return simWorldFailure(`Could not seed ${name}`);
    }

    const sshFail = (host: string, at: Date) => hostObservation({
      host, signal: 'ssh', ok: false, source: 'sim:transport', by: 'GUARDIAN',
      at: at.toISOString(), detail: 'class=ssh-refused',
    });

    // 1. Observations spaced by < probeTimeoutSec (1s) collapse into one moment and must not down the host.
    recordHostObservations(
      Array.from({ length: policy.downAfterConsecutiveFail }, (_, i) =>
        sshFail(burstHost, new Date(now.getTime() - (policy.downAfterConsecutiveFail - i) * 1000))),
      ledgerPath,
    );
    // 2. Observations spaced by probeTimeoutSec * 1000 count as separate failures and transition to down → HEAL.
    recordHostObservations(
      Array.from({ length: policy.downAfterConsecutiveFail }, (_, i) =>
        sshFail(spacedHost, new Date(now.getTime() - (policy.downAfterConsecutiveFail - i) * policy.probeTimeoutSec * 1000))),
      ledgerPath,
    );

    const first = liveHostHealthTick(now, {
      ledgerPath, stateRoot: root, leases: [],
      probe: name => (name === spacedHost ? [sshFail(spacedHost, now)] : []),
    });
    const rowsAfterFirst = failures(root);
    const row = rowsAfterFirst.find(r => r.ref === spacedHost);
    const store = openMsgStore(join(root, 'msg', 'messages.db'));
    let healMails = 0;
    let recoveryMails = 0;
    try {
      healMails = store.list('HEAL').length;
      recoveryMails = store.list('RECOVERY').length;
    } finally {
      store.close();
    }

    // 3. Recovery + a second outage separated past probeTimeoutSec increments recurrence count to 2.
    const next = new Date(now.getTime() + (policy.downAfterConsecutiveFail + 1) * policy.probeTimeoutSec * 1000);
    const restored = writeHost(
      { op: 'set', host: spacedHost, by: 'GUARDIAN', reason: 'Synthetic recovery', health: 'ready' },
      { ledgerPath, now },
    );
    recordHostObservations(
      Array.from({ length: policy.downAfterConsecutiveFail }, (_, i) =>
        sshFail(spacedHost, new Date(next.getTime() - i * policy.probeTimeoutSec * 1000))),
      ledgerPath,
    );
    const again = liveHostHealthTick(next, { ledgerPath, stateRoot: root, leases: [], probe: () => [] });
    const rowsAfterSecond = failures(root);
    const rowAfterSecond = rowsAfterSecond.find(r => r.id === row?.id);

    const checks: Record<string, boolean> = {
      burstHeld: !first.applied.some(t => t.host === burstHost && t.to === 'down'),
      spacedDown: first.applied.some(t => t.host === spacedHost && t.to === 'down'),
      classified: first.downAging?.some(d => d.host === spacedHost && d.class === 'ssh-refused') === true,
      handedOffToHeal: rowsAfterFirst.length === 1 && row?.owner === 'HEAL' && row?.status === 'routed' && row?.count === 1,
      mailCounts: healMails === 1 && recoveryMails === 0,
      restored: restored.result === 'applied',
      recurred: again.applied.some(t => t.host === spacedHost && t.to === 'down') && rowAfterSecond?.count === 2,
    };

    ctx.recorder.event('fu-main-fa4289e85637ba8957de-checks', { checks, rowAfterSecond });
    const failedChecks = Object.keys(checks).filter(k => !checks[k]);
    if (failedChecks.length > 0) {
      return simWorldFailure(`Checks failed: ${failedChecks.join(', ')}`);
    }

    // 4. Exercise the pinned regression test from #55571 so reverting the repair fails this scene.
    const testRun = spawnSync(
      process.execPath,
      ['test', 'src/ux-sim/sim-world/supervisors/GOAL-IMMUNE-HOST-FAILURE-TO-HEAL-PROOF.test.ts', '-t', 'synthetic host failure reaches HEAL through the live health tick'],
      {
        cwd: resolve(import.meta.dir, '../../../..'),
        encoding: 'utf8',
        timeout: 120_000,
        env: { ...process.env, TMPDIR: ctx.universeRoot },
      },
    );
    const output = `${testRun.stdout ?? ''}\n${testRun.stderr ?? ''}`;
    ctx.recorder.event('pinned-regression', { status: testRun.status, signal: testRun.signal, output: output.slice(-2000) });
    if (testRun.status !== 0 || testRun.error || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure('Pinned GOAL-IMMUNE-HOST-FAILURE-TO-HEAL-PROOF.test.ts failed', output.slice(-1500));
    }
    return { ok: true };
  },
}];
