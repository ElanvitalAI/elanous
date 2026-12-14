import { test, expect } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPregateLightScript, runPregateLightJob } from './live.js';

// Source: #45676 receipt fixture. The in-process transport returns immediately.
const fixtureTimeoutMs = 1_000;

test('RED changed-tsc output is retained separately from focused output', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pregate-output-'));
  try {
    const head = 'a'.repeat(40);
    const job = { schema: 1, key: 'pregate-test', kind: 'pregate-light', by: 'test', params: { pr: '1', head }, status: 'running' as const, attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '', host: 'test' };
    const payload = { head, grade: 'L2', focused: [], steps: [{ name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 1 }], focusedRaw: '1 pass', changedTscRaw: 'Typecheck started\nTS2322: incompatible\nstderr diagnostic', failure: 'changed-tsc', failureTail: 'TS2322: incompatible\nstderr diagnostic' };
    const result = runPregateLightJob(job, { stateRoot: dir, seatState: dir, timeoutMs: fixtureTimeoutMs, ratchet: null, ensureCommit: () => ({ ok: true }), runRemote: () => ({ kind: 'done', rc: 1, stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify(payload)}\n__GATE_DESK_PREGATE_END__`, stderr: '' }) });
    expect('receiptPath' in result && result.receiptPath).toBeTruthy();
    const receiptPath = (result as { receiptPath: string }).receiptPath;
    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
    expect(receipt.failureTail).toBe('TS2322: incompatible\nstderr diagnostic');
    expect(readFileSync(join(receipt.rawDir, 'changed-tsc.raw'), 'utf8')).toBe('Typecheck started\nTS2322: incompatible\nstderr diagnostic');
    expect(readFileSync(join(receipt.rawDir, 'changed-tsc.failure.raw'), 'utf8')).toBe('TS2322: incompatible\nstderr diagnostic');
    expect(JSON.parse(readFileSync(join(receipt.rawDir, 'SUMMARY.json'), 'utf8')).failureTail).toBe('TS2322: incompatible\nstderr diagnostic');
    expect(readFileSync(join(receipt.rawDir, 'focused.raw'), 'utf8')).toBe('1 pass');
    expect(buildPregateLightScript()).toContain('failureTail');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('other failing stages are bounded and cannot write outside the receipt directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pregate-stage-'));
  try {
    const limit = 28_000; // Source: #45676 pregate-light policy contract.
    const head = 'b'.repeat(40);
    const suffix = ' final stderr';
    const expectedTail = 'x'.repeat(limit - suffix.length) + suffix;
    for (const [i, stage] of ['ratchet', '../escape'].entries()) {
      const job = { schema: 1, key: `stage-${i}`, kind: 'pregate-light', by: 'test', params: { pr: String(i + 1), head }, status: 'running' as const, attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '', host: 'test' };
      const output = 'x'.repeat(limit) + suffix;
      const payload = { head, steps: [{ name: stage, exit: 1 }], failure: stage, failureTail: output };
      const result = runPregateLightJob(job, { stateRoot: dir, seatState: dir, timeoutMs: fixtureTimeoutMs, ratchet: null, ensureCommit: () => ({ ok: true }), runRemote: () => ({ kind: 'done', rc: 1, stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify(payload)}\n__GATE_DESK_PREGATE_END__`, stderr: '' }) });
      const receipt = JSON.parse(readFileSync((result as { receiptPath: string }).receiptPath, 'utf8'));
      expect(receipt.failureTail).toBe(expectedTail);
      if (stage === 'ratchet') expect(readFileSync(join(receipt.rawDir, 'ratchet.raw'), 'utf8')).toBe(expectedTail);
      else expect(Object.keys(receipt.rawSha256)).toEqual([]);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
