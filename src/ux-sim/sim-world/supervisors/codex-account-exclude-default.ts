import type { SimWorldScenario } from '../types.js';
import { codexAccountThresholdPercent, decideCodexRotation } from '../../../oauth/codex-account-rotation.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-CODEX-ACCOUNT-EXCLUDE-DEFAULT',
    title: 'Exclude accounts outside accountOrder and honor per-account threshold 0 across all rotation paths',
    async run(ctx) {
      const capZero = codexAccountThresholdPercent('default', {
        thresholdPercent: 85,
        thresholdPercentByAccount: { default: 0 },
      });

      const orderDecision = decideCodexRotation({
        current: { name: 'acct-a', storeKey: 'openai-codex:acct-a', home: '/h/acct-a', source: 'default' },
        explicit: false,
        enabled: true,
        currentReached: true,
        currentUsedPercent: 100,
        resetCreditAvailability: 'unavailable',
        accountOrder: ['acct-a', 'acct-b'],
        balanceKey: `seed-${ctx.seed}`,
        candidates: [
          { name: 'acct-b', storeKey: 'openai-codex:acct-b', home: '/h/acct-b', reached: true, usedPercent: 100 },
          { name: 'default', storeKey: 'openai-codex', home: '/h/default', reached: false, usedPercent: 5 },
        ],
      });

      const zeroDecision = decideCodexRotation({
        current: { name: 'default', storeKey: 'openai-codex', home: '/h/default', source: 'default' },
        explicit: false,
        enabled: true,
        currentReached: false,
        currentUsedPercent: 5,
        resetCreditAvailability: 'unavailable',
        thresholdPercentByAccount: { default: 0 },
        candidates: [
          { name: 'acct-b', storeKey: 'openai-codex:acct-b', home: '/h/acct-b', reached: false, usedPercent: 25 },
        ],
      });

      ctx.recorder.event('codex.exclude.default', {
        capZero,
        orderReason: orderDecision.reason,
        orderTo: orderDecision.to?.name ?? null,
        zeroReason: zeroDecision.reason,
        zeroTo: zeroDecision.to?.name ?? null,
      });

      const ok = capZero === 0
        && orderDecision.reason === 'no-candidate'
        && orderDecision.to === undefined
        && zeroDecision.reason === 'rotated'
        && zeroDecision.to?.name === 'acct-b';

      return ok
        ? { ok: true }
        : {
            ok: false,
            reason: 'default account was not excluded by accountOrder or threshold 0',
            diff: JSON.stringify({
              capZero,
              orderReason: orderDecision.reason,
              orderTo: orderDecision.to?.name,
              zeroReason: zeroDecision.reason,
              zeroTo: zeroDecision.to?.name,
            }),
          };
    },
  },
];
