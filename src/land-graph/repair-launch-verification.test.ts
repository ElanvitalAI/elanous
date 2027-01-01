import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LAUNCH_OUTCOME, LAUNCH_VERIFICATION, launchGroupGone, recordLaunchOutcome, verifyRepairLaunch } from './repair-launch-verification.js';

test('confirmed evidence is never downgraded or rewritten', () => {
  const dir = mkdtempSync(join(tmpdir(), 'launch-confirmed-'));
  try {
    writeFileSync(join(dir, 'batch.log'), '{"envelopes":[{"state":"done"}]}\n');
    verifyRepairLaunch(dir, 'first');
    const before = readFileSync(join(dir, LAUNCH_VERIFICATION), 'utf8');
    writeFileSync(join(dir, 'batch.log'), '');
    verifyRepairLaunch(dir, 'second');
    expect(readFileSync(join(dir, LAUNCH_VERIFICATION), 'utf8')).toBe(before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('unknown, foreign, malformed and live processes never prove a launch is gone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'launch-liveness-'));
  try {
    expect(launchGroupGone(dir)).toBe(false);
    writeFileSync(join(dir, LAUNCH_OUTCOME), JSON.stringify({ ok: true, pid: 99999999, host: 'another-host' }));
    expect(launchGroupGone(dir)).toBe(false);
    writeFileSync(join(dir, LAUNCH_OUTCOME), JSON.stringify({ ok: true, pid: -1 }));
    expect(launchGroupGone(dir)).toBe(false);
    recordLaunchOutcome(dir, { ok: true, pid: process.pid });
    expect(launchGroupGone(dir)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
