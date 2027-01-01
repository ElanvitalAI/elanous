import { requestConfirmation, type ConfirmOpts } from '../../../hitl/confirm.js';
import { createAppPhoneConfirmChannel, type AppPhoneTransport } from '../../../nexus/api/hitl-phone-channel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// source: #64472 — the phone default, caller duration and eight-hour cap.
const cases: readonly [string, Partial<ConfirmOpts>, number, boolean][] = [
  ['default', {}, 1_800_000, true],
  ['caller', { phoneWaitMs: 60_000 }, 60_000, true],
  ['cap', { phoneWaitMs: 40_000_000 }, 28_800_000, true],
  ['seat', { agentKind: 'seat' }, 120_000, false],
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64472-PROOF',
  title: 'Phone confirmations honor the caller and the cap',
  async run(ctx) {
    const original = globalThis.setTimeout;
    const errors: string[] = [];
    try {
      for (const [name, opts, expected, rings] of cases) {
        let observed: number | undefined;
        let rang = false;
        const transport: AppPhoneTransport = {
          available: () => true,
          ring: () => { rang = true; },
          awaitConfirmation: async () => ({ answer: true }),
          awaitQuestion: async () => null,
          withdraw: () => {},
        };
        // The clock is observed but still runs, so the real race and cleanup execute.
        globalThis.setTimeout = ((callback: Parameters<typeof setTimeout>[0], delay?: number, ...args: unknown[]) => {
          observed = delay;
          return original(callback, delay, ...args);
        }) as typeof setTimeout;
        const result = await requestConfirmation({ prompt: 'Continue?', channels: [createAppPhoneConfirmChannel(transport), { name: 'pwa', request: async () => true, cancel: () => {} }], ...opts });
        globalThis.setTimeout = original;
        ctx.recorder.event('phone-wait', { name, observed, rang, answer: result.answer });
        if (observed !== expected || rang !== rings || result.answer !== true) errors.push(`${name}: wait=${observed}, rang=${rang}, answer=${result.answer}`);
      }
      let waitQueries = 0;
      const channel = { name: 'phone', waitsMs: () => { waitQueries++; return undefined; }, request: async () => true, cancel: () => {} };
      // source: #64472 — an explicit caller timeout bypasses the channel's wait lookup.
      const explicit = await requestConfirmation({ prompt: 'Continue?', channels: [channel], timeoutMs: 60_000 });
      ctx.recorder.event('explicit-wait', { waitQueries, answer: explicit.answer });
      if (waitQueries !== 0 || explicit.answer !== true) errors.push(`explicit: queries=${waitQueries}, answer=${explicit.answer}`);
    } finally {
      globalThis.setTimeout = original;
    }
    return errors.length ? simWorldFailure(errors.join('; ')) : { ok: true };
  },
}];
