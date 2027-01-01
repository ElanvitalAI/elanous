import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { namedPass } from './fu-main-c263d106bd6cf5841cc4-rest-remaining.js';

const id = 'FU-MAIN-C263D106BD6CF5841CC4-REST-REMAINING';
test('the isolated installer and its existing cache fallback run through SimKit', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fu-c263-sim-'));
  try {
    const { graphStatus, receipt } = await runSimKit({ ref: `supervisors/${id}`, seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect({ graphStatus, verdict: receipt.verdict, diffs: receipt.runs.flatMap(run => run.firstDiff ? [run.firstDiff] : []) })
      .toEqual({ graphStatus: 'done', verdict: 'green', diffs: [] });
    expect(receipt.scenes).toEqual([id]);
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 240_000);

test('the real installer scene ignores the invoking capsule environment', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fu-c263-hostile-'));
  const old = process.env.ELANOUS_CAPSULE_PROD_DISPATCH;
  const oldMode = process.env.ELANOUS_LLM_MODE;
  process.env.ELANOUS_CAPSULE_PROD_DISPATCH = '1';
  process.env.ELANOUS_LLM_MODE = 'fake';
  try {
    const { graphStatus, receipt } = await runSimKit({ ref: `supervisors/${id}`, seeds: [1], isolate: 'inline', parent,
      publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect({ graphStatus, verdict: receipt.verdict }).toEqual({ graphStatus: 'done', verdict: 'green' });
    expect(receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    if (old === undefined) delete process.env.ELANOUS_CAPSULE_PROD_DISPATCH; else process.env.ELANOUS_CAPSULE_PROD_DISPATCH = old;
    if (oldMode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = oldMode;
    rmSync(parent, { recursive: true, force: true });
  }
}, 240_000);

test('missing, broken, skipped, failed, duplicated and assertion-free reports are not passes', () => {
  const wrap = (item: string) => `<testsuites><testsuite><testsuite>${item.replaceAll('<testcase ', '<testcase classname="scripts/install.sh" ')}</testsuite></testsuite></testsuites>`;
  const name = 'installs a working elanous and records nonempty metadata without leaving its isolated home';
  expect(namedPass('')).toBe(false);
  expect(namedPass('<broken')).toBe(false);
  expect(namedPass(wrap(`<testcase name="${name}" assertions="0"/>`))).toBe(false);
  expect(namedPass(wrap(`<testcase name="${name}" assertions="1"><skipped/></testcase>`))).toBe(false);
  expect(namedPass(wrap(`<testcase name="${name}" assertions="1"><failure/></testcase>`))).toBe(false);
  expect(namedPass(wrap('<testcase name="unknown" assertions="1"/>'))).toBe(false);
  expect(namedPass(wrap(`<testcase name="${name}" assertions="1"/><testcase name="${name}" assertions="1"/>`))).toBe(false);
  expect(namedPass(wrap(`<testcase name="${name}" assertions="1"/>`))).toBe(true);
});
