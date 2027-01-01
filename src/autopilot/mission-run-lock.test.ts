import { describe, it, expect, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, existsSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  runLockPath, runLockKey, isRunLockActive, acquireRunLock, releaseRunLock,
  readOverlapRecords, overlapRecordsPath, type OverlapRecord,
  readHqBranchRecords, admitMissionBranch, branchOverrideFromEnv,
} from './mission-run-lock.js';

let dirs: string[] = [];
function tmp(): string { const d = mkdtempSync(join(tmpdir(), 'runlock-')); dirs.push(d); return d; }
afterEach(() => { for (const d of dirs) { try { rmSync(d, { recursive: true, force: true }); } catch { /* */ } } dirs = []; });

describe('mission-run-lock', () => {
  it('acquire → active → release 주기', () => {
    const baseDir = tmp();
    expect(isRunLockActive('m1', { baseDir })).toBe(false);
    expect(acquireRunLock('m1', { baseDir, pid: 111, isAlive: () => true })).toBe(true);
    expect(existsSync(runLockPath('m1', { baseDir }))).toBe(true);
    expect(isRunLockActive('m1', { baseDir, isAlive: () => true })).toBe(true);
    releaseRunLock('m1', { baseDir });
    expect(isRunLockActive('m1', { baseDir })).toBe(false);
  });

  it('살아있는 락 보유 중 재획득 거부(single-flight)', () => {
    const baseDir = tmp();
    expect(acquireRunLock('m1', { baseDir, pid: 111, isAlive: () => true })).toBe(true);
    expect(acquireRunLock('m1', { baseDir, pid: 222, isAlive: () => true })).toBe(false); // 다른 프로세스 거부
  });

  it('stale 락(죽은 pid) 자동 청소 후 재획득 허용', () => {
    const baseDir = tmp();
    writeFileSync(runLockPath('m1', { baseDir }), '99999'); // 죽은 pid 를 수동으로 심음
    // isAlive=false → stale 로 판정·청소.
    expect(isRunLockActive('m1', { baseDir, isAlive: () => false })).toBe(false);
    expect(existsSync(runLockPath('m1', { baseDir }))).toBe(false); // 청소됨
    expect(acquireRunLock('m1', { baseDir, pid: 1, isAlive: () => false })).toBe(true);
  });

  it('refuses an incomplete lock instead of overwriting a possible owner', () => {
    const baseDir = tmp();
    const path = runLockPath('m1', { baseDir });
    writeFileSync(path, '');
    expect(acquireRunLock('m1', { baseDir })).toBe(false);
    expect(existsSync(path)).toBe(true);
    writeFileSync(path, '123broken');
    expect(isRunLockActive('m1', { baseDir })).toBe(true);
    expect(acquireRunLock('m1', { baseDir })).toBe(false);
  });

  it('refuses a run when the existing lock is malformed or unreadable', () => {
    const baseDir = tmp();
    writeFileSync(runLockPath('m1', { baseDir }), 'unknown');
    expect(isRunLockActive('m1', { baseDir })).toBe(true);
    expect(acquireRunLock('m1', { baseDir })).toBe(false);
    expect(isRunLockActive('m2', { baseDir: join(baseDir, 'missing', 'child') })).toBe(false);
    writeFileSync(runLockPath('m1', { baseDir }), '123');
    expect(isRunLockActive('m1', { baseDir, isAlive: () => { throw new Error('unknown'); } })).toBe(true);
  });

  it('서로 다른 미션은 독립 락', () => {
    const baseDir = tmp();
    expect(acquireRunLock('mA', { baseDir, isAlive: () => true })).toBe(true);
    expect(acquireRunLock('mB', { baseDir, isAlive: () => true })).toBe(true); // 독립
  });

  it('rejects overlapping run with empty or whitespace-only reason and records nothing', () => {
    const baseDir = tmp();
    expect(acquireRunLock('m1', { baseDir, pid: 111, isAlive: () => true })).toBe(true);
    expect(acquireRunLock('m1', { baseDir, pid: 222, isAlive: () => true, overlapReason: '' })).toBe(false);
    expect(acquireRunLock('m1', { baseDir, pid: 222, isAlive: () => true, overlapReason: '   \t\n ' })).toBe(false);
    expect(readOverlapRecords({ baseDir })).toEqual([]);
  });

  it('allows intentional overlap with explicit reason, records it, and keeps lock until all holders release', () => {
    const baseDir = tmp();
    const seen: OverlapRecord[] = [];
    const fixedNow = () => new Date('2026-12-28T23:00:00.000Z');
    expect(acquireRunLock('m1', { baseDir, pid: 111, isAlive: () => true, now: fixedNow })).toBe(true);
    expect(acquireRunLock('m1', {
      baseDir,
      pid: 222,
      isAlive: () => true,
      overlapReason: '  urgent hotfix verification  ',
      now: fixedNow,
      onOverlap: (r) => seen.push(r),
    })).toBe(true);

    const records = readOverlapRecords({ baseDir });
    expect(records).toEqual([{
      missionId: 'm1',
      pid: 222,
      reason: 'urgent hotfix verification',
      activePids: [111],
      at: '2026-12-28T23:00:00.000Z',
    }]);
    expect(seen).toEqual(records);

    // First holder exits; second holder (222) still keeps the lock active.
    releaseRunLock('m1', { baseDir, pid: 111 });
    expect(isRunLockActive('m1', { baseDir, isAlive: () => true })).toBe(true);
    expect(acquireRunLock('m1', { baseDir, pid: 333, isAlive: () => true })).toBe(false);

    // Second holder exits; lock is now released.
    releaseRunLock('m1', { baseDir, pid: 222 });
    expect(isRunLockActive('m1', { baseDir, isAlive: () => true })).toBe(false);
  });

  it('enforces one-per-goal across different missionIds unless an explicit reason is provided', () => {
    const baseDir = tmp();
    expect(acquireRunLock('m1', { baseDir, pid: 111, goal: 'ship release 0.4.32', isAlive: () => true })).toBe(true);

    // Different missionId, same goal (even with surrounding whitespace), no reason -> rejected, no stray m2 lock.
    expect(acquireRunLock('m2', { baseDir, pid: 222, goal: '  ship release 0.4.32  ', isAlive: () => true })).toBe(false);
    expect(existsSync(runLockPath('m2', { baseDir }))).toBe(false);

    // Different missionId, same goal, explicit reason -> allowed and recorded with goal.
    expect(acquireRunLock('m2', {
      baseDir,
      pid: 222,
      goal: 'ship release 0.4.32',
      overlapReason: 'canary rerun alongside primary',
      isAlive: () => true,
      now: () => new Date('2026-12-28T23:05:00.000Z'),
    })).toBe(true);

    expect(readOverlapRecords({ baseDir })).toEqual([{
      missionId: 'm2',
      goal: 'ship release 0.4.32',
      pid: 222,
      reason: 'canary rerun alongside primary',
      activePids: [111],
      at: '2026-12-28T23:05:00.000Z',
    }]);

    // Releasing m1 leaves goal lock active for m2; releasing m2 clears it.
    releaseRunLock('m1', { baseDir, pid: 111, goal: 'ship release 0.4.32' });
    expect(isRunLockActive('m-other', { baseDir, goal: 'ship release 0.4.32', isAlive: () => true })).toBe(true);
    releaseRunLock('m2', { baseDir, pid: 222, goal: 'ship release 0.4.32' });
    expect(isRunLockActive('m-other', { baseDir, goal: 'ship release 0.4.32', isAlive: () => true })).toBe(false);
  });

  it('prunes dead holder while preserving live holder and skips corrupt overlap log lines', () => {
    const baseDir = tmp();
    const alive = new Set([222]);
    const isAlive = (pid: number) => alive.has(pid);
    expect(acquireRunLock('m1', { baseDir, pid: 111, isAlive: () => true })).toBe(true);
    expect(acquireRunLock('m1', { baseDir, pid: 222, overlapReason: 'second runner', isAlive: () => true })).toBe(true);

    // 111 is now dead, 222 is alive.
    expect(isRunLockActive('m1', { baseDir, isAlive })).toBe(true);
    // 222 dies too -> lock cleaned.
    alive.clear();
    expect(isRunLockActive('m1', { baseDir, isAlive })).toBe(false);

    // Corrupt lines in overlaps.jsonl are ignored.
    appendFileSync(overlapRecordsPath({ baseDir }), 'not-json\n{"missionId":"m1","reason":""}\n');
    expect(readOverlapRecords({ baseDir }).length).toBe(1);
  });

  it('same goal and branch has one atomic claim across server processes', () => {
    const baseDir = tmp();
    const claim = runLockKey('goal-1', 'fleet/goal-1');
    expect(acquireRunLock(claim, { baseDir, pid: 111, isAlive: () => true })).toBe(true);
    expect(acquireRunLock(runLockKey('goal-1', 'fleet/goal-1'), { baseDir, pid: 222, isAlive: () => true })).toBe(false);
    expect(acquireRunLock(runLockKey('goal-1', 'fleet/other'), { baseDir, pid: 222, isAlive: () => true })).toBe(true);
    releaseRunLock(claim, { baseDir });
    expect(acquireRunLock(claim, { baseDir, pid: 222, isAlive: () => true })).toBe(true);
  });

  it('blocks cross-server duplicate branch from HQ ledger/inbox unless override has a non-empty reason', () => {
    const hqDir = tmp();
    writeFileSync(join(hqDir, 'ledger.json'), JSON.stringify({
      batches: {
        'mission-m1': { id: 'mission-m1', host: 'spot-1', state: 'placed', missionId: 'm1', adopted: { branch: 'fleet/shared' } },
        'mission-old': { id: 'mission-old', host: 'spot-1', state: 'harvested', missionId: 'm-old', adopted: { branch: 'fleet/ended' } },
      },
      goals: {},
    }));
    writeFileSync(join(hqDir, 'mission-inbox.jsonl'), [
      JSON.stringify({ missionId: 'm-old', host: 'spot-1', branch: 'fleet/ended' }),
      JSON.stringify({ missionId: 'm2', host: 'spot-3', branch: 'fleet/inbox-only' }),
    ].join('\n') + '\n');

    const blocked = admitMissionBranch({ branch: 'fleet/shared', host: 'spot-2', missionId: 'm9', hqDir });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.code).toBe('duplicate-branch');

    const inboxBlocked = admitMissionBranch({ branch: 'fleet/inbox-only', host: 'spot-2', missionId: 'm9', hqDir });
    expect(inboxBlocked.ok).toBe(false);

    const endedAllowed = admitMissionBranch({ branch: 'fleet/ended', host: 'spot-2', missionId: 'm9', hqDir });
    expect(endedAllowed).toEqual({ ok: true, overridden: false });

    const sameMissionAllowed = admitMissionBranch({ branch: 'fleet/shared', host: 'spot-1', missionId: 'm1', hqDir });
    expect(sameMissionAllowed).toEqual({ ok: true, overridden: false });

    const emptyOverride = admitMissionBranch({ branch: 'fleet/shared', host: 'spot-2', missionId: 'm9', hqDir, override: true, overrideReason: '   ' });
    expect(emptyOverride.ok).toBe(false);
    if (!emptyOverride.ok) expect(emptyOverride.code).toBe('override-reason-required');

    const validOverride = admitMissionBranch({ branch: 'fleet/shared', host: 'spot-2', missionId: 'm9', hqDir, override: true, overrideReason: 'coordinated hotfix' });
    expect(validOverride.ok).toBe(true);
    if (validOverride.ok && validOverride.overridden) {
      expect(validOverride.reason).toBe('coordinated hotfix');
      expect(validOverride.conflict.host).toBe('spot-1');
    }
  });

  it('fails closed when HQ branch records are unreadable or malformed', () => {
    const hqDir = tmp();
    writeFileSync(join(hqDir, 'ledger.json'), '{not-json');
    const badLedger = readHqBranchRecords(hqDir);
    expect(badLedger.ok).toBe(false);
    const refused = admitMissionBranch({ branch: 'fleet/any', host: 'spot-2', hqDir });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.code).toBe('hq-records-unreadable');

    expect(branchOverrideFromEnv({ ELANOUS_MISSION_BRANCH_OVERRIDE: '1', ELANOUS_MISSION_BRANCH_OVERRIDE_REASON: '  ' })).toEqual({ override: true, overrideReason: '  ' });
    expect(branchOverrideFromEnv({ ELANOUS_MISSION_BRANCH_OVERRIDE_REASON: 'ok' })).toEqual({ override: true, overrideReason: 'ok' });
  });
});
