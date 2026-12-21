import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './COEVO-MOTION-ONBOARDING-SET.js';

test.each([1, 2])('Onboarding set and replay failure, seed %i', async seed => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'onboarding-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, seed, engine: 'graph', recorder: { event() {} } } as never))
      .toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60000);

import { ffmpeg } from '../../../video-pipeline/recipes/ffmpeg.js';
import { inspectOnboarding } from '../../../video-pipeline/onboarding-recording.js';

test('QC rejects black frames, silent audio and incorrect duration', () => {
  const dir = mkdtempSync(join(tmpdir(), 'motion-qc-'));
  try {
    const file = join(dir, 'test.mp4');
    for (const [color, sound, seconds] of [['black', 'sine', 1], ['white', 'anullsrc', 1], ['white', 'sine', 2]] as const) {
      expect(ffmpeg(['-f', 'lavfi', '-i', 'color=' + color, '-f', 'lavfi', '-i', sound, '-t', '1', file]).ok).toBe(true);
      expect(() => inspectOnboarding(file, seconds)).toThrow('Onboarding QC failed');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
