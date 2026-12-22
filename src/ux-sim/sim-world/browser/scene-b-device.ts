import { strict as assert } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import policy from '../../../../graphs/policies/browser-real-device.yaml';
import { registerDeviceLane } from '../../../cli/browser-device-lane.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';

// Synthetic installed-build facts at the transport boundary; not a claim about physical hardware or signing.
export async function verifyDeviceReceipts(root: string, correctionMs: number, modelCalls: number) {
  const ledger = join(root, 'attempts.jsonl'), metrics = join(root, 'metrics.json');
  let platform = 'darwin', launch = crypto.randomUUID();
  setDesktopBrowserDeps({ home: () => root, fetchImpl: async (url, init) => {
    const state = await (await fetch(url, init)).json();
    assert.equal(state.ok, true);
    return Response.json({ ...state, platform, launch, packaged: true, version: '1.0.0' });
  } });
  async function cli(...args: string[]) {
    let output = '', status = 0;
    const program = new Command().exitOverride();
    registerDeviceLane(program, text => { output = text; }, code => { status = code; });
    await program.parseAsync(['device-lane', ...args], { from: 'user' });
    const result = JSON.parse(output);
    assert.equal(status, result.ok ? 0 : 1);
    return result;
  }
  writeFileSync(metrics, JSON.stringify({ completed: true, canaries: 0, seconds: Math.ceil(correctionMs / 1000),
    modelCalls, regressionGenerated: true }));
  for (platform of ['darwin', 'win32']) {
    for (let i = 0; i < Math.max(2, Math.min(100, policy.consecutive)); i++) {
      launch = crypto.randomUUID();
      assert.equal((await cli('record', ledger, '--scene', 'B', '--metrics', metrics, '--signature-verified')).ok, true);
    }
  }
  const gate = await cli('gate', ledger);
  assert.equal(gate.ok, false);
  assert.deepEqual(gate.matrix.filter((row: { scene: string }) => row.scene === 'B').map((row: { reason: string }) => row.reason),
    ['Back up a recording', 'Back up a recording']);
  const before = readFileSync(ledger, 'utf8');
  assert.equal((await cli('record', ledger, '--scene', 'B', '--metrics', metrics, '--signature-verified',
    '--recording', join(root, 'missing-recording'))).ok, false);
  assert.equal(readFileSync(ledger, 'utf8'), before, 'A recording failure must not manufacture a receipt');
  // Contract U1: one synthetic Scene A start reaches the same installed-build receipt entry point.
  writeFileSync(metrics, JSON.stringify({ completed: true, canaries: 0, seconds: 1, taps: 0, handleVerified: true }));
  assert.equal((await cli('record', ledger, '--scene', 'A', '--metrics', metrics, '--signature-verified')).ok, true);
  const rows = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(rows.filter(row => row.scene === 'A').length, 1);
}
