import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { namedPass } from './fu-main-d36e17dce9186312d794-rest-remaining.js';

test('device ledger coverage remaining runs through SimKit', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fu-d36e17d-sim-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/FU-MAIN-D36E17DCE9186312D794-REST-REMAINING', seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({ graphStatus, verdict: receipt.verdict, diffs: receipt.runs.flatMap(run => run.firstDiff ? [run.firstDiff] : []) })
      .toEqual({ graphStatus: 'done', verdict: 'green', diffs: [] });
    expect(receipt.scenes).toEqual(['FU-MAIN-D36E17DCE9186312D794-REST-REMAINING']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 180_000);

test('missing, broken, skipped, failed, duplicate and assertion-free reports are not passes', () => {
  const wrap = (testcase: string) => `<testsuites><testsuite>${testcase}</testsuite></testsuites>`;
  const name = 'every device-shaped file under src/ux-sim is in the device ledger';
  expect(namedPass('')).toBe(false);
  expect(namedPass('<broken')).toBe(false);
  expect(namedPass(wrap(`<testcase name="${name}" assertions="0"/>`))).toBe(false);
  expect(namedPass(wrap(`<testcase name="${name}" assertions="1"><skipped/></testcase>`))).toBe(false);
  expect(namedPass(wrap(`<testcase name="${name}" assertions="1"><failure/></testcase>`))).toBe(false);
  expect(namedPass(wrap(`<testcase name="${name}" assertions="1"><error/></testcase>`))).toBe(false);
  expect(namedPass(wrap(`<testcase name="unknown" assertions="1"/>`))).toBe(false);
  expect(namedPass(wrap(`<testcase name="${name}" assertions="1"/><testcase name="${name}" assertions="1"/>`))).toBe(false);
  expect(namedPass(wrap(`<testcase name="${name}" assertions="1"/>`))).toBe(true);
});
