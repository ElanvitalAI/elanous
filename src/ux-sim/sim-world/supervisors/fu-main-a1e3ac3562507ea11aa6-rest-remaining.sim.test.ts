import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { namedPasses } from './fu-main-a1e3ac3562507ea11aa6-rest-remaining.js';

const c17 = 'C17 · asked again after the PR was merged or closed: the PR that carried the commit is the answer, and no second one is opened';
const c18 = 'C18 · somebody put more commits on the PR, and it still waits, was merged or was closed: that PR holds the work, and no second one is opened';

test('fleet shipment remaining runs the registered scene through SimKit', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fu-a1e3-sim-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/FU-MAIN-A1E3AC3562507EA11AA6-REST-REMAINING', seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect({ graphStatus, verdict: receipt.verdict, diffs: receipt.runs.flatMap(run => run.firstDiff ? [run.firstDiff] : []) })
      .toEqual({ graphStatus: 'done', verdict: 'green', diffs: [] });
    expect(receipt.scenes).toEqual(['FU-MAIN-A1E3AC3562507EA11AA6-REST-REMAINING']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 180_000);

test('broken, missing, skipped, failed, duplicate and assertion-free evidence is not a pass', () => {
  const wrap = (rows: string) => `<testsuites><testsuite>${rows}</testsuite></testsuites>`;
  const row = (name: string, extra = '') => `<testcase name="${name}" assertions="1">${extra}</testcase>`;
  const good17 = row(c17), good18 = row(c18);
  expect(namedPasses('')).toBe(false);
  expect(namedPasses('<broken')).toBe(false);
  expect(namedPasses(wrap(good17))).toBe(false);
  expect(namedPasses(wrap(good17 + row(c18, '<skipped/>')))).toBe(false);
  expect(namedPasses(wrap(good17 + row(c18, '<failure/>')))).toBe(false);
  expect(namedPasses(wrap(good17 + row(c18, '<error/>')))).toBe(false);
  expect(namedPasses(wrap(good17 + good18 + good18))).toBe(false);
  expect(namedPasses(wrap(good17 + `<testcase name="${c18}" assertions="0"/>`))).toBe(false);
  expect(namedPasses(wrap(good17 + row('unknown')))).toBe(false);
  expect(namedPasses(wrap(good17 + good18))).toBe(true);
});
