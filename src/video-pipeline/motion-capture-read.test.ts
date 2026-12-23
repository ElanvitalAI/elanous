import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readMotionCapture, writeMotionTracks } from './onboarding-recording.js';

test('reads completed masked tracks and rejects missing, incomplete or altered evidence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'motion-read-'));
  try {
    expect(readMotionCapture(dir).ok).toBe(false);
    mkdirSync(join(dir, 'frames'));
    const pixels = Buffer.from([1, 2, 3, 255]);
    writeFileSync(join(dir, 'frames/000001.rgba'), pixels);
    const step = { start_ms: 0, end_ms: 100, frame: 'frames/000001.rgba', width: 1, height: 1, sourceSeq: 1,
      reason: 'Open menu', frameSha256: createHash('sha256').update(pixels).digest('hex') };
    writeMotionTracks(dir, 'run', 'shot', [step], true);
    expect(readMotionCapture(dir)).toEqual({ ok: true, steps: [step] });
    expect(readMotionCapture(dir)).toEqual({ ok: true, steps: [step] });
    writeFileSync(join(dir, 'frames/000001.rgba'), Buffer.from([0, 0, 0, 0]));
    expect(readMotionCapture(dir).ok).toBe(false);
    writeFileSync(join(dir, 'timeline.json'), JSON.stringify({ complete: false, steps: [step] }));
    expect(readMotionCapture(dir).ok).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
