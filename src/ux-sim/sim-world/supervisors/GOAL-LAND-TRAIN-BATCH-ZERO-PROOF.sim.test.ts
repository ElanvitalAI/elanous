import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { trainBundleLine } from '../../../fed-state/fed-cli.js';
import { now } from './GOAL-LAND-TRAIN-BATCH-ZERO-PROOF.js';

test('six GREEN arrivals across serve restarts retain busy time and sample state', () => {
  const dir = mkdtempSync(join(tmpdir(), 'train-serve-'));
  try {
    const file = join(dir, 'train.jsonl');
    const serve = (start: number, end: number) => {
      const scene = join(import.meta.dir, 'GOAL-LAND-TRAIN-BATCH-ZERO-PROOF.ts');
      const child = Bun.spawnSync([process.execPath, scene, file, String(start), String(end)], { timeout: 10_000 }); // 출처: #48234 two child runs share the 25 s test budget with 5 s for assertions.
      expect(child.exitCode, child.stderr.toString()).toBe(0);
    };
    serve(0, 3);
    const early = trainBundleLine(new Date(now), 1, file);
    serve(3, 6);
    const out = trainBundleLine(new Date(now), 1, file);
    // First take starts five minutes early. Ten minutes overlap, plus five one-minute runs.
    expect(out?.kpi.flow).toEqual({ takes: 5, carsPerTake: 1, oneCarTakeShare: 1, greenIntakePerHour: 5, idleShare: 0.75 });
    expect(out?.line).toContain('train idle 75%');
    expect(out?.line).toContain('sample ok');
    expect(early?.line).toContain('insufficient-sample 2<3');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 25000);
