// FAIL-STRUCT-E878AAB4B5EFF76086C0-293 — Stale-base GREEN does not trigger host-environment pregate failure on newer RED
import { strict as assert } from 'node:assert';
import { utimesSync } from 'node:fs';
import { join } from 'node:path';
import { pickLandPregateReceipt, readReceipt } from '../../../cli/land-graph-cli.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { indexPregateReceiptDirs, writePregateReceipt } from '../../../kit/receipt/index.js';
import { focusedDisagreement, otherHeadWitness } from '../../../land-graph/focused-disagreement.js';
import { hostEnvironment, retryHost } from '../../../land-graph/train/host-environment.js';
import { receiptRepair } from '../../../land-graph/train/regate-repair.js';
import { sameHeadFixture } from '../../../land-graph/train/same-head-retry.fixture.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-E878AAB4B5EFF76086C0-293',
    title: 'Stale-base GREEN does not trigger host-environment pregate failure on newer RED',
    async run(ctx) {
      const root = ctx.universeRoot;
      const { pr, head, main } = sameHeadFixture(root);
      const oldMain = '1'.repeat(40);
      const newMain = main;
      const focused = ['src/ux-sim/sim-world/supervisors/IMMUNE-FAIL-INTAKE-DEDUPE-SIGNATURE.ts'];
      const now = Date.now();
      const greenHost = 'aws8';
      const redHost = 'msb1';

      const greenDir = join(root, 'RES/evidence/PREGATE-GREEN', `${pr.number}-${head.slice(0, 12)}-${greenHost}`);
      const greenFile = writePregateReceipt(greenDir, {
        pr: pr.number, head, base: oldMain, host: greenHost, focused,
        status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [{ name: 'focused', exit: 0 }],
      });
      utimesSync(greenFile, new Date(now - 2000), new Date(now - 2000));

      const redDir = join(root, 'RES/evidence/PREGATE-RED', `${pr.number}-${head.slice(0, 12)}-${redHost}`);
      const redFile = writePregateReceipt(redDir, {
        pr: pr.number, head, base: newMain, host: redHost, focused,
        status: 'RED', steps: [{ name: 'focused', exit: 1 }],
        focusedBaseline: {
          mine: 2,
          onMain: 0,
          newFailures: [
            '(fail) supervisors/IMMUNE-FAIL-INTAKE-DEDUPE-SIGNATURE seed 1',
            '(fail) supervisors/IMMUNE-FAIL-INTAKE-DEDUPE-SIGNATURE seed 2',
          ],
        },
      });
      utimesSync(redFile, new Date(now - 1000), new Date(now - 1000));

      const pick = () => pickLandPregateReceipt(
        pr.number, head, root, root,
        indexPregateReceiptDirs(root, 'PREGATE-GREEN').get(pr.number) ?? [],
        indexPregateReceiptDirs(root, 'PREGATE-RED').get(pr.number) ?? [],
      );

      const picked = pick();
      assert.ok(picked, 'expected a picked receipt');
      assert.equal(picked.hostDisagreement, undefined, 'different-base GREEN/RED must not set hostDisagreement');
      assert.equal(picked.disagreeingGreenHost, undefined, 'different-base GREEN/RED must not set disagreeingGreenHost');
      assert.equal(hostEnvironment(picked, head), false, 'different-base GREEN/RED must not classify as host-environment');

      const redReceipt = readReceipt(redDir, { red: true, expectedPr: pr.number });
      assert.ok(redReceipt, 'expected readable RED receipt');
      const repair = receiptRepair(pr.number, head, redReceipt);
      assert.equal(repair?.cls, 'baseline-failing-focused', 'RED on newMain must route to baseline-failing-focused repair');
      assert.equal(failures(root).length, 0, 'must not record Host environment failed pregate for different-base receipts');

      // Edge: when both hosts measured the SAME base, focusedDisagreement + hostEnvironment still trigger retryHost.
      const sameBaseGreen = writePregateReceipt(greenDir, {
        pr: pr.number, head, base: newMain, host: greenHost, focused,
        status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [{ name: 'focused', exit: 0 }],
      });
      utimesSync(sameBaseGreen, new Date(now - 2000), new Date(now - 2000));

      const sameBasePicked = pick();
      assert.equal(sameBasePicked?.hostDisagreement, true, 'same-base GREEN/RED must still detect hostDisagreement');
      assert.equal(sameBasePicked?.disagreeingGreenHost, greenHost);
      assert.equal(hostEnvironment(sameBasePicked!, head), true);

      // A later GREEN of the failed host on another main does not settle it · on the same main it does · its designated retry always does.
      const late = (base: string, extra: object = {}) => focusedDisagreement(
        [{ dir: greenDir, head, base: newMain, host: greenHost, focused, rawDir: greenDir, focusedExit: 0, mtimeMs: now - 2000 },
          { dir: 'late', head, base, host: redHost, focused, rawDir: 'late', focusedExit: 0, mtimeMs: now, ...extra }],
        [redReceipt], () => undefined);
      assert.ok(late(oldMain).conflict, 'another main must not clear the disagreement');
      assert.equal(late(newMain).conflict, undefined);
      assert.equal(late(oldMain, { host: 'aws3', retryOfHost: redHost }).conflict, undefined);

      // The intake remembers a witness of another head: kept while its receipt is gone, dropped once it was written again on another main.
      const carried = (base: string) => ({ dir: greenDir, head: 'c'.repeat(40), base, host: greenHost, focused, rawDir: greenDir, focusedExit: 0 });
      assert.equal(otherHeadWitness([carried(newMain)], redReceipt, head), greenHost);
      assert.equal(otherHeadWitness([], redReceipt, head, greenHost), greenHost);
      assert.equal(otherHeadWitness([carried(oldMain)], redReceipt, head, greenHost), undefined);

      const rows: Record<string, unknown>[] = [];
      retryHost(root, pr.number, sameBasePicked!, now, row => rows.push(row));
      assert.equal(rows.some(r => r.event === 'train.host-environment'), true);
      assert.deepEqual(failures(root).map(r => [r.kind, r.ref, r.count]), [['host', redHost, 1]]);

      // Direct check: legacy receipts without base still detect disagreement.
      const noBaseCheck = focusedDisagreement(
        [{ dir: greenDir, head, host: greenHost, focused, rawDir: greenDir, focusedExit: 0, mtimeMs: now - 2000 }],
        [{ dir: redDir, head, host: redHost, focused, rawDir: redDir, red: { failed: [{ name: 'focused', exit: 1 }] }, mtimeMs: now - 1000 }],
        () => undefined,
      );
      assert.equal(noBaseCheck.conflict?.hostDisagreement, true);

      ctx.recorder.event('fail-struct-e878aab4b5eff76086c0-293', {
        differentBaseFailures: 0,
        repairCls: repair?.cls,
        sameBaseHostDisagreement: sameBasePicked?.hostDisagreement,
      });
      ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2, costUsd: 0, timeMs: 10 });
      return { ok: true };
    },
  },
];
