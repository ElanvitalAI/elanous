import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runBrowserScene, type BrowserSceneExecution } from '../../../browser-shared/browser-run-scene.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-SCENE-C-REAL-1X',
  title: 'Scene C real browser run on mba',
  async run(ctx) {
    const receiptDir = join(ctx.universeRoot, 'scene-c-receipts');
    const hosts = ['mba-primary', 'mba-backup'];
    let cut = true;
    const execute = async (_host: string): Promise<BrowserSceneExecution> => {
      if (cut) {
        cut = false;
        return { session: 'lost', recording: 'backed-up', read: { status: 'ok', answer: 'canvas-ready', line: 'ok' }, frames: [] };
      }
      return {
        session: 'preserved', recording: 'backed-up',
        read: { status: 'ok', answer: 'canvas-ready', line: 'ok' },
        frames: [{ handle: 'frame-handle-1' }],
      };
    };
    const run = () => runBrowserScene({
      runId: 'scene-c-real-mba', receiptDir, hosts,
      probeHost: async (host, signal) => { if (signal.aborted) return false; return host === 'mba-backup'; },
      execute,
      mode: 'real', installedBuildSignatureVerified: true,
    });

    const cutResult = await run();
    assert.equal(cutResult.ok, false, 'A restart with a lost session must be RED');
    assert.equal(cutResult.receiptCount, 0, 'A lost session must not issue a receipt');

    const concurrent = await Promise.all([run(), run()]);
    const success = concurrent.find(result => result.ok);
    assert.ok(success, 'The next ledger host must complete the real run');
    assert.equal(success.receiptCount, 1, 'C1: exactly one real-run receipt');
    assert.equal(success.secretFrames, 0, 'C1: zero secret frames');
    assert.equal(success.selectedHostIndex, 1, 'E1: host failure selects the next world-ledger host');
    assert.equal(concurrent.filter(result => result.ok).length, 2, 'Concurrent retries converge on one receipt');

    const repeated = await run();
    assert.equal(repeated.ok, true, 'Repeating an issued run must reuse the receipt');
    assert.equal(repeated.ran, false, 'Repeating an issued run must not execute the browser twice');
    assert.equal(readdirSync(receiptDir).filter(file => file.endsWith('.receipt.json')).length, 1, 'Receipt ledger has one row');

    const receipt = readFileSync(join(receiptDir, 'scene-c-real-mba.receipt.json'), 'utf8');
    assert.equal(receipt.includes('mba-primary'), false, 'Receipt does not expose a host literal');
    assert.equal(receipt.includes('"secret":'), false, 'Receipt does not expose a secret value');
    assert.equal(receipt.includes('customer'), false, 'Receipt does not expose a customer name');
    assert.equal(receipt.includes('shadow'), false, 'U1: no shadow-mode receipt');
    assert.equal(JSON.parse(receipt).installedBuildSignatureVerified, true, 'U1: installed-build signature is verified');

    const recordingFailure = await runBrowserScene({
      runId: 'scene-c-recording-failure', receiptDir, hosts: ['mba-backup'],
      probeHost: async () => true,
      execute: async () => ({ session: 'preserved', recording: 'failed', read: { status: 'ok', answer: 'canvas-ready', line: 'ok' }, frames: [] }),
      mode: 'real', installedBuildSignatureVerified: true,
    });
    assert.equal(recordingFailure.ok, false, 'Recording failure must remain RED');
    assert.equal(recordingFailure.receiptCount, 0, 'Recording failure must not manufacture a receipt');

    const failedRead = await runBrowserScene({
      runId: 'scene-c-broken-read', receiptDir, hosts: ['mba-backup'],
      probeHost: async () => true,
      execute: async () => ({ session: 'preserved', recording: 'backed-up', read: { status: 'broken', answer: 'unknown', line: 'broken' }, frames: [] }),
      mode: 'real', installedBuildSignatureVerified: true,
    });
    assert.equal(failedRead.ok, false, 'A broken read must not become success');
    assert.equal(failedRead.receiptCount, 0, 'A broken read must not issue a receipt');

    ctx.recorder.event('browser.scene.receipt', { scene: 'C', hostIndex: 1, receiptCount: 1, secretFrames: 0, shadow: false });
    return { ok: true };
  },
}];
