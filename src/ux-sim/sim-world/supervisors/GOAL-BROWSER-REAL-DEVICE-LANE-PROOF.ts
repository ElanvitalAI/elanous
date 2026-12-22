import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { rig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-REAL-DEVICE-LANE-PROOF',
  title: 'Signed desktop rehearsals across restarts, recording and failed-scene fallback',
  async run({ universeRoot }) {
    const home = mkdtempSync(join(universeRoot, 'rehearsal-'));
    const { pane } = rig({ home });
    const ledger = join(home, 'attempts.jsonl');
    const metrics = join(home, 'metrics.json');
    const backup = join(home, 'backup');
    writeFileSync(backup, 'synthetic recording');
    let platform = 'darwin', launch = crypto.randomUUID(), packaged = false;
    setDesktopBrowserDeps({ home: () => home, fetchImpl: async (url, init) => {
      const state = await (await fetch(url, init)).json();
      assert.equal(state.ok, true);
      assert.equal(typeof state.launch, 'string');
      return Response.json({ ...state, platform, launch, packaged, version: '1.0.0' });
    } });
    async function cli(...args: string[]) {
      const program = new Command().exitOverride();
      let status = 0, output = '';
      registerBrowserAnnotateCommand(program, { out: { log: s => { output = s; } }, exit: n => { status = n; } });
      await program.parseAsync(['browser', 'device-lane', ...args], { from: 'user' });
      const result = JSON.parse(output);
      assert.equal(status, result.ok ? 0 : 1);
      assert.ok(!output.includes('private-marker'));
      return result;
    }
    const gate = () => cli('gate', ledger);
    async function record(scene: string, extra = {}, recording = false, signed = true) {
      writeFileSync(metrics, JSON.stringify({ completed: true, canaries: 0, seconds: 60,
        taps: 1, handleVerified: true, modelCalls: 0, regressionGenerated: true,
        roundTrip: true, secretFrames: 0, text: 'private-marker', ...extra }));
      return cli('record', ledger, '--scene', scene, '--metrics', metrics,
        ...(signed ? ['--signature-verified'] : []), ...(recording ? ['--recording', backup] : []));
    }
    try {
      await pane.startBridge();
      assert.equal((await record('A')).ok, false);
      packaged = true;
      assert.equal((await record('A', {}, false, false)).ok, false);
      for (platform of ['darwin', 'win32']) {
        for (const scene of ['A', 'B', 'C']) {
          for (let i = 0; i < 3; i++) {
            if (i === 1 && !(platform === 'win32' && scene === 'B')) launch = crypto.randomUUID();
            assert.equal((await record(scene, {}, i === 2 && scene !== 'C')).ok, true);
          }
        }
        if (platform === 'darwin') assert.deepEqual((await gate()).replay, ['A', 'B', 'C']);
      }
      assert.deepEqual((await gate()).replay, ['B', 'C']);
      launch = crypto.randomUUID();
      await record('B');
      assert.deepEqual((await gate()).replay, ['C']);
      await record('C', {}, true);
      assert.equal((await gate()).ok, true);
      const noBackup = await cli('gate', ledger, '--backup', join(home, 'missing-set'));
      assert.equal(noBackup.ok, false);
      assert.equal(noBackup.backup.rows.length, 3);
      assert.equal(noBackup.backup.rows.every((r: { replayReady: boolean }) => !r.replayReady), true);
      assert.equal((await record('A', { canaries: 1 })).ok, false);
      await record('A');
      await record('A');
      assert.deepEqual((await gate()).replay, ['A']);
      launch = crypto.randomUUID();
      await record('A');
      assert.equal((await gate()).ok, true);
      assert.equal((await record('A', { taps: 2 })).ok, false);
      assert.equal((await record('B', { modelCalls: 1 })).ok, false);
      assert.equal((await record('B', { seconds: 61 })).ok, false);
      assert.equal((await record('C', { secretFrames: 1 })).ok, false);
      assert.deepEqual((await gate()).replay, ['A', 'B', 'C']);
      assert.ok(!readFileSync(ledger, 'utf8').includes('private-marker'));
      assert.equal((await cli('gate', ledger, ledger)).ok, false);
      assert.equal((await record('D', { previewVerified: false })).ok, false);
      assert.equal((await record('D', { previewVerified: true })).ok, true);
      return { ok: true };
    } finally {
      pane.stopBridge();
      setDesktopBrowserDeps(null);
      rmSync(home, { recursive: true, force: true });
    }
  },
}];
