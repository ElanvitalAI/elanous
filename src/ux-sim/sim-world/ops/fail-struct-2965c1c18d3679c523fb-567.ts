// FAIL-STRUCT-2965C1C18D3679C523FB-567 — Non-covering GREEN and running pregate jobs do not trigger repeated host-environment pregate failures
import { strict as assert } from 'node:assert';
import { utimesSync } from 'node:fs';
import { join } from 'node:path';
import { pickLandPregateReceipt, readReceipt } from '../../../cli/land-graph-cli.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { indexPregateReceiptDirs, writePregateReceipt } from '../../../kit/receipt/index.js';
import { hostEnvironment, retryHost } from '../../../land-graph/train/host-environment.js';
import { receiptRepair } from '../../../land-graph/train/regate-repair.js';
import { sameHeadFixture } from '../../../land-graph/train/same-head-retry.fixture.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-2965C1C18D3679C523FB-567',
    title: 'Non-covering GREEN and running pregate jobs do not trigger repeated host-environment pregate failures',
    async run(ctx) {
      const root = ctx.universeRoot;
      const { pr, head, main } = sameHeadFixture(root);
      const targetTest = 'src/ux-sim/sim-world/release/release-no-freeze-guard.test.ts';
      const otherTest = 'src/ux-sim/sim-world/release/other.test.ts';
      const now = Date.now();
      const greenHost = 'minih';
      const redHost = 'aws10';

      const greenDir = join(root, 'RES/evidence/PREGATE-GREEN', `${pr.number}-${head.slice(0, 12)}-${greenHost}`);
      const nonCoveringGreen = writePregateReceipt(greenDir, {
        pr: pr.number, head, base: main, host: greenHost, focused: [otherTest],
        status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [{ name: 'focused', exit: 0 }],
      });
      utimesSync(nonCoveringGreen, new Date(now - 2000), new Date(now - 2000));

      const redDir = join(root, 'RES/evidence/PREGATE-RED', `${pr.number}-${head.slice(0, 12)}-${redHost}`);
      const redFile = writePregateReceipt(redDir, {
        pr: pr.number, head, base: main, host: redHost, focused: [targetTest],
        status: 'RED', steps: [{ name: 'focused', exit: 1 }],
        focusedBaseline: {
          mine: 12,
          onMain: 8,
          newFailures: [
            `${targetTest} > waived tui carries waiver reason into public notes`,
            `${targetTest} > accepted regressions without waiver are persisted`,
          ],
        },
      });
      utimesSync(redFile, new Date(now - 1000), new Date(now - 1000));

      const pick = () => pickLandPregateReceipt(
        pr.number, head, root, root,
        indexPregateReceiptDirs(root, 'PREGATE-GREEN').get(pr.number) ?? [],
        indexPregateReceiptDirs(root, 'PREGATE-RED').get(pr.number) ?? [],
      );

      // 1. A GREEN receipt on another host that did not cover the failed focused test must not trigger hostDisagreement.
      const picked = pick();
      assert.ok(picked, 'expected a picked receipt');
      assert.equal(picked.hostDisagreement, undefined, 'non-covering GREEN must not set hostDisagreement');
      assert.equal(picked.disagreeingGreenHost, undefined, 'non-covering GREEN must not set disagreeingGreenHost');
      assert.equal(hostEnvironment(picked, head), false, 'non-covering GREEN must not classify as host-environment');

      const redReceipt = readReceipt(redDir, { red: true, expectedPr: pr.number });
      assert.ok(redReceipt, 'expected readable RED receipt');
      const repair = receiptRepair(pr.number, head, redReceipt);
      assert.equal(repair?.cls, 'baseline-failing-focused', 'RED must route to baseline-failing-focused repair');
      assert.equal(failures(root).length, 0, 'must not record Host environment failed pregate for non-covering GREEN');

      // 2. When the peer GREEN actually covers the failed focused test on the same base, hostDisagreement is detected.
      const coveringGreen = writePregateReceipt(greenDir, {
        pr: pr.number, head, base: main, host: greenHost, focused: [targetTest],
        status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [{ name: 'focused', exit: 0 }],
      });
      utimesSync(coveringGreen, new Date(now - 2000), new Date(now - 2000));

      const coveringPicked = pick();
      assert.equal(coveringPicked?.hostDisagreement, true, 'covering same-base GREEN/RED must detect hostDisagreement');
      assert.equal(coveringPicked?.disagreeingGreenHost, greenHost);
      assert.equal(hostEnvironment(coveringPicked!, head), true);

      // 3. While a pregate-light job for this PR@head is running without the regate token, retryHost must not spam failure-inbox.
      const store = liveDeskStore(root);
      const kinds = loadJobKinds();
      const { job } = submit(store, kinds, { kind: 'pregate-light', by: 'AUTHOR', params: { pr: String(pr.number), head } }, now);
      store.write({ ...job, status: 'running', host: 'aws3' });

      const rows: Record<string, unknown>[] = [];
      for (let i = 0; i < 6; i++) {
        retryHost(root, pr.number, coveringPicked!, now + i * 1000, row => rows.push(row));
      }
      assert.equal(failures(root).length, 0, 'running job without regate token must not record repeated failures');
      assert.equal(rows.filter(r => r.event === 'train.host-environment').length, 0);

      // 4. Once that job finishes, retryHost accepts the regate token and records the failure exactly once across sweeps.
      store.write({ ...store.read(job.key)!, status: 'done', result: { rc: 0, outTail: 'ok' } });
      retryHost(root, pr.number, coveringPicked!, now + 10_000, row => rows.push(row));
      retryHost(root, pr.number, coveringPicked!, now + 20_000, row => rows.push(row));
      assert.deepEqual(failures(root).map(r => [r.kind, r.ref, r.count]), [['host', redHost, 1]]);
      assert.equal(rows.filter(r => r.event === 'train.host-environment').length, 1);

      ctx.recorder.event('fail-struct-2965c1c18d3679c523fb-567', {
        nonCoveringFailures: 0,
        repairCls: repair?.cls,
        coveringHostDisagreement: coveringPicked?.hostDisagreement,
        finalFailureCount: failures(root)[0]?.count ?? 0,
      });
      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 4, costUsd: 0, timeMs: 10 });
      return { ok: true };
    },
  },
];
