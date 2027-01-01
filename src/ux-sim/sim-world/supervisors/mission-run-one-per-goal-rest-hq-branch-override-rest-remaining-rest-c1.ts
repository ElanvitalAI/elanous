// C1: HQ branch records block cross-server duplicate branch runs unless an explicit override provides a non-empty reason.
// E1: HQ shipping claims continue to serialize a branch across goals.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { acquireHqMissionRunClaim, releaseHqMissionRunClaim } from '../../../agent-mission/hq-relay-mission.js';
import { registerMissionOutCommand } from '../../../agent-mission/mission-out.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { acquireRunLock, isRunLockActive, releaseRunLock, runLockPath } from '../../../autopilot/mission-run-lock.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const proof = { kind: 'sim', ref: 'supervisors/MISSION-RUN-ONE-PER-GOAL-REST-HQ-BRANCH-OVERRIDE-REST-REMAINING-REST-C1', status: 'new' } as const;
function goalPrompt(id: string): string {
  return contractDocumentBlock({
    contract: 'goal-contract@1',
    goal: id,
    sim: { device: 'supervisors', status: 'exists' },
    core: [{ id: 'C1', claim: 'HQ branch records block cross-server duplicates and require an override reason', security4: 'none', proof }],
    edges: [{ id: 'E1', case: 'HQ shipment serialization stays pinned', expect: 'pinned', proof }],
    universe: [{ id: 'U1', universe: 'test', event: 'Run mission admission against fake HQ records', proof }],
  });
}

