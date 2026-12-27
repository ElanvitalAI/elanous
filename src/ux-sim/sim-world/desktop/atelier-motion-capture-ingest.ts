import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readMotionCapture } from '../../../video-pipeline/onboarding-recording.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// These cases cover only the reader's rejection reasons. The product does not
// yet expose storyboard ingestion; do not treat these as storyboard outcomes.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-MOTION-CAPTURE-INGEST',
  title: 'Capture reader rejection reasons for missing and altered evidence',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'motion-ingest-'));
    try {
      const bytes = Buffer.from([0, 0, 0, 255]);
      const step = { start_ms: 0, end_ms: 100, frame: 'frames/000001.rgba', width: 1, height: 1,
        sourceSeq: 1, reason: 'Open', frameSha256: createHash('sha256').update(bytes).digest('hex') };
      const missing = join(root, 'missing');
      const altered = join(root, 'altered');
      for (const dir of [missing, altered]) mkdirSync(join(dir, 'frames'), { recursive: true });
      writeFileSync(join(missing, step.frame), bytes);
      writeFileSync(join(altered, step.frame), Buffer.from([1, 0, 0, 255]));
      writeFileSync(join(altered, 'timeline.json'), JSON.stringify({ complete: true, steps: [step] }));
      const cases = [
        { part: 'E1.2 timeline.json 누락 시 사유', event: missing, expect: 'Capture timeline or masked frame is missing or invalid.' },
        { part: 'E1.5 가림 검사 실패 프레임이 있을 때 사유', event: altered, expect: 'Capture timeline or masked frame is missing or invalid.' },
      ];
      const failures: string[] = [];
      for (const item of cases) {
        const result = readMotionCapture(item.event);
        const observed = result.ok ? null : result.reason;
        if (observed !== item.expect)
          failures.push(`${item.part}: expected ${JSON.stringify(item.expect)}, observed ${JSON.stringify(observed)}`);
      }
      if (failures.length) return simWorldFailure(failures.join('\u2028'));
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
