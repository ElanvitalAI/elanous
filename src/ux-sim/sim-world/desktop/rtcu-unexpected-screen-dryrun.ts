import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { parse } from 'yaml';
import { runScenario } from '../../../land-graph/win-scenario-runner.js';
import type { SimWorldScenario } from '../types.js';
import { replay } from './rtcu-real-machine-spike.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-UNEXPECTED-SCREEN-DRYRUN',
  title: 'Failed Windows expectations draft one masked plan without input',
  async run(ctx) {
    const frame = await sharp({ create: { width: 2, height: 1, channels: 3, background: 'white' } }).png().toBuffer();
    const sha256 = createHash('sha256').update(frame).digest('hex');
    for (const [pr, mode, result, status, calls] of [
      [701, 'send', 'fail', 'draft', 1],
      [702, 'silent', 'timeout', 'unavailable', 1],
      [703, 'outside', 'fail', 'rejected', 1],
      [704, 'keyless', 'fail', 'needs-human', 0],
      [705, 'foreground', 'fail', 'unavailable', 0],
      [706, 'inspect', 'timeout', 'draft', 1],
    ] as const) {
      const rows = [
        { id: 'install', result: 'pass', install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 2 } },
        { id: 'first-window', result: 'pass' },
        { id: 'no-wsl', result },
      ];
      const input = replay(ctx.universeRoot, pr, rows.map(row => JSON.stringify({ ...row, ms: 5, sha256 })));
      const steps = rows.map(({ id }, i) => ({ id, start_ms: i * 5, end_ms: i * 5 + 5, frames: null, masks: [] }));
      Object.assign(steps[2], {
        snapshot_source: mode === 'foreground' ? 'foreground' : 'window',
        masks: [{ kind: 'password', rect: [10, 20, 11, 21] }],
        vision: { origin: [10, 20], tree: { role: 'Window', children: [{ role: 'Edit', value: 'private-value', children: [] }] } },
      });
      let dir = '', requests = 0, replayed = false;
      const inputs: string[] = [];
      const observed: unknown[] = [];
      const outcome = await runScenario({ ...input, transport(host, folder) {
        dir = folder;
        const device = input.transport(host, folder);
        return {
          async deploy(script, settings) {
            if (replayed) inputs.push('deploy');
            assert.equal(settings.capture?.vision, 'uia-v1');
            await device.deploy(script, settings);
          },
          async *run() {
            if (replayed) inputs.push('run');
            replayed = true;
            yield* device.run();
          },
          async stop() { return true; },
          async fetch(files) {
            for (const file of files) writeFileSync(join(folder, file), file === 'timeline.json'
              ? JSON.stringify({ reason: 'recording-unavailable', steps }) : frame);
          },
        };
      }, guardianVision: {
        available: () => mode !== 'keyless',
        async *chat(messages, options) {
          requests++;
          const content = messages[1].content;
          assert(Array.isArray(content) && content[0].type === 'text' && content[1].type === 'image');
          const pixels = await sharp(Buffer.from(content[1].base64, 'base64')).raw().toBuffer();
          observed.push([input.store.show(pr).map(r => r.result), JSON.parse(content[0].text), [...pixels], options?.tools]);
          if (mode === 'silent') await new Promise(() => {});
          yield mode === 'outside' ? '{"action":"click","x":2,"y":0}' :
            mode === 'inspect' ? '{"action":"inspect","x":1,"y":0}' : '{"action":"send","x":1,"y":0,"irreversible":false}';
        },
      } });
      assert.equal(outcome.result, 'fail');
      assert.equal(outcome.reason, result);
      assert.deepEqual(input.store.show(pr).map(r => [r.result, r.result === 'fail' && r.rows]), [['fail', '2 pass · 1 fail']]);
      assert.equal(outcome.plan?.status, status);
      assert.equal(requests, calls);
      assert.deepEqual(observed, calls ? [[['fail'], { failedExpectation: 'no-wsl', width: 2, height: 1,
        tree: { role: 'Window', children: [{ role: 'Edit', children: [] }] } }, [0, 0, 0, 255, 255, 255], undefined]] : []);
      const drafts = readdirSync(dir).filter(file => file.endsWith('.yaml'));
      assert.deepEqual(drafts, status === 'draft' ? ['vision-plan.draft.yaml'] : []);
      if (status === 'draft') assert.deepEqual(parse(readFileSync(join(dir, drafts[0]), 'utf8')), {
        schema: 1, after: 'no-wsl', approved: false, dryRun: true, action: mode, x: 1, y: 0, irreversible: mode === 'send',
      });
      // Only one recorded deploy/run is permitted. The planner gets no device and no tools.
      assert.deepEqual(inputs, []);
      ctx.recorder.event('desktop.expect.plan', { pr, receipt: outcome.receipt?.result, requests, drafts: drafts.length,
        realInputs: inputs.length, status: outcome.plan?.status });
    }
    return { ok: true };
  },
}];
