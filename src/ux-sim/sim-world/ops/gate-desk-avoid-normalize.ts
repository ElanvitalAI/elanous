// GATE-DESK-PLATFORM-AWARE-DISPATCH-1 — avoid_hosts key normalization preserves avoid-hosts behavior
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, jobAvoidNow, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GATE-DESK-AVOID-NORMALIZE',
    title: 'avoid_hosts key normalization preserves avoid-hosts behavior',
    async run(ctx) {
      const t = Date.UTC(2026, 11, 16);
      const kinds = loadJobKinds();
      const hosts = ['sim-a', 'sim-b'] as const;

      // 1. Job creation reads and writes avoid_hosts exclusively (no params.avoid key)
      const avoidStore = fileDeskStore(mkdtempSync(join(ctx.universeRoot, 'avoid-')));
      const created = submit(avoidStore, kinds, {
        kind: 'pregate-light',
        by: 'SIM',
        params: { pr: '101', head: 'a'.repeat(40), avoid_hosts: 'sim-a' },
      }, t).job;
      const avoidNow = jobAvoidNow(created, kinds.desk, t + 1);
      const creationCheck = {
        avoidHosts: created.params.avoid_hosts,
        hasParamsAvoid: 'avoid' in created.params,
        avoidNowSet: [...avoidNow.avoid],
      };
      ctx.recorder.event('E1:creation-avoid-hosts', creationCheck);
      if (creationCheck.avoidHosts !== 'sim-a' || creationCheck.hasParamsAvoid || JSON.stringify(creationCheck.avoidNowSet) !== JSON.stringify(['sim-a'])) {
        return simWorldFailure('creation did not normalize to avoid_hosts', JSON.stringify(creationCheck));
      }

      // Legacy input must pass through the shipped submit entry and affect dispatch.
      const legacyStore = fileDeskStore(mkdtempSync(join(ctx.universeRoot, 'legacy-')));
      const legacy = submit(legacyStore, kinds, {
        kind: 'pregate-light', by: 'SIM',
        params: { pr: '104', head: 'd'.repeat(40), avoid: 'sim-a' },
      }, t).job;
      const legacyQueued = legacyStore.read(legacy.key)!;
      const legacyStored = {
        status: legacyQueued.status,
        avoidHosts: legacyQueued.params.avoid_hosts ?? null,
        hasAvoid: 'avoid' in legacyQueued.params,
        avoidNow: [...jobAvoidNow(legacyQueued, kinds.desk, t + 1).avoid],
      };
      ctx.recorder.event('E1:legacy-queued', legacyStored);
      if (legacyStored.status !== 'queued' || legacyStored.avoidHosts !== 'sim-a' || legacyStored.hasAvoid
        || JSON.stringify(legacyStored.avoidNow) !== JSON.stringify(['sim-a'])) {
        return simWorldFailure(`expected legacy queued avoid_hosts=sim-a, no avoid, avoidNow=[sim-a]; observed ${JSON.stringify(legacyStored)}`);
      }
      const legacyDispatch = dispatchOnce(legacyStore, kinds, {
        nowMs: t + 1000, runnerHost: 'sim-runner', alive: () => true, kill: () => {},
        launch: () => 6, room: () => [{ host: 'sim-a', free: 1 }, { host: 'sim-b', free: 1 }],
        registryHosts: () => new Set(hosts),
      });
      const legacyObserved = { avoidHosts: legacy.params.avoid_hosts, hasAvoid: 'avoid' in legacy.params, host: legacyDispatch.launched[0]?.host };
      ctx.recorder.event('E1:legacy-avoid-normalized', legacyObserved);
      if (legacyObserved.avoidHosts !== 'sim-a' || legacyObserved.hasAvoid || legacyObserved.host !== 'sim-b') {
        return simWorldFailure(`expected legacy avoid_hosts=sim-a, no avoid, dispatched sim-b; observed ${JSON.stringify(legacyObserved)}`);
      }

      // Both keys must be merged, deduplicated and stored before dispatch reads them.
      const mixedStore = fileDeskStore(mkdtempSync(join(ctx.universeRoot, 'mixed-')));
      const mixed = submit(mixedStore, kinds, {
        kind: 'pregate-light', by: 'SIM',
        params: { pr: '105', head: 'e'.repeat(40), avoid: 'sim-a,sim-b', avoid_hosts: 'sim-b,sim-c' },
      }, t).job;
      const mixedQueued = mixedStore.read(mixed.key)!;
      const mixedStored = {
        status: mixedQueued.status,
        avoidHosts: mixedQueued.params.avoid_hosts ?? null,
        hasAvoid: 'avoid' in mixedQueued.params,
        avoidNow: [...jobAvoidNow(mixedQueued, kinds.desk, t + 1).avoid],
      };
      ctx.recorder.event('E1:mixed-queued', mixedStored);
      if (mixedStored.status !== 'queued' || mixedStored.avoidHosts !== 'sim-b,sim-c,sim-a' || mixedStored.hasAvoid
        || JSON.stringify(mixedStored.avoidNow) !== JSON.stringify(['sim-b', 'sim-c', 'sim-a'])) {
        return simWorldFailure(`expected mixed queued avoid_hosts=sim-b,sim-c,sim-a, no avoid, avoidNow=[sim-b,sim-c,sim-a]; observed ${JSON.stringify(mixedStored)}`);
      }
      const mixedDispatch = dispatchOnce(mixedStore, kinds, {
        nowMs: t + 1000, runnerHost: 'sim-runner', alive: () => true, kill: () => {},
        launch: () => 7, room: () => [{ host: 'sim-a', free: 1 }, { host: 'sim-b', free: 1 }, { host: 'sim-c', free: 1 }, { host: 'sim-d', free: 1 }],
        registryHosts: () => new Set(['sim-a', 'sim-b', 'sim-c', 'sim-d']),
      });
      if (mixedDispatch.launched[0]?.host !== 'sim-d') {
        return simWorldFailure(`expected mixed dispatch host=sim-d; observed ${JSON.stringify(mixedDispatch.launched)}`);
      }

      // Repeating the same normalized request must reuse one job without duplicating avoid_hosts.
      const repeatStore = fileDeskStore(mkdtempSync(join(ctx.universeRoot, 'repeat-')));
      const repeatInput = {
        kind: 'pregate-light', by: 'SIM',
        params: { pr: '106', head: 'f'.repeat(40), avoid: 'sim-a' },
      } as const;
      const firstRepeat = submit(repeatStore, kinds, repeatInput, t).job;
      const secondRepeat = submit(repeatStore, kinds, repeatInput, t + 1);
      const repeatCheck = {
        reused: secondRepeat.reused,
        sameKey: secondRepeat.job.key === firstRepeat.key,
        avoidHosts: secondRepeat.job.params.avoid_hosts,
        hasAvoid: 'avoid' in secondRepeat.job.params,
      };
      ctx.recorder.event('E1:repeated-legacy-request', repeatCheck);
      if (!repeatCheck.reused || !repeatCheck.sameKey || repeatCheck.avoidHosts !== 'sim-a' || repeatCheck.hasAvoid) {
        return simWorldFailure(`repeated legacy request was not one normalized job; observed ${JSON.stringify(repeatCheck)}`);
      }

      // 2. Avoided room only -> queued + avoid-only-room; non-avoided room -> launched on sim-b
      const onlyAvoided = dispatchOnce(avoidStore, kinds, {
        nowMs: t + 1000,
        runnerHost: 'sim-runner',
        alive: () => true,
        kill: () => {},
        launch: () => 1,
        room: () => [{ host: 'sim-a', free: 1 }],
        registryHosts: () => new Set(hosts),
      });
      const queuedAfterAvoid = avoidStore.read(created.key);
      const launchedOther = dispatchOnce(avoidStore, kinds, {
        nowMs: t + 2000,
        runnerHost: 'sim-runner',
        alive: () => true,
        kill: () => {},
        launch: () => 2,
        room: () => [{ host: 'sim-a', free: 1 }, { host: 'sim-b', free: 1 }],
        registryHosts: () => new Set(hosts),
      });
      const dispatchCheck = {
        onlyAvoidedLaunched: onlyAvoided.launched.length,
        onlyAvoidedStatus: queuedAfterAvoid?.status,
        avoidOnlyRoom: onlyAvoided.avoidOnlyRoom?.[0]?.why.startsWith('avoid-only-room') ?? false,
        launchedHost: launchedOther.launched[0]?.host,
      };
      ctx.recorder.event('E1:dispatch-avoid-hosts', dispatchCheck);
      if (
        dispatchCheck.onlyAvoidedLaunched !== 0
        || dispatchCheck.onlyAvoidedStatus !== 'queued'
        || !dispatchCheck.avoidOnlyRoom
        || dispatchCheck.launchedHost !== 'sim-b'
      ) {
        return simWorldFailure('dispatch did not honor avoid_hosts', JSON.stringify(dispatchCheck));
      }

      // 3. Control: job without avoid_hosts runs on any eligible host (sim-a)
      const controlStore = fileDeskStore(mkdtempSync(join(ctx.universeRoot, 'control-')));
      const plain = submit(controlStore, kinds, {
        kind: 'pregate-light',
        by: 'SIM',
        params: { pr: '102', head: 'b'.repeat(40) },
      }, t).job;
      const plainDispatch = dispatchOnce(controlStore, kinds, {
        nowMs: t + 1000,
        runnerHost: 'sim-runner',
        alive: () => true,
        kill: () => {},
        launch: () => 3,
        room: () => [{ host: 'sim-a', free: 1 }],
        registryHosts: () => new Set(hosts),
      });
      if ('avoid' in plain.params || plainDispatch.launched[0]?.host !== 'sim-a') {
        return simWorldFailure('control job without avoid_hosts failed', JSON.stringify({ params: plain.params, launched: plainDispatch.launched }));
      }

      // 4. Infra failure requeue writes avoid_hosts exclusively (no params.avoid) and avoids failed host on retry
      const retryStore = fileDeskStore(mkdtempSync(join(ctx.universeRoot, 'retry-')));
      const retryJob = submit(retryStore, kinds, {
        kind: 'pregate-light',
        by: 'SIM',
        params: { pr: '103', head: 'c'.repeat(40) },
      }, t).job;
      dispatchOnce(retryStore, kinds, {
        nowMs: t + 1000,
        runnerHost: 'sim-runner',
        alive: () => true,
        kill: () => {},
        launch: () => 4,
        room: () => [{ host: 'sim-a', free: 1 }],
        registryHosts: () => new Set(hosts),
      });
      const running = retryStore.read(retryJob.key)!;
      retryStore.write({
        ...running,
        status: 'failed',
        endedAt: new Date(t + 2000).toISOString(),
        result: { rc: 124, why: 'infra connection reset' },
      });
      const requeuePass = dispatchOnce(retryStore, kinds, {
        nowMs: t + 3000,
        runnerHost: 'sim-runner',
        alive: () => true,
        kill: () => {},
        launch: () => 5,
        room: () => [{ host: 'sim-a', free: 1 }, { host: 'sim-b', free: 1 }],
        registryHosts: () => new Set(hosts),
      });
      const afterRequeue = retryStore.read(retryJob.key)!;
      const retryCheck = {
        requeuedAvoid: requeuePass.infraRequeued?.[0]?.avoid,
        storedAvoidHosts: afterRequeue.params.avoid_hosts,
        hasParamsAvoid: 'avoid' in afterRequeue.params,
        retriedHost: requeuePass.launched[0]?.host,
      };
      ctx.recorder.event('E1:infra-requeue-avoid-hosts', retryCheck);
      if (
        retryCheck.requeuedAvoid !== 'sim-a'
        || retryCheck.storedAvoidHosts !== 'sim-a'
        || retryCheck.hasParamsAvoid
        || retryCheck.retriedHost !== 'sim-b'
      ) {
        return simWorldFailure('infra requeue did not write avoid_hosts exclusively', JSON.stringify(retryCheck));
      }

      return { ok: true };
    },
  },
];
