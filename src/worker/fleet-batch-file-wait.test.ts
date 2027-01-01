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

test('mixed lane: a blocked new goal does not stop its repair', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mixed-repair-'));
  const file = 'src/shared.ts';
  const spawned: string[] = [];
  try {
    const policy = loadFleetBatchPolicy();
    const result = await runFleetBatch({
      goals: [{ id: 'fresh', goal: 'fresh', files: [file] }, { id: 'repair', goal: 'repair', files: [file], pr: 11 }],
      kind: 'subagent', owner: 'test', host: { hostname: 'synthetic', totalRamMb: 65536, freeRamMb: 65536, cpus: 16 },
      policy: { ...policy, refuseLocalOnHq: false, slotWait: { ...policy.slotWait!, maxMin: 0 } }, // 출처: #51576 immediate-timeout test boundary
      fileDoor: batchFileDoor(root, () => [{ number: 11, state: 'OPEN', files: [{ path: file }] }]),
      fleet: { spawn: async (input: { goal: string }) => { spawned.push(input.goal); throw Error('synthetic spawn'); }, collect: async () => null, stop: async () => ({ ok: true }) },
    } as unknown as RunFleetBatchInput);
    expect(spawned).toEqual(['repair']);
    expect(result.envelopes.map(e => [e.id, e.state])).toEqual([['fresh', 'refused'], ['repair', 'refused']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('repair spawns when another open PR owns the file but no job holds it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-overlap-'));
  const spawned: string[] = [];
  try {
    const policy = loadFleetBatchPolicy();
    const result = await runFleetBatch({
      goals: [{ id: 'repair', goal: 'repair', files: ['src/shared.ts'], pr: 11 }],
      kind: 'subagent', owner: 'test', host: { hostname: 'synthetic', totalRamMb: 65536, freeRamMb: 65536, cpus: 16 },
      policy: { ...policy, refuseLocalOnHq: false, slotWait: { ...policy.slotWait!, maxMin: 0 } }, // 출처: #51576 immediate-timeout test boundary
      fileDoor: batchFileDoor(root, () => [{ number: 12, state: 'OPEN', files: [{ path: 'src/shared.ts' }] }]),
      fleet: {
        spawn: async (input: { goal: string }) => { spawned.push(input.goal); return { ok: true, workerId: 'worker-1', driver: 'child-harness', selection: null }; },
        collect: async () => ({ workerId: 'worker-1', state: 'done', final: true, result: { ok: true, summary: 'repaired' }, tail: null, cleanup: null }),
        stop: async () => ({ ok: true }),
      },
    } as unknown as RunFleetBatchInput);
    expect(spawned).toEqual(['repair']);
    expect(result.envelopes.map(e => [e.id, e.state, e.summary])).toEqual([['repair', 'done', 'repaired']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// The repair proceeds despite an unreadable list, but still waits for a running lock.
test('repair batch waits on an unreadable PR list and a running file lock', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-unread-'));
  const file = 'src/shared.ts';
  const spawned: string[] = [];
  let readable = false;
  const door = batchFileDoor(root, () => { if (!readable) throw Error('synthetic read failure'); return []; });
  const policy = loadFleetBatchPolicy();
  const runRepair = () => runFleetBatch({ goals: [{ id: 'repair', goal: 'repair', files: [file], pr: 11 }],
    kind: 'subagent', owner: 'test', host: { hostname: 'synthetic', totalRamMb: 65536, freeRamMb: 65536, cpus: 16 },
    policy: { ...policy, refuseLocalOnHq: false, slotWait: { ...policy.slotWait!, maxMin: 0 } }, fileDoor: door, // 출처: #51576 immediate-timeout test boundary
    fleet: { spawn: async (input: { goal: string }) => { spawned.push(input.goal); throw Error('synthetic spawn'); }, collect: async () => null, stop: async () => ({ ok: true }) },
  } as unknown as RunFleetBatchInput);
  try {
    expect((await runRepair()).envelopes[0]!.summary).toContain('synthetic spawn');
    expect(spawned).toEqual(['repair']);
    const lock = await batchFileDoor(root, () => []).enter([{ files: [file] }]);
    expect(typeof lock).toBe('function');
    if (typeof lock !== 'function') throw Error(lock);
    try {
      const held = (await runRepair()).envelopes[0]!;
      expect(held.state).toBe('refused');
      expect(held.summary).toContain('running batch');
    } finally { lock(); }
    expect(spawned).toEqual(['repair']);
    expect((await runRepair()).envelopes[0]!.summary).toContain('synthetic spawn');
    readable = true;
    expect((await runRepair()).envelopes[0]!.summary).toContain('synthetic spawn');
    expect(spawned).toEqual(['repair', 'repair', 'repair']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
