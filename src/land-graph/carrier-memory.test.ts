import { describe, expect, test } from 'bun:test';
import { readCarrierMemoryMb } from './carrier-memory.js';

const sample = (pageSize: number, free: number, inactive: number, speculative: number) =>
  `Mach Virtual Memory Statistics: (page size of ${pageSize} bytes)\nPages free: ${free}.\nPages inactive: ${inactive}.\nPages speculative: ${speculative}.\n`;

describe('carrier memory observation', () => {
  test('counts free, inactive and speculative pages at the reported page size', () => {
    expect(readCarrierMemoryMb(() => ({ status: 0, stdout: sample(16384, 64, 128, 64) }))).toBe(4);
  });

  test('rounds down to whole MiB', () => {
    expect(readCarrierMemoryMb(() => ({ status: 0, stdout: sample(4096, 256, 1, 0) }))).toBe(1);
  });

  test('does not treat incomplete or failed observations as available memory', () => {
    for (const stdout of ['', 'Mach Virtual Memory Statistics: (page size of 4096 bytes)\nPages free: 10.\nPages inactive: 20.\n', sample(0, 1, 2, 3)]) {
      expect(readCarrierMemoryMb(() => ({ status: 0, stdout }))).toBeNull();
    }
    expect(readCarrierMemoryMb(() => ({ status: 1, stdout: sample(4096, 1, 2, 3) }))).toBeNull();
    expect(readCarrierMemoryMb(() => { throw new Error('unreachable'); })).toBeNull();
  });
});
