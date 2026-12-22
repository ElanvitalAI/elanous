import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../../video-pipeline/recipes/ffmpeg.js';
import { liveMotionTools } from '../../../browser-motion/session-video.js';
import type { SimWorldScenarioContext } from '../types.js';
import { sceneC } from './GOAL-BROWSER-SCENE-C-SIM-GREEN-PROOF.js';

const enabled = process.env.ELANOUS_BROWSER_MOTION_LIVE === '1'
  && run(process.env.ELANOUS_FFMPEG_BIN || 'ffmpeg', ['-version']).ok && run('ffprobe', ['-version']).ok;
test.skipIf(!enabled)('live Scene C decodes a real 30-second MP4 with distinct caption cuts', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'scene-c-live-'));
  try {
    const ctx = { universeRoot, seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await sceneC(ctx, undefined, liveMotionTools)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 240_000);
