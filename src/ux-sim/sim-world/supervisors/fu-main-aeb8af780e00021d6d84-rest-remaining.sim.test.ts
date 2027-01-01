import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { namedCasesPassed } from './fu-main-aeb8af780e00021d6d84-rest-remaining.js';

test('ELS recovery scene runs the named product tests through SimKit', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'els-recovery-sim-'));
  try {
    const { graphStatus, receipt } = await runSimKit({
      ref: 'supervisors/FU-MAIN-AEB8AF780E00021D6D84-REST-REMAINING', seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(graphStatus).toBe('done');
    expect(receipt.verdict).toBe('green');
    expect(receipt.scenes).toEqual(['FU-MAIN-AEB8AF780E00021D6D84-REST-REMAINING']);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 180_000);

test('missing, incomplete, skipped, failed and assertion-free reports are not passes', () => {
  const names = [
    'a local els do with no allow list is denied for the OS principal and never sent',
    'a seatless local els do with no allow list is delivered and audited for the OS principal',
    '--from is only shown: seatless default permits independently of a rule for the --from name',
  ];
  const row = (name: string, attrs = 'assertions="1"', child = '') => `<testcase name="${name}" ${attrs}>${child}</testcase>`;
  const wrap = (text: string) => `<testsuites><testsuite>${text}</testsuite></testsuites>`;
  const good = names.map(name => row(name)).join('');
  expect(namedCasesPassed('')).toBe(false);
  expect(namedCasesPassed('<broken')).toBe(false);
  expect(namedCasesPassed(wrap(row(names[0]!)))).toBe(false);
  expect(namedCasesPassed(wrap(good + row(names[0]!)))).toBe(false);
  expect(namedCasesPassed(wrap(good.replace('assertions="1"', 'assertions="0"')))).toBe(false);
  expect(namedCasesPassed(wrap(good.replace('</testcase>', '<failure/></testcase>')))).toBe(false);
  expect(namedCasesPassed(wrap(good.replace('</testcase>', '<skipped/></testcase>')))).toBe(false);
  expect(namedCasesPassed(wrap(good))).toBe(true);
});
