// MISSION-RUN-ONE-PER-GOAL-REST-HQ-BRANCH-OVERRIDE-REST-REMAINING-REST-E1
// Verifies that the delivered MISSION-RUN-ONE-PER-GOAL-REST-HQ-BRANCH-OVERRIDE lock behavior and the
// REMAINING HQ goal-and-branch atomic claim behavior remain intact together.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { acquireHqMissionRunClaim, releaseHqMissionRunClaim } from '../../../agent-mission/hq-relay-mission.js';
import { acquireRunLock, isRunLockActive, releaseRunLock, runLockKey, runLockPath } from '../../../autopilot/mission-run-lock.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MISSION-RUN-ONE-PER-GOAL-REST-HQ-BRANCH-OVERRIDE-REST-REMAINING-REST-E1',
    title: 'Existing mission run lock behavior stays intact when HQ claim and E1 are added',
    async run(ctx) {
      const localBaseDir = join(ctx.universeRoot, 'mission-locks');
      const hqBaseDir = join(ctx.universeRoot, 'hq-mission-run-locks');
      const resultsDir = join(hqBaseDir, 'results');
      const releasePath = join(hqBaseDir, 'release');
      mkdirSync(localBaseDir, { recursive: true });
      mkdirSync(resultsDir, { recursive: true });
      try {
        // C1: Delivered MISSION-RUN-ONE-PER-GOAL-REST-HQ-BRANCH-OVERRIDE behavior stays intact
        writeFileSync(runLockPath('mission-a', { baseDir: localBaseDir }), 'unknown');
        assert.equal(isRunLockActive('mission-a', { baseDir: localBaseDir }), true, 'unknown owner remains occupied');
        assert.equal(acquireRunLock('mission-a', { baseDir: localBaseDir }), false, 'unknown owner refuses another run');

        writeFileSync(runLockPath('mission-err', { baseDir: localBaseDir }), '123');
        assert.equal(
          isRunLockActive('mission-err', { baseDir: localBaseDir, isAlive: () => { throw new Error('unknown'); } }),
          true,
          'unknown liveness error remains occupied',
        );
        assert.equal(
          acquireRunLock('mission-err', { baseDir: localBaseDir, isAlive: () => { throw new Error('unknown'); } }),
          false,
          'unknown liveness error refuses another run',
        );

        assert.equal(acquireRunLock('mission-b', { baseDir: localBaseDir, pid: 123, isAlive: () => true }), true, 'another mission can start');
        assert.equal(acquireRunLock('mission-b', { baseDir: localBaseDir, pid: 124, isAlive: () => true }), false, 'existing local guard remains active');
        releaseRunLock('mission-b', { baseDir: localBaseDir });
        assert.equal(isRunLockActive('mission-b', { baseDir: localBaseDir }), false, 'released mission opens again');
        assert.equal(acquireRunLock('mission-b', { baseDir: localBaseDir, pid: 125, isAlive: () => true }), true, 'released mission can re-acquire');
        releaseRunLock('mission-b', { baseDir: localBaseDir });

        writeFileSync(runLockPath('mission-stale', { baseDir: localBaseDir }), '999');
        assert.equal(isRunLockActive('mission-stale', { baseDir: localBaseDir, isAlive: () => false }), false, 'dead pid stale lock is cleaned');
        assert.equal(acquireRunLock('mission-stale', { baseDir: localBaseDir, pid: 126, isAlive: () => true }), true, 'stale lock opens for new run');
        releaseRunLock('mission-stale', { baseDir: localBaseDir });
        ctx.recorder.event('c1-delivered-lock-intact', { unknownRefused: true, livenessErrorRefused: true, staleCleaned: true });

        // E1: Delivered REMAINING atomic HQ goal-and-branch claim stays intact
        const goalId = 'goal-e1';
        const branch = 'fleet/goal-e1';
        const hqModuleUrl = pathToFileURL(join(import.meta.dir, '../../../agent-mission/hq-relay-mission.ts')).href;
        const childScript = `
          const { acquireHqMissionRunClaim, releaseHqMissionRunClaim } = await import(${JSON.stringify(hqModuleUrl)});
          const [baseDir, resultPath, releasePath] = process.argv.slice(1);
          const claimed = acquireHqMissionRunClaim('goal-e1', 'fleet/goal-e1', { baseDir });
          require('node:fs').writeFileSync(resultPath, JSON.stringify({ claimed }));
          if (claimed) {
            while (!require('node:fs').existsSync(releasePath)) await Bun.sleep(5);
            releaseHqMissionRunClaim('goal-e1', 'fleet/goal-e1', { baseDir });
          }
        `;
        const children = [0, 1].map(index => Bun.spawn([
          process.execPath, '-e', childScript, hqBaseDir, join(resultsDir, `${index}.json`), releasePath,
        ], { stdout: 'pipe', stderr: 'pipe' }));
        for (let attempt = 0; attempt < 200 && ![0, 1].every(index => existsSync(join(resultsDir, `${index}.json`))); attempt++) await Bun.sleep(5);
        const resultPaths = [join(resultsDir, '0.json'), join(resultsDir, '1.json')];
        assert.equal(resultPaths.every(path => existsSync(path)), true, 'both HQ claim servers returned');
        writeFileSync(releasePath, 'release');
        const outputs = await Promise.all(children.map(async child => ({ exit: await child.exited, stderr: await new Response(child.stderr).text() })));
        assert.equal(outputs.every(output => output.exit === 0 && output.stderr === ''), true, 'HQ claim servers exited cleanly');
        const claims = resultPaths.map(path => JSON.parse(readFileSync(path, 'utf8')).claimed);
        assert.equal(claims.filter(Boolean).length, 1, 'exactly one HQ claim proceeds');
        assert.equal(claims.filter(value => value === false).length, 1, 'competing HQ claim is rejected');

        const otherBranch = acquireHqMissionRunClaim(goalId, 'fleet/other', { baseDir: hqBaseDir, pid: 402, isAlive: () => true });
        assert.equal(otherBranch, true, 'different branch remains independent');
        releaseHqMissionRunClaim(goalId, 'fleet/other', { baseDir: hqBaseDir });

        const unknownHqLockPath = runLockPath(runLockKey(goalId, 'fleet/unknown'), { baseDir: hqBaseDir });
        writeFileSync(unknownHqLockPath, 'unknown');
        assert.equal(acquireHqMissionRunClaim(goalId, 'fleet/unknown', { baseDir: hqBaseDir }), false, 'unknown lock refuses HQ claim');
        ctx.recorder.event('e1-remaining-claim-intact', { accepted: 1, rejected: 1, unknownRefused: true });

        // U1: Synthetic input at the real entry point shipRelayMissionOnHq refuses when claim lock is held/unknown
        const stateDir = join(ctx.universeRoot, 'u1-state');
        const configDir = join(ctx.universeRoot, 'u1-config');
        const runLocksDir = join(stateDir, 'autopilot', 'run-locks');
        mkdirSync(runLocksDir, { recursive: true });
        mkdirSync(configDir, { recursive: true });
        writeFileSync(runLockPath(runLockKey('goal-u1', 'fleet/goal-u1'), { baseDir: runLocksDir }), 'unknown');
        const shipment = JSON.stringify({
          host: 'spot-1',
          goalId: 'goal-u1',
          branch: 'fleet/goal-u1',
          expectedHead: '0'.repeat(40),
          title: 'Synthetic U1 shipment',
          body: 'Test body',
        });
        const entryProc = Bun.spawn([
          process.execPath,
          '-e',
          `import { shipRelayMissionOnHq } from ${JSON.stringify(hqModuleUrl)}; await shipRelayMissionOnHq();`,
        ], {
          stdin: new Response(shipment),
          stdout: 'pipe',
          stderr: 'pipe',
          env: {
            ...process.env,
            ELANOUS_STATE_DIR: stateDir,
            ELANOUS_STATE_DIR_SOURCE: 'test',
            ELANOUS_CONFIG_DIR: configDir,
          },
        });
        const [entryExit, entryStderr] = await Promise.all([
          entryProc.exited,
          new Response(entryProc.stderr).text(),
        ]);
        assert.notEqual(entryExit, 0, 'real entry point refuses duplicate/unknown claim');
        assert.equal(
          entryStderr.includes('HQ shipping: mission run already active for this goal and branch'),
          true,
          `real entry point reports active claim refusal: ${entryStderr}`,
        );
        ctx.recorder.event('u1-real-entry-refused', { exit: entryExit });

        return { ok: true };
      } catch (error) {
        return simWorldFailure('delivered lock and HQ claim behavior must stay intact', String(error));
      }
    },
  },
  {
    id: 'GOAL-LAND-REPAIR-62026-PROOF',
    title: 'Mission lock and HQ claim behavior survives integration with main',
    async run(ctx) {
      return simWorldScenarios[0]!.run(ctx);
    },
  },
];
