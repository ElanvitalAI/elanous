// FU-EDGE-RTCU-AUTO-CAPTURE-WINDOWS-LIVE-NEXT — Windows capture completion requires both encoded video and capture.md
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { replay } from '../desktop/rtcu-real-machine-spike.js';
import { runScenario, type ScenarioTransport } from '../../../land-graph/win-scenario-runner.js';
import type { SimWorldScenario } from '../types.js';

const HASH = '9dff50df08c635815f4b19da10f756605a34a79a48d4ba48712782502975a70e';
const IDS = ['install', 'first-window', 'no-wsl', 'doctor', 'atelier'] as const;
const PASS_ROWS = IDS.map(id => JSON.stringify({
  id,
  result: 'pass',
  sha256: HASH,
  ms: 31,
  ...(id === 'doctor' ? { rc: 0 } : {}),
  ...(id === 'install' ? { install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 29 } } : {}),
}));
const TIMELINE_STEPS = IDS.map((id, i) => ({
  id,
  result: 'pass',
  start_ms: i * 31,
  end_ms: (i + 1) * 31,
  frames: [i + 1, i + 1],
  masks: [],
}));

type PrepareFrames = (dir: string) => void;

function makeRun(root: string, pr: number, encodeVideo: (framesDir: string, outPath: string, fps: number) => boolean | Promise<boolean>, prepareFrames?: PrepareFrames) {
  let runDir = '';
  const base = replay(root, pr, PASS_ROWS);
  const input = {
    ...base,
    capture: true,
    encodeVideo,
    transport(alias: string, dir: string): ScenarioTransport {
      runDir = dir;
      const remote = base.transport(alias, dir);
      return {
        ...remote,
        async fetch(files) {
          if (files.includes('timeline.json')) {
            writeFileSync(join(dir, 'timeline.json'), JSON.stringify({ complete: true, steps: TIMELINE_STEPS }));
          } else {
            await remote.fetch(files);
            prepareFrames?.(dir);
          }
        },
      };
    },
  };
  return { input, dir: () => runDir };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-EDGE-RTCU-AUTO-CAPTURE-WINDOWS-LIVE-NEXT',
  title: 'Windows capture completion requires both encoded video and capture.md',
  async run(ctx) {
    const captureEntry = runScenario;
    const encode = async (_framesDir: string, outPath: string) => {
      writeFileSync(outPath, 'synthetic-mp4');
      return true;
    };

    // Keep the combined check typed against the declared result union, before individual assertions narrow it.
    function assertNeitherPassed() {
    assert.equal([videoMissingOutcome.result, documentMissingOutcome.result].includes('pass'), false, 'Neither omitted artifact may mark the run complete');
    }

    const valid = makeRun(ctx.universeRoot, 501, encode);
    const outcome = await captureEntry(valid.input);
    assert.equal(outcome.result, 'pass');
    assert(outcome.video?.endsWith('capture.mp4'), 'Expected capture.mp4 video path');
    assert.match(readFileSync(join(valid.dir(), 'capture.md'), 'utf8'), /Status: Complete\./);

    // C1: a missing encoded video refuses completion and publishes no document.
    const videoMissing = makeRun(ctx.universeRoot, 502, async () => false);
    const videoMissingOutcome = await captureEntry(videoMissing.input);
    assert.equal(videoMissingOutcome.result, 'fail', 'Missing encoded video must fail the run');
    assert.equal(videoMissingOutcome.reason, 'recording-unavailable');
    assert.equal(existsSync(join(videoMissing.dir(), 'capture.mp4')), false);
    assert.equal(existsSync(join(videoMissing.dir(), 'capture.md')), false);

    // C1: a present video does not make a run complete when capture.md cannot be written.
    const documentMissing = makeRun(ctx.universeRoot, 503, async () => true, dir => {
      writeFileSync(join(dir, 'capture.mp4'), 'synthetic-mp4');
      mkdirSync(join(dir, 'capture.md'));
    });
    const documentMissingOutcome = await captureEntry(documentMissing.input);
    assert.equal(documentMissingOutcome.result, 'fail', 'Missing capture.md must fail the run');
    assert.equal(documentMissingOutcome.reason, 'timeline');
    assert.equal(`${videoMissingOutcome.result}/${documentMissingOutcome.result}`, 'fail/fail', 'Omitting either encoded video or capture.md must prevent completion');
    assertNeitherPassed();
    assert.equal(captureEntry, runScenario, 'All capture cases use the same RTCU runScenario product entry');
    assert.equal(statSync(join(documentMissing.dir(), 'capture.mp4')).size > 0, true);
    assert.equal(existsSync(join(documentMissing.dir(), 'capture.md')) && statSync(join(documentMissing.dir(), 'capture.md')).isFile(), false);

    ctx.recorder.event('windows.capture.completion-edge', {
      valid: true,
      videoMissing: videoMissingOutcome.result,
      documentMissing: documentMissingOutcome.result,
      video: 'capture.mp4',
      document: 'capture.md',
    });
    ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3 });
    return { ok: true };
  },
}];
