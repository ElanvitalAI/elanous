import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { memoryFingerprint } from '../../../kit/chaos-drill/executor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-RUNTIME-GAPS-FROM-CHAOS',
  title: 'Chaos drill recognizes a lesson corrected without changing its byte length',
  async run(ctx) {
    const lesson = join(ctx.universeRoot, 'lesson.jsonl');
    const absent = memoryFingerprint([lesson]);
    writeFileSync(lesson, '{"grade":"auto"}\n');
    const first = memoryFingerprint([lesson]);
    writeFileSync(lesson, '{"grade":"held"}\n');
    const corrected = memoryFingerprint([lesson]);
    const stable = memoryFingerprint([lesson]);
    ctx.recorder.event('chaos.memory-correction', { changed: corrected !== first, stable: stable === corrected, newlyPresent: first !== absent });
    return first !== absent && corrected !== first && stable === corrected
      ? { ok: true }
      : { ok: false, reason: 'lesson-correction-invisible', diff: 'a same-size correction must change the memory fingerprint' };
  },
}];
