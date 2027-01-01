// MISSION-RUN-ONE-PER-GOAL-REST-HQ-ATOMIC-CLAIM-REST-C1 — HQ accepts one goal-and-branch mission claim at a time
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { acquireHqMissionRunClaim, releaseHqMissionRunClaim } from '../../../agent-mission/hq-relay-mission.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MISSION-RUN-ONE-PER-GOAL-REST-HQ-ATOMIC-CLAIM-REST-C1',
    title: 'HQ accepts one goal-and-branch mission claim at a time',
    async run(ctx) {
      const baseDir = join(ctx.universeRoot, 'hq-mission-run-locks');
      const resultsDir = join(baseDir, 'results');
      const releasePath = join(baseDir, 'release');
      const goalId = 'goal-c1';
      const branch = 'fleet/goal-c1';
      mkdirSync(resultsDir, { recursive: true });
      try {
        const moduleUrl = pathToFileURL(join(import.meta.dir, '../../../agent-mission/hq-relay-mission.ts')).href;
        const childScript = `
          const { acquireHqMissionRunClaim, releaseHqMissionRunClaim } = await import(${JSON.stringify(moduleUrl)});
          const [baseDir, resultPath, releasePath] = process.argv.slice(1);
          const goalId = 'goal-c1';
          const branch = 'fleet/goal-c1';
          const claimed = acquireHqMissionRunClaim(goalId, branch, { baseDir });
          require('node:fs').writeFileSync(resultPath, JSON.stringify({ claimed }));
          if (claimed) {
            while (!require('node:fs').existsSync(releasePath)) await Bun.sleep(5);
            releaseHqMissionRunClaim(goalId, branch, { baseDir });
          }
        `;
        const children = [0, 1].map(index => Bun.spawn([
          process.execPath, '-e', childScript, baseDir, join(resultsDir, `${index}.json`), releasePath,
        ], { stdout: 'pipe', stderr: 'pipe' }));
        for (let attempt = 0; attempt < 200 && ![0, 1].every(index => existsSync(join(resultsDir, `${index}.json`))); attempt++) await Bun.sleep(5);
        const resultPaths = [join(resultsDir, '0.json'), join(resultsDir, '1.json')];
        assert.equal(resultPaths.every(path => existsSync(path)), true, 'both server claims returned');
        writeFileSync(releasePath, 'release');
        const outputs = await Promise.all(children.map(async child => ({ exit: await child.exited, stderr: await new Response(child.stderr).text() })));
        assert.equal(outputs.every(output => output.exit === 0 && output.stderr === ''), true, 'claim servers exited cleanly');
        const claims = resultPaths.map(path => JSON.parse(readFileSync(path, 'utf8')).claimed);
        assert.equal(claims.filter(Boolean).length, 1, 'exactly one claim proceeds');
        assert.equal(claims.filter(value => value === false).length, 1, 'the competing claim is rejected while active');
        ctx.recorder.event('goal-branch-claim', { accepted: 1, rejected: 1 });

        const otherBranch = acquireHqMissionRunClaim(goalId, 'fleet/other', { baseDir, pid: 402, isAlive: () => true });
        assert.equal(otherBranch, true, 'a different branch remains independent');
        releaseHqMissionRunClaim(goalId, 'fleet/other', { baseDir });
        const afterRelease = acquireHqMissionRunClaim(goalId, branch, { baseDir, pid: 402, isAlive: () => true });
        assert.equal(afterRelease, true, 'the same pair can claim after the active run releases');
        releaseHqMissionRunClaim(goalId, branch, { baseDir });
        ctx.recorder.event('existing-behaviour-pinned', { differentBranch: true, reclaimsAfterRelease: true });
        return { ok: true };
      } catch (error) {
        return simWorldFailure('goal-and-branch claims must be atomic', String(error));
      }
    },
  },
];
