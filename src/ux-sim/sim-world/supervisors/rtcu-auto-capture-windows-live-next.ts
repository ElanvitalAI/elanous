import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runScenario } from '../../../land-graph/win-scenario-runner.js';
import { captureReplay } from '../desktop/rtcu-auto-capture-docs-video.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic events cross the production runScenario entry point and its file transport.
// Process lifecycle edges (setsid, double-fork, sync-busy, reaper, Windows,
// inherited-fd): n/a; this slice adds no process creation or teardown.
export async function proveCaptureDocument(root: string) {
  const shot = captureReplay(root);
  const outcome = await runScenario(shot.input);
  assert.equal(outcome.result, 'partial');
  assert.deepEqual(shot.input.store.show(shot.input.pr), []);
  const document = readFileSync(join(shot.dir(), 'capture.md'), 'utf8');
  assert.match(document, /Status: Partial \(skipped steps\)\./);
  assert.match(document, /\| first-window \| pass \| 500 \| 1000 \|/);
  assert.match(document, /\| atelier \| skip \| 2000 \| 2000 \| None \|/);
  assert.match(document, /not an encoded video/);
  for (const [, link] of document.matchAll(/\]\(([^)]+)\)/g)) {
    assert(existsSync(join(shot.dir(), link)), 'Missing document artifact: ' + link);
  }
  assert.equal(readFileSync(join(shot.dir(), 'frames/00004.png'), 'utf8'), 'frame');

  // A fresh capture with an invalid frame range must not publish a shareable document.
  const broken = captureReplay(root);
  const transport = broken.input.transport;
  const failed = await runScenario({ ...broken.input, transport(alias, dir) {
    const remote = transport(alias, dir);
    return { ...remote, async fetch(files) {
      await remote.fetch(files);
      if (files.includes('timeline.json')) {
        const path = join(dir, 'timeline.json');
        const timeline = JSON.parse(readFileSync(path, 'utf8'));
        timeline.steps[0].frames = [0, 1];
        writeFileSync(path, JSON.stringify(timeline));
      }
    } };
  } });
  assert.equal(failed.reason, 'timeline');
  assert.equal(existsSync(join(broken.dir(), 'capture.md')), false);
  const stale = captureReplay(root, true);
  assert.equal((await runScenario(stale.input)).reason, 'stale-window');
  assert.equal(existsSync(join(stale.dir(), 'capture.md')), false);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-AUTO-CAPTURE-WINDOWS-LIVE-NEXT-PROOF',
  title: 'One validated recording produces one document; invalid recordings produce none',
  async run(ctx) {
    await proveCaptureDocument(ctx.universeRoot);
    ctx.recorder.event('windows.capture.document', { recording: 'validated', document: 'capture.md', invalidRejected: true });
    return { ok: true };
  },
}];
