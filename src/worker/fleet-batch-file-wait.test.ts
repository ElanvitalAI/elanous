import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetBatchPolicy, runFleetBatch, type RunFleetBatchInput } from './fleet-batch.js';
import { batchFileDoor } from './fleet-file-lanes.js';

async function run(openFor: number, signal?: AbortSignal, onSleep?: () => void) {
  const root = mkdtempSync(join(tmpdir(), 'file-wait-')); let clock = 0; const lines: string[] = [];
  const policy = loadFleetBatchPolicy();
  const file = 'src/held.ts';
  try {
    const result = await runFleetBatch({ goals: [{ id: 'one', goal: 'Edit the file.', files: [file] }], kind: 'subagent', owner: 'test',
      host: { hostname: 'synthetic', totalRamMb: 65536, freeRamMb: 65536, cpus: 16 }, signal,
      // 출처: #50160 — synthetic clock of this test
      policy: { ...policy, refuseLocalOnHq: false, slotWait: { ...policy.slotWait!, remeasureSec: 60, maxMin: 10 } },
      fileDoor: batchFileDoor(root, () => clock < openFor * 60_000 ? [{ number: 7, state: 'OPEN', files: [{ path: file }] }] : []),
      now: () => clock, sleep: async (ms: number) => { if (onSleep) { onSleep(); return new Promise<void>(() => {}); } clock += ms; },
      onProgress: (line: string) => { lines.push(line); },
      fleet: { spawn: async () => { throw Error('synthetic spawn'); }, collect: async () => null, stop: async () => ({ ok: true }) },
    } as unknown as RunFleetBatchInput);
    return { envelope: result.envelopes[0]!, lines };
  } finally { rmSync(root, { recursive: true, force: true }); }
}
test('a goal that waited names the file, the open PR and the minutes', async () => {
  const { envelope, lines } = await run(3);
  // 출처: #50160 — synthetic clock of this test
  expect(envelope.waited).toEqual([{ file: 'src/held.ts', by: 'open PR #7', minutes: 3 }]);
  expect(envelope.summary).toContain('synthetic spawn');
  expect(lines.some(l => l.startsWith('[waiting]') && l.includes('src/held.ts · open PR #7'))).toBe(true);
});
test('a wait that never ends is refused with the same facts', async () => {
  const { envelope } = await run(1000);
  // 출처: #50160 — synthetic clock of this test
  expect(envelope).toMatchObject({ state: 'refused', waited: [{ file: 'src/held.ts', by: 'open PR #7', minutes: 10 }] });
});
test('a goal that never waited has no wait row', async () => {
  expect((await run(0)).envelope.waited).toBeUndefined();
});
test('a stop during the wait ends the batch at once', async () => {
  const stop = new AbortController();
  const { envelope } = await run(1000, stop.signal, () => queueMicrotask(() => stop.abort()));
  expect(envelope.state).toBe('stopped');
}, 5000);
