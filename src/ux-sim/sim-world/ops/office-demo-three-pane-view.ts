// OFFICE-DEMO-THREE-PANE-VIEW — Three-pane desktop view of three adjacent office PCs with consolidated result sheet
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseHTML } from 'linkedom';
import {
  mountOfficeThreePaneView,
  type OfficeThreePanePorts,
  type ThreePaneSnapshot,
} from '../../../../apps/desktop/src/office/three-pane-view.js';
import { officeText } from '../../../../apps/desktop/src/office/i18n.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

function createHarness(universeRoot: string, runHandle: string) {
  const { document } = parseHTML('<html><body><main></main></body></html>');
  const root = document.querySelector('main')!;
  const framesDir = join(universeRoot, 'frames');
  mkdirSync(framesDir, { recursive: true });

  let accept!: (snapshot: ThreePaneSnapshot) => void;
  let unsubscribed = 0;
  let failReconnect = false;
  const reconnects: Array<{ runHandle: string; pcHandle: string }> = [];
  const receipts: string[] = [];

  const ports: OfficeThreePanePorts = {
    subscribe(handle, cb) {
      assert.equal(handle, runHandle);
      accept = cb;
      return () => { unsubscribed++; };
    },
    async reconnect(input) {
      reconnects.push(input);
      if (failReconnect) throw new Error('synthetic reconnect failure');
    },
    openReceipt(handle) { receipts.push(handle); },
    pcLabel: handle => handle,
    frameUrl: handle => `blob:synthetic-${handle}`,
    t: key => officeText('en', key),
  };

  const dispose = mountOfficeThreePaneView(root, runHandle, ports);
  const emit = (snapshot: ThreePaneSnapshot) => {
    writeFileSync(join(framesDir, `rev-${snapshot.revision}.json`), JSON.stringify(snapshot));
    accept(snapshot);
  };

  return {
    root,
    emit,
    reconnects,
    receipts,
    dispose,
    unsubscribed: () => unsubscribed,
    setFailReconnect: (v: boolean) => { failReconnect = v; },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OFFICE-DEMO-THREE-PANE-VIEW',
    title: 'Three-pane desktop view of three adjacent office PCs with consolidated result sheet',
    async run(ctx) {
      const pcs = ['synthetic-pc-1', 'synthetic-pc-2', 'synthetic-pc-3'] as const;
      const t0 = performance.now();

      try {
        // C1 + E1: Live 3-pane tiling, per-pane step labels, stream drop -> placeholder + reconnect -> recovery -> 1 result sheet.
        const h1 = createHarness(join(ctx.universeRoot, 'run-1'), 'run-three-pane-1');
        h1.emit({
          runHandle: 'run-three-pane-1',
          revision: 1,
          panes: [
            { pcHandle: pcs[0], stepKey: 'office.threePane.running', status: 'running', streamState: 'live', frameHandle: 'f1-1', frameSeq: 1 },
            { pcHandle: pcs[1], stepKey: 'office.threePane.running', status: 'running', streamState: 'live', frameHandle: 'f2-1', frameSeq: 1 },
            { pcHandle: pcs[2], stepKey: 'office.threePane.running', status: 'running', streamState: 'live', frameHandle: 'f3-1', frameSeq: 1 },
          ],
        });

        assert.equal(h1.root.querySelectorAll('[data-layout="three-pane"]').length, 1);
        assert.equal(h1.root.querySelectorAll('[data-pane-pc]').length, 3);
        assert.equal(h1.root.querySelectorAll('[data-role="step-label"]').length, 3);
        assert.equal(h1.root.querySelectorAll('[data-role="live-frame"]').length, 3);
        assert.equal(h1.root.querySelectorAll('[data-role="result-sheet"]').length, 0);

        // E1: One pane stream drops -> placeholder + reconnect
        h1.emit({
          runHandle: 'run-three-pane-1',
          revision: 2,
          panes: [
            { pcHandle: pcs[0], stepKey: 'office.threePane.running', status: 'running', streamState: 'live', frameHandle: 'f1-2', frameSeq: 2 },
            { pcHandle: pcs[1], stepKey: 'office.threePane.running', status: 'running', streamState: 'dropped' },
            { pcHandle: pcs[2], stepKey: 'office.threePane.running', status: 'running', streamState: 'live', frameHandle: 'f3-2', frameSeq: 2 },
          ],
        });

        assert.equal(h1.root.querySelectorAll('[data-role="live-frame"]').length, 2);
        const droppedPane = h1.root.querySelector(`[data-pane-pc="${pcs[1]}"]`)!;
        assert(droppedPane.querySelector('[data-role="pane-placeholder"]'));
        const reconnectBtn = droppedPane.querySelector('[data-role="pane-reconnect"]') as HTMLButtonElement;
        assert(reconnectBtn);

        h1.setFailReconnect(true);
        reconnectBtn.click();
        await flush();
        assert.equal(h1.reconnects.length, 1);
        assert.deepEqual(h1.reconnects[0], { runHandle: 'run-three-pane-1', pcHandle: pcs[1] });
        assert(h1.root.querySelector(`[data-pane-pc="${pcs[1]}"] [data-role="reconnect-error"]`));

        h1.setFailReconnect(false);
        (h1.root.querySelector(`[data-pane-pc="${pcs[1]}"] [data-role="pane-reconnect"]`) as HTMLButtonElement).click();
        await flush();
        assert.equal(h1.reconnects.length, 2);

        // Stream recovers, all 3 complete, and 1 consolidated result sheet appears.
        h1.emit({
          runHandle: 'run-three-pane-1',
          revision: 3,
          panes: [
            { pcHandle: pcs[0], stepKey: 'office.threePane.complete', status: 'complete', streamState: 'live', frameHandle: 'f1-3', frameSeq: 3 },
            { pcHandle: pcs[1], stepKey: 'office.threePane.complete', status: 'complete', streamState: 'live', frameHandle: 'f2-3', frameSeq: 3 },
            { pcHandle: pcs[2], stepKey: 'office.threePane.complete', status: 'complete', streamState: 'live', frameHandle: 'f3-3', frameSeq: 3 },
          ],
          resultSheet: {
            status: 'pass',
            succeeded: 3,
            total: 3,
            receiptHandle: 'receipt-three-pane-1',
            rows: [
              { pcHandle: pcs[0], stepKey: 'office.threePane.complete', status: 'complete' },
              { pcHandle: pcs[1], stepKey: 'office.threePane.complete', status: 'complete' },
              { pcHandle: pcs[2], stepKey: 'office.threePane.complete', status: 'complete' },
            ],
          },
        });

        assert.equal(h1.root.querySelectorAll('[data-role="live-frame"]').length, 3);
        assert.equal(h1.root.querySelectorAll('[data-role="pane-placeholder"]').length, 0);
        assert.equal(h1.root.querySelectorAll('[data-role="result-sheet"]').length, 1);
        assert.equal(h1.root.querySelector('[data-role="result-count"]')?.textContent, '3/3');
        assert.equal(h1.root.querySelectorAll('[data-role="result-sheet"] li').length, 3);
        (h1.root.querySelector('[data-role="open-receipt"]') as HTMLButtonElement).click();
        assert.deepEqual(h1.receipts, ['receipt-three-pane-1']);
        h1.dispose();
        assert.equal(h1.unsubscribed(), 1);

        // E2: Run stopped -> all panes show stopped badge
        const h2 = createHarness(join(ctx.universeRoot, 'run-2'), 'run-three-pane-2');
        h2.emit({
          runHandle: 'run-three-pane-2',
          revision: 1,
          stopped: true,
          panes: [
            { pcHandle: pcs[0], stepKey: 'office.threePane.running', status: 'running', streamState: 'live', frameHandle: 'f1-1', frameSeq: 1 },
            { pcHandle: pcs[1], stepKey: 'office.threePane.running', status: 'running', streamState: 'dropped' },
            { pcHandle: pcs[2], stepKey: 'office.threePane.complete', status: 'complete', streamState: 'live', frameHandle: 'f3-1', frameSeq: 1 },
          ],
        });
        assert.equal(h2.root.querySelectorAll('[data-role="stopped-badge"]').length, 3);
        assert.equal(h2.root.querySelectorAll('[data-role="live-frame"]').length, 0);
        h2.dispose();
        assert.equal(h2.unsubscribed(), 1);

        const timeMs = Math.max(1, Math.round(performance.now() - t0));
        ctx.recorder.event('office.threePane.verified', { panes: 3, resultSheets: 1, reconnects: 2, stoppedBadges: 3 });
        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3, costUsd: 0, timeMs });
        return { ok: true };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return simWorldFailure(message, message);
      }
    },
  },
];
