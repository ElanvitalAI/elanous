// FAIL-STRUCT-C2ED21EB82C4A86E7E65-1343 — Prevent repeated Host transport failure incidents for non-worker builder and downed worker hosts
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures, promoteRepeatFailures, recordFailure, requestHostHeal } from '../../../kit/failure-inbox/index.js';
import { hostObservation, liveHostHealthTick, loadHostObservationPolicy, recordHostObservations } from '../../../kit/host-liveness/observations.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-C2ED21EB82C4A86E7E65-1343',
    title: 'Prevent repeated Host transport failure incidents for non-worker builder and downed worker hosts',
    async run(ctx) {
      const policy = loadHostObservationPolicy();
      // Registry writes use the live clock. Keep the simulated ticks aligned with it,
      // leaving half a minute of headroom for the write and age rounding.
      const downAt = new Date();
      const agedAt = new Date(downAt.getTime() + (3274 * 60_000) - 30_000);
      const netUnreachable = (host: string, at: Date) => hostObservation({
        host,
        at: at.toISOString(),
        by: 'GUARDIAN',
        source: 'sim:transport',
        signal: 'ssh',
        ok: false,
        detail: 'class=net-unreachable alt=none',
      });

      // 1. Non-worker ephemeral builder VM down with net-unreachable for 3274m must not emit Host transport failure.
      const builderRoot = join(ctx.universeRoot, 'builder');
      mkdirSync(builderRoot, { recursive: true });
      const builderLedger = join(builderRoot, 'world.jsonl');
      const builder = `hq-golden-builder-sim-${ctx.seed}`;
      const addedBuilder = writeHost({
        op: 'add',
        host: builder,
        kind: 'vm',
        by: 'GUARDIAN',
        reason: 'synthetic builder fixture',
        addTags: ['cloud:gcp', `cloud-name:elanous-${builder}`],
        health: policy.readyHealth,
      }, { ledgerPath: builderLedger, now: downAt });
      if (addedBuilder.result !== 'applied') return simWorldFailure(JSON.stringify(addedBuilder));

      recordHostObservations(
        Array.from({ length: policy.downAfterConsecutiveFail }, (_, i) =>
          netUnreachable(builder, new Date(downAt.getTime() - (policy.downAfterConsecutiveFail - i) * policy.probeTimeoutSec * 1000))),
        builderLedger,
      );
      const builderTick = (at: Date) => liveHostHealthTick(at, {
        ledgerPath: builderLedger,
        stateRoot: builderRoot,
        leases: [],
        probe: host => [netUnreachable(host, at)],
      });
      const b0 = builderTick(downAt);
      builderTick(new Date(downAt.getTime() + (policy.silentDownRedMin + 1) * 60_000));
      const bAged = builderTick(agedAt);
      const builderRows = failures(builderRoot);
      const builderPromoted = promoteRepeatFailures(builderRoot, agedAt.getTime(), () => {});

      // 2. Even when a worker role IS present, net-unreachable across 3274m records once (count=1) without repeating.
      const workerRoot = join(ctx.universeRoot, 'worker');
      mkdirSync(workerRoot, { recursive: true });
      const workerLedger = join(workerRoot, 'world.jsonl');
      const worker = `sim-worker-net-unreachable-${ctx.seed}`;
      const addedWorker = writeHost({
        op: 'add',
        host: worker,
        by: 'GUARDIAN',
        reason: 'synthetic worker fixture',
        addTags: ['role:test'],
        health: policy.readyHealth,
      }, { ledgerPath: workerLedger, now: downAt });
      if (addedWorker.result !== 'applied') return simWorldFailure(JSON.stringify(addedWorker));

      recordHostObservations(
        Array.from({ length: policy.downAfterConsecutiveFail }, (_, i) =>
          netUnreachable(worker, new Date(downAt.getTime() - (policy.downAfterConsecutiveFail - i) * policy.probeTimeoutSec * 1000))),
        workerLedger,
      );
      const workerTick = (at: Date) => liveHostHealthTick(at, {
        ledgerPath: workerLedger,
        stateRoot: workerRoot,
        leases: [],
        probe: host => [netUnreachable(host, at)],
      });
      const w0 = workerTick(downAt);
      const inboxPath = join(workerRoot, 'failure-inbox.jsonl');
      const initialJournal = existsSync(inboxPath) ? readFileSync(inboxPath, 'utf8') : '';
      workerTick(new Date(downAt.getTime() + (policy.silentDownRedMin + 1) * 60_000));
      workerTick(new Date(downAt.getTime() + 120 * 60_000));
      const wAged = workerTick(agedAt);
      const finalJournal = existsSync(inboxPath) ? readFileSync(inboxPath, 'utf8') : '';
      const workerRows = failures(workerRoot);
      const workerPromoted = promoteRepeatFailures(workerRoot, agedAt.getTime(), () => {});

      // 3. A legacy open Host transport failure row (without transportDownAt) also does not increment on replay.
      const legacyRoot = join(ctx.universeRoot, 'legacy');
      mkdirSync(legacyRoot, { recursive: true });
      const legacyEvidence = JSON.stringify({
        host: worker,
        downSince: downAt.toISOString(),
        downMin: 3274,
        class: 'net-unreachable',
        alt: null,
        classAt: agedAt.toISOString(),
        owner: 'GUARDIAN',
        red: true,
      });
      const legacyId = recordFailure('Host transport failure', {
        kind: 'host',
        ref: worker,
        by: 'HOST-LIVENESS',
        evidence: legacyEvidence,
      }, legacyRoot, downAt.getTime() + 60_000);
      const replayedId = requestHostHeal(legacyRoot, agedAt.getTime(), worker, legacyEvidence, downAt.toISOString());
      const legacyRows = failures(legacyRoot);

      const store = openMsgStore(join(workerRoot, 'msg', 'messages.db'));
      try {
        const healMail = store.list('HEAL');
        const builderAgedRow = bAged.downAging?.find(d => d.host === builder);
        const workerAgedRow = wAged.downAging?.find(d => d.host === worker);
        const workerRow = workerRows[0];
        const checks = {
          builderDowned: b0.applied.some(t => t.host === builder && t.to === policy.downHealth),
          builderAged: builderAgedRow?.class === 'net-unreachable' && builderAgedRow.red === true && builderAgedRow.downMin === 3274 && builderAgedRow.owner === 'GUARDIAN',
          builderZeroInbox: builderRows.length === 0 && !existsSync(join(builderRoot, 'failure-inbox.jsonl')) && builderPromoted.length === 0,
          workerDowned: w0.applied.some(t => t.host === worker && t.to === policy.downHealth),
          workerAged: workerAgedRow?.class === 'net-unreachable' && workerAgedRow.red === true && workerAgedRow.downMin === 3274,
          workerSingleRow: workerRows.length === 1 && workerRow?.ref === worker && workerRow?.line === 'Host transport failure' && workerRow?.owner === 'HEAL' && workerRow?.status === 'routed' && workerRow?.count === 1,
          workerStable: initialJournal.length > 0 && finalJournal === initialJournal && healMail.length === 1 && workerPromoted.length === 0,
          legacyFenced: replayedId === legacyId && legacyRows.length === 1 && legacyRows[0]?.count === 1,
        };
        ctx.recorder.event('host-transport-regression', { checks, builderRows, workerRows, legacyRows });
        ctx.recorder.event('simkit.metric', { tasks: 3, completed: Object.values(checks).every(Boolean) ? 3 : 0, hints: 0 });
        const failed = Object.keys(checks).filter(k => !checks[k as keyof typeof checks]);
        return failed.length ? simWorldFailure('Host transport regression ' + failed.join(', ') + ' aged=' + JSON.stringify({ builderAgedRow, workerAgedRow }), failed.join(', ')) : { ok: true };
      } finally {
        store.close();
      }
    },
  },
];
