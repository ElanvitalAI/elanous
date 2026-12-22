import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchVerificationScene } from './GOAL-IMMUNE-LAUNCH-VERIFY-AFTER-HANDOFF-PROOF.js';
import { recordLaunchOutcome, verifyRepairLaunch, LAUNCH_VERIFICATION } from '../../../land-graph/repair-launch-verification.js';
import { readRepairAttempt } from '../../../land-graph/repair-attempt.js';

test('handoff failure is verified and relaunched through the real owner handlers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'launch-proof-'));
  try { expect(await launchVerificationScene(root)).toMatchObject({ launches: 2, first: 'not-launched', next: 'confirmed' }); }
  finally { rmSync(root, { recursive: true, force: true }); }
});

test('quiet, malformed and unreadable evidence never authorizes a retry; batch result wins', () => {
  const root = mkdtempSync(join(tmpdir(), 'launch-evidence-'));
  const batch = 'rro-123-aaaaaaaa-20261221000000', dir = join(root, batch);
  mkdirSync(dir);
  const at = '2026-12-21T00:00:00Z';
  try {
    writeFileSync(join(dir, 'batch.log'), '');
    recordLaunchOutcome(dir, { ok: true, pid: 42 });
    verifyRepairLaunch(dir, at);
    expect(JSON.parse(readFileSync(join(dir, LAUNCH_VERIFICATION), 'utf8')).status).toBe('unconfirmed');
    expect(readRepairAttempt(root, batch)?.kind).toBe('running');
    writeFileSync(join(dir, 'launch-outcome.json'), '{broken');
    expect(readRepairAttempt(root, batch)?.kind).toBe('running');
    recordLaunchOutcome(dir, { ok: false, detail: 'spawn refused' });
    writeFileSync(join(dir, 'batch.log'), JSON.stringify({ envelopes: [{ state: 'done', summary: 'finished' }] }));
    verifyRepairLaunch(dir, at);
    expect(readRepairAttempt(root, batch)?.kind).toBe('done');
    expect(JSON.parse(readFileSync(join(dir, LAUNCH_VERIFICATION), 'utf8')).status).toBe('confirmed');
    rmSync(join(dir, 'batch.log')); mkdirSync(join(dir, 'batch.log'));
    expect(readRepairAttempt(root, batch)?.kind).toBe('running');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
// proc-lifecycle setsid/double-fork/sync-busy/reaper/windows/inherited-fd: n/a.
// This slice consumes explicit spawn outcomes; it neither changes process ownership nor infers death from silence.
