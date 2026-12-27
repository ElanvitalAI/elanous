import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readMotionCapture as readCapture } from './onboarding-recording.js';

// Keep the actual reader while allowing the assertion's widened boolean fixture.
const readMotionCapture: (dir: string) => { ok: boolean; reason?: string } = readCapture;

// These are reader-level checks only: they do not assert storyboard ingestion.
test('capture reader refuses missing timeline, altered masked frame, and incomplete timeline', () => {
  const root = mkdtempSync(join(tmpdir(), 'motion-errors-'));
  try {
    const expected = { ok: false, reason: 'Capture timeline or masked frame is missing or invalid.' };
    const bytes = Buffer.from([0, 0, 0, 255]);
    const step = { start_ms: 0, end_ms: 100, frame: 'frames/000001.rgba', width: 1, height: 1,
      sourceSeq: 1, reason: 'Open', frameSha256: createHash('sha256').update(bytes).digest('hex') };
    const missing = join(root, 'missing');
    const altered = join(root, 'altered');
    const incomplete = join(root, 'incomplete');
    for (const dir of [missing, altered, incomplete]) mkdirSync(join(dir, 'frames'), { recursive: true });
    writeFileSync(join(altered, step.frame), Buffer.from([1, 0, 0, 255]));
    writeFileSync(join(altered, 'timeline.json'), JSON.stringify({ complete: true, steps: [step] }));
    writeFileSync(join(incomplete, step.frame), bytes);
    writeFileSync(join(incomplete, 'timeline.json'), JSON.stringify({ complete: false, steps: [step] }));
    for (const [name, dir] of [['missing', missing], ['altered', altered], ['incomplete', incomplete]]) {
      expect(readMotionCapture(dir), name).toEqual(expected);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
