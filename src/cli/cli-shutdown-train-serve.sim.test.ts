import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probeTrainServeShutdown, shutdownFixture } from '../ux-sim/sim-world/supervisors/train-serve-shutdown-watchdog.js';

test.skipIf(process.platform === 'win32').each([
  ['cli', shutdownFixture.queueLine],
  ['worker', [shutdownFixture.heldLine, shutdownFixture.queueLine].join('\n')],
] as const)('SIGTERM stops blocked train serve (%s) and preserves its queue', async (mode, expectedQueue) => {
  const root = mkdtempSync(join(tmpdir(), 'train-serve-shutdown-'));
  try {
    const result = await probeTrainServeShutdown(root, mode);
    expect(result.queue).toBe(expectedQueue + '\n');
    expect(result.code).toBe(result.expectedCode);
    expect(result.elapsedMs).toBeLessThanOrEqual(shutdownFixture.graceMs);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, shutdownFixture.testTimeoutMs);
