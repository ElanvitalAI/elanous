// Exercise the shipped photo trigger and release tail against isolated external devices.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerTriggerCommands } from '../../../loops/trigger-cli.js';
import { listGraphRuns } from '../../../graph-runner/runner.js';
import { runRelease } from '../desktop/ATELIER-MOTION-RELEASE-TAIL.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MOTION-RUNS-BY-SCHEDULE-REST-C1',
  title: 'Scheduled product photo delivers a private draft',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'product');
    const state = join(root, 'state');
    const folder = join(root, 'photos');
    mkdirSync(folder, { recursive: true });
    mkdirSync(state, { recursive: true, mode: 0o700 });
    mkdirSync(join(root, 'graphs/policies'), { recursive: true });
    mkdirSync(join(root, 'graphs/atelier-storyboard'), { recursive: true });
    writeFileSync(join(root, 'graphs/policies/atelier-storyboard.yaml'), `product_photo_folder: ${folder}\nscheduled_budget_usd: null\nscheduled_daily_budget_usd: null\n`);
    cpSync(join(import.meta.dir, '../../../../graphs/atelier-storyboard/scheduled-photo.yaml'), join(root, 'graphs/atelier-storyboard/scheduled-photo.yaml'));
    writeFileSync(join(root, 'graphs/atelier-storyboard/recipes.yaml'), '{}\n');
    writeFileSync(join(folder, 'product.png'), 'synthetic product photo');
    const drafts: Array<{ file: string; caption: string }> = [];
    let delivered!: () => void;
    const delivery = new Promise<void>(resolve => { delivered = resolve; });
    const tick = async () => {
      const command = new Command();
      registerTriggerCommands(command, { root, stateRoot: state, now: () => new Date('2026-01-01T00:00:00Z'), hqGate: null, isolate: null, launcher: null,
        productStoryboardDevices: {
          ownerId: '111',
          runner: async () => { throw new Error('Paid runner must not run without an approved limit'); },
          render: async () => ({ outcome: 'ok', master: 'draft.mp4', subtitles: 'draft.srt' }),
          message: async () => {},
          draft: async (file, caption) => { drafts.push({ file, caption }); delivered(); },
        },
      });
      await command.parseAsync(['trigger', 'tick', '--json'], { from: 'user' });
      assert.ok(!process.exitCode, 'trigger tick must succeed');
    };
    await tick();
    await Promise.race([delivery, Bun.sleep(10000).then(() => { throw new Error('Draft was not delivered'); })]);
    await tick();
    await Bun.sleep(200);
    assert.equal(drafts.length, 1, 'a photo must deliver one draft, even after another tick');
    assert.equal(drafts[0]?.file, 'draft.mp4');
    assert.match(drafts[0]?.caption ?? '', /Product film · 15s/);
    const runs = listGraphRuns(state).runs;
    assert.equal(runs[0]?.graphId, 'atelier-storyboard-scheduled-photo');
    assert.equal(runs.length, 1);
    assert.equal(runs[0]?.status, 'done');
    const release = await runRelease(ctx, false);
    assert.equal(release.ok, true, 'the existing release tail must still deliver its private draft');
    ctx.recorder.event('scheduled-photo-delivered', { drafts: drafts.length, graphRuns: runs.length });
    return { ok: true };
  },
}];
