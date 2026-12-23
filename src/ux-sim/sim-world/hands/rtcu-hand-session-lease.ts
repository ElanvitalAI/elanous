// RTCU-HAND-SESSION-LEASE — Screen control lease refuses concurrent grab
import { join } from 'node:path';
import {
  createNativeComputerUseHost,
  NativeHostUnavailable,
  type NativeHostOptions,
} from '../../../graph-runner/capability-providers/computer-use-host-native.js';
import { fakeBrain } from '../graph/rtcu-capability-adapter.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RTCU-HAND-SESSION-LEASE',
    title: 'Screen control lease refuses concurrent grab',
    async run(ctx) {
      const fake = fakeBrain();
      const signal = new AbortController().signal;
      const request = { type: 'session.create', data: { mode: 'drive', target_app: fake.session.targetApp } };
      const events: string[] = [];
      const leaseRoot = join(ctx.universeRoot, 'screen-lease');

      let unblockBrain!: () => void;
      const brainReady = new Promise<void>(resolve => { unblockBrain = resolve; });
      let enteredBrain!: () => void;
      const brainEntered = new Promise<void>(resolve => { enteredBrain = resolve; });
      let brainCalls = 0;

      const baseOptions: NativeHostOptions = {
        gateway: fake.host.gateway,
        policy: fake.host.policy,
        leaseRoot,
        record: (kind, data) => {
          events.push(kind);
          ctx.recorder.event(kind, data);
        },
        backend: {
          platform: 'synthetic',
          apply: async () => ({ applied: true }),
          release: async () => [],
        },
        ledger: { append() {} },
        brain: async () => {
          brainCalls++;
          enteredBrain();
          await brainReady;
          return fake.session;
        },
      };

      const ownerPromise = createNativeComputerUseHost(baseOptions).bind(request, signal);
      await brainEntered;

      const contenderPromise = createNativeComputerUseHost({
        ...baseOptions,
        brain: async () => {
          brainCalls++;
          return fake.session;
        },
      }).bind(request, signal);

      unblockBrain();
      const settled = await Promise.allSettled([ownerPromise, contenderPromise]);

      const fulfilled = settled.filter(
        (r): r is PromiseFulfilledResult<Awaited<typeof ownerPromise>> => r.status === 'fulfilled',
      );
      const rejected = settled.filter(
        (r): r is PromiseRejectedResult => r.status === 'rejected',
      );

      try {
        if (fulfilled.length !== 1) {
          return simWorldFailure(
            `expected 1 concurrent acquire to succeed, got ${fulfilled.length}`,
            `fulfilled=${fulfilled.length}`,
          );
        }
        if (rejected.length !== 1) {
          return simWorldFailure(
            `expected 1 concurrent acquire to be rejected, got ${rejected.length}`,
            `rejected=${rejected.length}`,
          );
        }
        const err = rejected[0]!.reason;
        if (!(err instanceof NativeHostUnavailable) || !err.message.includes('Screen control is busy')) {
          return simWorldFailure(
            'expected NativeHostUnavailable("Screen control is busy...")',
            String(err),
          );
        }
        if (brainCalls !== 1) {
          return simWorldFailure(
            `expected brain to be called once, got ${brainCalls}`,
            `brainCalls=${brainCalls}`,
          );
        }
        const refusedCount = events.filter(e => e === 'hand.lease.refused').length;
        if (refusedCount !== 1) {
          return simWorldFailure(
            `expected 1 hand.lease.refused event, got ${refusedCount}`,
            `refusedCount=${refusedCount}`,
          );
        }

        await fulfilled[0]!.value.close();

        // After release, a new session can acquire and release cleanly.
        const next = await createNativeComputerUseHost({
          ...baseOptions,
          brain: async () => fake.session,
        }).bind(request, signal);
        await next.close();

        ctx.recorder.event('simkit.metric', {
          tasks: 1,
          completed: 1,
          hints: 0,
          calls: 2,
        });
        return { ok: true };
      } finally {
        for (const f of fulfilled) {
          await f.value.close().catch(() => {});
        }
      }
    },
  },
];
