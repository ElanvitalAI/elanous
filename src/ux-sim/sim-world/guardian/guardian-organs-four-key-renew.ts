// GUARDIAN-ORGANS-FOUR-KEY-RENEW — Expired credentials produce a key-renew action record and fire-receipt via CLI self-refresh within one tick.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  runGuardianKeyRenewTick,
  type ExpiringCredential,
} from '../../../kit/elan-organ/guardian-key-renew.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GUARDIAN-ORGANS-FOUR-KEY-RENEW',
    title: 'Expired credentials trigger CLI self-refresh within one tick',
    async run(ctx) {
      const root = join(ctx.universeRoot, `guardian-key-renew-${ctx.engine}-${ctx.seed}`);
      mkdirSync(root, { recursive: true });
      const actionsPath = join(root, 'actions.jsonl');
      const receiptsPath = join(root, 'fire-receipts.jsonl');
      writeFileSync(actionsPath, '');
      writeFileSync(receiptsPath, '');

      const nowMs = Date.UTC(2026, 11, 8, 8, 30, 0) + ctx.seed * 60_000;
      const credId = `codex:seed-${ctx.seed}`;
      const humanCredId = `claude:human-${ctx.seed}`;
      const credentials: ExpiringCredential[] = [
        { id: credId, provider: 'openai-codex', expiresAtMs: nowMs - 120_000, cliOwned: true },
        { id: humanCredId, provider: 'anthropic', expiresAtMs: nowMs - 120_000, cliOwned: false },
        { id: `codex:healthy-${ctx.seed}`, provider: 'openai-codex', expiresAtMs: nowMs + 72 * 60 * 60_000, cliOwned: true },
      ];

      const refreshed: string[] = [];
      const tick = runGuardianKeyRenewTick(
        { credentials, nowMs, warnHours: 0 },
        {
          cliSelfRefresh: (cred) => {
            refreshed.push(cred.id);
            return { ok: true, newExpiresAtMs: nowMs + 24 * 60 * 60_000, line: `cli self-refresh ${cred.id}` };
          },
          recordAction: (entry) => { appendFileSync(actionsPath, `${JSON.stringify(entry)}\n`); },
          recordReceipt: (entry) => { appendFileSync(receiptsPath, `${JSON.stringify(entry)}\n`); },
        },
      );

      const recordedActions = readFileSync(actionsPath, 'utf8').trim().split('\n').filter(Boolean)
        .map((l) => JSON.parse(l) as { action: string; target: string; ok: boolean });
      const recordedReceipts = readFileSync(receiptsPath, 'utf8').trim().split('\n').filter(Boolean)
        .map((l) => JSON.parse(l) as { action: string; target: string; ok: boolean });

      const actual = {
        refreshed,
        renewedTargets: tick.renewedTargets,
        skippedTargets: tick.skippedTargets,
        failures: tick.failures,
        outcomes: tick.outcomes.map((o) => [o.action, o.target, o.ok, o.actionRecorded, o.receiptRecorded]),
        actions: recordedActions.map((a) => [a.action, a.target, a.ok]),
        receipts: recordedReceipts.map((r) => [r.action, r.target, r.ok]),
      };
      const expected = {
        refreshed: [credId],
        renewedTargets: [credId],
        skippedTargets: [`codex:healthy-${ctx.seed}`],
        failures: [],
        outcomes: [
          ['key-renew', credId, true, true, true],
          ['key-renew', humanCredId, false, true, true],
        ],
        actions: [
          ['key-renew', credId, true],
          ['key-renew', humanCredId, false],
        ],
        receipts: [
          ['key-renew', credId, true],
          ['key-renew', humanCredId, false],
        ],
      };

      ctx.recorder.event('guardian.key-renew', actual);
      ctx.recorder.event(SIMKIT_METRIC_EVENT, {
        calls: 2,
        completed: 1,
        hints: 0,
        tasks: 2,
        timeMs: 10,
      });

      return isDeepStrictEqual(actual, expected)
        ? { ok: true }
        : { ok: false, diff: JSON.stringify({ expected, actual }) };
    },
  },
];
