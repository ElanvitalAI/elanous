import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MotionRenderError, sessionToMotion } from './session-to-motion.js';
import type { MotionTools } from './session-video.js';

test('a missing local film tool leaves the redacted storyboard on the error', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'motion-missing-'));
  const tools: MotionTools = {
    ffmpeg: () => ({ ok: false, code: null, signal: null, out: '', err: 'ffmpeg not found' }),
    probeDuration: () => { throw new Error('unexpected probe'); },
  };
  try {
    let caught: unknown;
    try {
      await sessionToMotion({ id: 'recording', steps: [
        { id: 'open', sentence: 'Open the page' },
        { id: 'private', sentence: 'Private entry', secret: true },
      ] }, dir, true, tools);
    } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(MotionRenderError);
    const error = caught as MotionRenderError;
    expect(error.message).toContain('ffmpeg not found');
    expect(error.storyboard.shots.map(shot => shot.id)).toEqual(['open']);
    expect(existsSync(join(dir, 'video.mp4'))).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
