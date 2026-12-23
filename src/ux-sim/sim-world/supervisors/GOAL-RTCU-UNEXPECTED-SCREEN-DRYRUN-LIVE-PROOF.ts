import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { parse } from 'yaml';
import { runScenario } from '../../../land-graph/win-scenario-runner.js';
import { winPolicy } from '../../../land-graph/win-real-machine.js';
import { replay } from '../desktop/rtcu-real-machine-spike.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-UNEXPECTED-SCREEN-DRYRUN-LIVE-PROOF',
  title: 'Live runner retains one unexpected-screen plan row and executes no recovery input',
  async run(ctx) {
    const frame = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } }).png().toBuffer();
    const sha256 = createHash('sha256').update(frame).digest('hex');
    const rows = [
      { id: 'install', result: 'pass', install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 1 } },
      { id: 'first-window', result: 'pass' },
      { id: 'no-wsl', result: 'fail' },
    ].map(row => ({ ...row, ms: 1, sha256 }));
    const input = replay(ctx.universeRoot, 196, rows.map(row => JSON.stringify(row)));
    let deploys = 0, runs = 0, requests = 0;
    const outcome = await runScenario({ ...input, dryRun: false, capture: true,
      transport(host, folder) {
        const device = input.transport(host, folder);
        return {
          async deploy(steps, settings) {
            deploys++;
            assert.equal(settings.capture?.vision, 'uia-v1');
            await device.deploy(steps, settings);
          },
          async *run() { runs++; yield* device.run(); },
          async stop() { return true; },
          async fetch(files) {
            for (const file of files) writeFileSync(join(folder, file), file === 'timeline.json'
              ? JSON.stringify({ reason: 'recording-unavailable', steps: rows.map((row, i) => ({
                id: row.id, start_ms: i, end_ms: i + 1, frames: null, masks: [], ...(row.result === 'fail' ? { snapshot_source: 'window' } : {}),
                vision: { origin: [0, 0], tree: { role: 'Window', children: [] } },
              })) }) : frame);
          },
        };
      },
      guardianVision: { available: () => true, async *chat(_messages, options) {
        requests++;
        assert.equal(options?.tools, undefined);
        // The failure receipt must exist before any recovery planning.
        assert.deepEqual(input.store.show(input.pr).map(row => row.result), ['fail']);
        yield '{"action":"click","x":1,"y":1,"approved":true}';
      } },
    });
    assert.equal(outcome.result, 'fail');
    assert.deepEqual([deploys, runs, requests], [1, 1, 1]);
    assert(outcome.planLog && outcome.log);
    const root = join(ctx.universeRoot, winPolicy().receipt_dir);
    const row = JSON.parse(readFileSync(join(root, outcome.planLog), 'utf8'));
    assert.deepEqual(row, { after: 'no-wsl', dryRun: true, executed: 0, status: 'draft',
      file: 'vision-plan.draft.yaml', irreversible: true });
    const draft = parse(readFileSync(join(root, outcome.planLog, '..', row.file), 'utf8'));
    assert.deepEqual(draft, { schema: 1, after: 'no-wsl', approved: false, dryRun: true,
      action: 'click', x: 1, y: 1, irreversible: true });
    const receipt = input.store.show(input.pr)[0];
    assert(receipt.result === 'fail');
    assert.equal(receipt.logSha256, createHash('sha256').update(readFileSync(join(root, outcome.log))).digest('hex'));
    ctx.recorder.event('rtcu.unexpected-screen.dryrun-live', { live: runs, executed: runs - 1,
      planRows: 1, status: row.status, receipt: receipt.result });
    return { ok: true };
  },
}];