async function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>): Promise<void> {
  const prev = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    prev.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try { await fn(); }
  finally {
    for (const [k, v] of prev) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-RUN-ONE-PER-GOAL-REST-HQ-BRANCH-OVERRIDE-REST-REMAINING-REST-C1',
  title: 'HQ branch records block cross-server duplicate mission runs and require an override reason',
  async run(ctx) {
    const baseDir = join(ctx.universeRoot, 'hq-claims');
    const options = { baseDir, pid: 123, isAlive: () => true };
    const root = join(ctx.universeRoot, 'missions');
    const hqDir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(hqDir, { recursive: true });
    let starts = 0;

    const runMission = async (goalId: string, env: Record<string, string | undefined>) => {
      let parsed: Record<string, unknown> = {};
      await withEnv(env, async () => {
        const program = new Command();
        let printed = '';
        const oldExit = process.exitCode;
        registerMissionOutCommand(program, {
          stateRoot: () => root,
          write: text => { printed += text; },
          error: () => {},
          resolveNexusUrl: () => null,
          startWorker: () => { starts++; return process.pid; },
        });
        try {
          await program.parseAsync([
            'node', 'eln', 'mission', 'run', '--agent', 'codex',
            '--prompt', goalPrompt(goalId), '--workdir', root,
            '--out', join(root, `out-${goalId}-${starts}.md`), '--json',
          ]);
        } finally {
          process.exitCode = oldExit;
        }
        parsed = JSON.parse(printed) as Record<string, unknown>;
      });
      return parsed;
    };

    try {
      // E1: the earlier HQ-BRANCH-OVERRIDE delivery refuses unknown local lock owners.
      const localLocks = join(ctx.universeRoot, 'local-locks');
      mkdirSync(localLocks, { recursive: true });
      writeFileSync(runLockPath('unknown-owner', { baseDir: localLocks }), 'unknown');
      assert.equal(isRunLockActive('unknown-owner', { baseDir: localLocks }), true, 'unknown local owner remains occupied');
      assert.equal(acquireRunLock('unknown-owner', { baseDir: localLocks }), false, 'unknown local owner refuses a second run');
      writeFileSync(runLockPath('unknown-owner', { baseDir: localLocks }), '123');
      assert.equal(isRunLockActive('unknown-owner', { baseDir: localLocks, isAlive: () => { throw new Error('unknown'); } }), true, 'unknown liveness remains occupied');
      assert.equal(isRunLockActive('absent', { baseDir: localLocks }), false, 'absent local lock permits a run');
      assert.equal(acquireRunLock('independent', { baseDir: localLocks, pid: 123, isAlive: () => true }), true, 'another local mission can start');
      assert.equal(acquireRunLock('independent', { baseDir: localLocks, pid: 124, isAlive: () => true }), false, 'existing local mission cannot run twice');
      releaseRunLock('independent', { baseDir: localLocks });
      assert.equal(isRunLockActive('independent', { baseDir: localLocks }), false, 'released local mission opens again');

      // E1: existing HQ shipment claim serialization stays pinned.
      assert.equal(acquireHqMissionRunClaim('goal-a', 'fleet/shared', options), true, 'first HQ shipment acquires the branch');
      assert.equal(acquireHqMissionRunClaim('goal-b', 'fleet/shared', options), false, 'another goal cannot ship the same branch concurrently');
      assert.equal(acquireHqMissionRunClaim('goal-a', 'fleet/other', options), true, 'a different branch remains independent');
      releaseHqMissionRunClaim('goal-a', 'fleet/other', options);
      releaseHqMissionRunClaim('goal-a', 'fleet/shared', options);
      assert.equal(acquireHqMissionRunClaim('goal-b', 'fleet/shared', options), true, 'the branch can be claimed after release');
      releaseHqMissionRunClaim('goal-b', 'fleet/shared', options);
      ctx.recorder.event('hq-shipping-branch-claim', { blocked: true });

      // C1 + U1: seed authoritative HQ branch records on spot-1.
      writeFileSync(join(hqDir, 'ledger.json'), JSON.stringify({
        batches: {
          'mission-active': { id: 'mission-active', host: 'spot-1', state: 'placed', missionId: 'm-active', adopted: { branch: 'fleet/shared' } },
          'mission-ended': { id: 'mission-ended', host: 'spot-1', state: 'harvested', missionId: 'm-ended', adopted: { branch: 'fleet/ended' } },
        },
        goals: {},
      }));
      writeFileSync(join(hqDir, 'mission-inbox.jsonl'), `${JSON.stringify({ missionId: 'm-ended', host: 'spot-1', branch: 'fleet/ended' })}\n`);

      const blocked = await runMission('GOAL-DUP-1', {
        ELANOUS_MISSION_HOST: 'spot-2',
        ELANOUS_MISSION_BRANCH: 'fleet/shared',
        ELANOUS_HQ_CONDUCTOR_DIR: hqDir,
        ELANOUS_MISSION_BRANCH_OVERRIDE: undefined,
        ELANOUS_MISSION_BRANCH_OVERRIDE_REASON: undefined,
      });
      assert.equal(blocked.refused, true, 'cross-server duplicate branch is blocked by HQ records');
      assert.match(String(blocked.reason ?? ''), /spot-1/, 'refusal names the conflicting server from HQ records');
      assert.equal(starts, 0, 'blocked duplicate starts no worker');

      const emptyReason = await runMission('GOAL-DUP-2', {
        ELANOUS_MISSION_HOST: 'spot-2',
        ELANOUS_MISSION_BRANCH: 'fleet/shared',
        ELANOUS_HQ_CONDUCTOR_DIR: hqDir,
        ELANOUS_MISSION_BRANCH_OVERRIDE: '1',
        ELANOUS_MISSION_BRANCH_OVERRIDE_REASON: '   ',
      });
      assert.equal(emptyReason.refused, true, 'override without a non-empty reason is refused');
      assert.match(String(emptyReason.reason ?? ''), /reason/i, 'refusal states that a non-empty reason is required');
      assert.equal(starts, 0, 'empty-reason override starts no worker');

      const overridden = await runMission('GOAL-DUP-3', {
        ELANOUS_MISSION_HOST: 'spot-2',
        ELANOUS_MISSION_BRANCH: 'fleet/shared',
        ELANOUS_HQ_CONDUCTOR_DIR: hqDir,
        ELANOUS_MISSION_BRANCH_OVERRIDE: '1',
        ELANOUS_MISSION_BRANCH_OVERRIDE_REASON: 'coordinated hotfix',
      });
      assert.equal(overridden.status, 'running', 'explicit override with a non-empty reason is allowed');
      assert.equal(starts, 1, 'reasoned override starts the worker');

      const ended = await runMission('GOAL-ENDED', {
        ELANOUS_MISSION_HOST: 'spot-2',
        ELANOUS_MISSION_BRANCH: 'fleet/ended',
        ELANOUS_HQ_CONDUCTOR_DIR: hqDir,
        ELANOUS_MISSION_BRANCH_OVERRIDE: undefined,
        ELANOUS_MISSION_BRANCH_OVERRIDE_REASON: undefined,
      });
      assert.equal(ended.status, 'running', 'ended HQ batch no longer blocks the branch');
      assert.equal(starts, 2, 'ended branch starts normally');
      const repeatedGoal = await runMission('GOAL-ENDED', {
        ELANOUS_MISSION_HOST: 'spot-2',
        ELANOUS_MISSION_BRANCH: 'fleet/independent',
        ELANOUS_HQ_CONDUCTOR_DIR: hqDir,
        ELANOUS_MISSION_BRANCH_OVERRIDE: undefined,
        ELANOUS_MISSION_BRANCH_OVERRIDE_REASON: undefined,
      });
      assert.equal(repeatedGoal.refused, true, 'a running goal still refuses another mission on a different branch');
      assert.match(String(repeatedGoal.reason ?? ''), /already running/, 'duplicate goal refusal explains why');
      assert.equal(starts, 2, 'duplicate goal starts no second worker');

      writeFileSync(join(hqDir, 'ledger.json'), '{corrupt');
      const unreadable = await runMission('GOAL-UNREADABLE', {
        ELANOUS_MISSION_HOST: 'spot-2',
        ELANOUS_MISSION_BRANCH: 'fleet/fresh',
        ELANOUS_HQ_CONDUCTOR_DIR: hqDir,
        ELANOUS_MISSION_BRANCH_OVERRIDE: undefined,
        ELANOUS_MISSION_BRANCH_OVERRIDE_REASON: undefined,
      });
      assert.equal(unreadable.refused, true, 'unreadable HQ records fail closed');
      assert.match(String(unreadable.reason ?? ''), /could not read/i, 'unreadable HQ records report could not read');
      assert.equal(starts, 2, 'unreadable HQ records start no worker');

      ctx.recorder.event('hq-branch-admission', { blocked: true, emptyReasonRefused: true, reasonedOverrideAllowed: true, failClosed: true });
      return { ok: true };
    } catch (error) {
      return simWorldFailure('HQ branch admission and reasoned override must work', String(error));
    }
  },
}];
