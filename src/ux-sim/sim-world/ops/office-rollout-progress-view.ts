import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseHTML } from 'linkedom';
import {
  mountOfficeRolloutProgress,
  type OfficeRolloutPorts,
  type RolloutRow,
  type RolloutSnapshot,
} from '../../../../apps/desktop/src/office/rollout-progress.js';
import { officeText } from '../../../../apps/desktop/src/office/i18n.js';
import type { SimWorldScenario } from '../types.js';

const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OFFICE-ROLLOUT-PROGRESS-VIEW',
    title: 'Bulk office rollout progress view shows 4 PCs, real-time stages, 1 failure reason and retry, 1 human link',
    async run(ctx) {
      const ledgerPath = join(ctx.universeRoot, 'rollout-ledger.json');
      const { document } = parseHTML('<html><body><main></main></body></html>');
      const root = document.querySelector('main')!;

      let accept!: (snapshot: RolloutSnapshot) => void;
      let tick!: () => void;
      let now = 10_000;
      let stopped = 0;
      const retries: Array<{ runHandle: string; pcHandle: string; stageKey: string; revision: number }> = [];
      const openedCards: string[] = [];
      const openedReceipts: string[] = [];

      const ports: OfficeRolloutPorts = {
        subscribe: (_runHandle, cb) => {
          accept = cb;
          return () => { stopped++; };
        },
        retryFromStage: async input => {
          retries.push(input);
        },
        openCard: handle => {
          openedCards.push(handle);
        },
        openReceipt: handle => {
          openedReceipts.push(handle);
        },
        captureUrl: handle => `blob:synthetic-${handle}`,
        pcLabel: handle => handle,
        t: key => officeText('en', key),
        now: () => now,
        every: (_ms, cb) => {
          tick = cb;
          return () => { stopped++; };
        },
      };

      const pushSnapshot = (snapshot: RolloutSnapshot) => {
        writeFileSync(ledgerPath, JSON.stringify(snapshot));
        const persisted = JSON.parse(readFileSync(ledgerPath, 'utf8')) as RolloutSnapshot;
        accept(persisted);
      };

      const dispose = mountOfficeRolloutProgress(root, 'synthetic-run-4pc', ports);
      try {
        const makeRow = (
          index: number,
          stageKey: string,
          status: RolloutRow['status'],
          extra: Partial<RolloutRow> = {},
        ): RolloutRow => ({
          pcHandle: `pc-${index}`,
          stageKey,
          status,
          startedAt: 0,
          updatedAt: now,
          captureHandle: `cap-${index}`,
          ...extra,
        });

        // Verify real-time progression across install -> doctor -> login -> code -> first-screen -> receipt.
        const stageSequence = [
          'office.stage.install',
          'office.stage.doctor',
          'office.stage.login',
          'office.stage.code',
          'office.stage.first-screen',
        ] as const;

        let revision = 1;
        for (const stageKey of stageSequence) {
          now += 1000;
          pushSnapshot({
            runHandle: 'synthetic-run-4pc',
            revision: revision++,
            rows: [
              makeRow(1, stageKey, 'running'),
              makeRow(2, 'office.stage.doctor', 'failed', { failureKey: 'office.failure.doctor-check' }),
              makeRow(3, 'office.stage.login', 'needs-human', { cardHandle: 'human-card-3' }),
              makeRow(4, stageKey, 'running'),
            ],
          });
          assert.ok(root.querySelector(`[data-i18n="${stageKey}"]`), `expected stage ${stageKey} to render`);
        }

        // Done-when assertions on the synthetic 4-PC run:
        // 4 progress rows, 1 failed PC with visible reason, 1 retry button, 1 human-intervention link.
        const rows = root.querySelectorAll('[role="listitem"]');
        assert.equal(rows.length, 4);

        const failedBadges = root.querySelectorAll('[data-i18n="office.rollout.failed"]');
        assert.equal(failedBadges.length, 1);

        const failureReason = root.querySelector('[data-i18n="office.failure.doctor-check"]');
        assert.ok(failureReason);
        assert.equal(failureReason.textContent, 'office.failure.doctor-check');

        const retryButtons = root.querySelectorAll('button[data-i18n="office.rollout.retry"]');
        assert.equal(retryButtons.length, 1);
        (retryButtons[0] as HTMLElement).click();
        await flush();
        assert.deepEqual(retries, [
          {
            runHandle: 'synthetic-run-4pc',
            pcHandle: 'pc-2',
            stageKey: 'office.stage.doctor',
            revision: revision - 1,
          },
        ]);

        const humanLinks = root.querySelectorAll('a[data-i18n="office.rollout.needsHuman"]');
        assert.equal(humanLinks.length, 1);
        (humanLinks[0] as HTMLElement).click();
        assert.deepEqual(openedCards, ['human-card-3']);

        // Final receipt stage freezes the view and exposes the receipt action.
        now += 1000;
        pushSnapshot({
          runHandle: 'synthetic-run-4pc',
          revision: revision++,
          rows: [
            makeRow(1, 'office.stage.first-screen', 'complete'),
            makeRow(2, 'office.stage.first-screen', 'complete'),
            makeRow(3, 'office.stage.first-screen', 'complete'),
            makeRow(4, 'office.stage.first-screen', 'complete'),
          ],
          final: { receiptHandle: 'receipt-4pc', finishedAt: now },
        });
        tick();

        const receiptButton = root.querySelector('button[data-i18n="office.rollout.receipt"]');
        assert.ok(receiptButton);
        (receiptButton as HTMLElement).click();
        assert.deepEqual(openedReceipts, ['receipt-4pc']);

        ctx.recorder.event('office.rollout.progress', {
          rows: rows.length,
          failures: failedBadges.length,
          retries: retryButtons.length,
          humanLinks: humanLinks.length,
          stagesObserved: stageSequence.length + 1,
        });
        ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 1, timeMs: now });
        return { ok: true };
      } finally {
        dispose();
        assert.equal(stopped, 2);
      }
    },
  },
];
