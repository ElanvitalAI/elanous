// Partial evidence: an unknown local lock cannot authorize a second mission run.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireRunLock, isRunLockActive, releaseRunLock, runLockPath } from '../../../autopilot/mission-run-lock.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-RUN-ONE-PER-GOAL-REST-HQ-BRANCH-OVERRIDE',
  title: 'An unknown mission lock does not permit a second run',
  async run(ctx) {
    const baseDir = join(ctx.universeRoot, 'mission-locks');
    mkdirSync(baseDir, { recursive: true });
    try {
      writeFileSync(runLockPath('mission-a', { baseDir }), 'unknown');
      assert.equal(isRunLockActive('mission-a', { baseDir }), true, 'unknown owner remains occupied');
      assert.equal(acquireRunLock('mission-a', { baseDir }), false, 'unknown owner refuses another run');
      assert.equal(acquireRunLock('mission-b', { baseDir, pid: 123, isAlive: () => true }), true, 'another mission can start');
      assert.equal(acquireRunLock('mission-b', { baseDir, pid: 124, isAlive: () => true }), false, 'existing local guard remains active');
      releaseRunLock('mission-b', { baseDir });
      assert.equal(isRunLockActive('mission-b', { baseDir }), false, 'released mission opens again');
      ctx.recorder.event('unknown-lock', { refused: true });
      return { ok: true };
    } catch (error) { return simWorldFailure('unknown lock must refuse a run', String(error)); }
  },
}];
