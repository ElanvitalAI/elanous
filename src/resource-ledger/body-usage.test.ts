import { test, expect } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cgroupBodyUsage, scratchBodyGib, treeBodyUsage } from './body-usage.js';
test('exclusive cgroup keeps exited descendant peak and CPU; missing evidence is not zero', () => {
  const dir = mkdtempSync(join(tmpdir(), 'body-cost-cgroup-'));
  try {
    writeFileSync(join(dir, 'memory.current'), String(1024 ** 3));
    writeFileSync(join(dir, 'memory.peak'), String(3 * 1024 ** 3));
    writeFileSync(join(dir, 'cpu.stat'), 'usage_usec 2000000\n');
    expect(cgroupBodyUsage(dir)).toEqual({ gib: 1, peakGib: 3, cpuSeconds: 2, scratchGib: null });
    expect(scratchBodyGib(dir)).not.toBeNull();
    rmSync(join(dir, 'cpu.stat'));
    expect(cgroupBodyUsage(dir)).toBeNull();
    expect(treeBodyUsage(-1)).toBeNull();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
