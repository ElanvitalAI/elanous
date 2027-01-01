// GOAL-CASE-REPAIR-730ABB41-22736-1-PROOF — Verify push-red local fallback gate refusal and repair
import { execFileSync, spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { codeMemberScene } from '../fleet/subagent-code-member.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repoRoot = resolve(import.meta.dir, '../../../..');
const testFile = 'src/ux-sim/sim-world/fleet/subagent-code-member.test.ts';
const testName = 'subagent CODE member push-red';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-730ABB41-22736-1-PROOF',
    title: 'Verify push-red local fallback gate refusal and repair',
    async run(ctx) {
      const workRoot = join(ctx.universeRoot, 'push-red');
      const got = await codeMemberScene(workRoot, 'push-red');
      if (!('opened' in got) || !('third' in got)) {
        return simWorldFailure('push-red scene exposes repair evidence', `turns=${got.turns} state=${got.state}`);
      }
      ctx.recorder.event('push-red.scene', {
        ok: got.ok,
        turns: got.turns,
        state: got.state,
        opened: got.opened,
        hasTs2322: typeof got.third === 'string' && got.third.includes('TS2322'),
      });
      if (!got.ok) {
        return simWorldFailure('push-red scene ok=true', `ok=${got.ok} turns=${got.turns} state=${got.state} opened=${JSON.stringify(got.opened)}`);
      }
      if (got.turns !== 3 || !got.third?.includes('TS2322')) {
        return simWorldFailure('3 turns with TS2322 in repair prompt', `turns=${got.turns} third=${got.third ?? 'undefined'}`);
      }
      if (got.opened.length !== 1 || got.state !== 'done' || got.left.length !== 0) {
        return simWorldFailure('1 opened branch, state=done, left=[]', `opened=${JSON.stringify(got.opened)} state=${got.state} left=${JSON.stringify(got.left)}`);
      }
      const partContent = execFileSync(
        'git',
        ['-C', join(workRoot, 'origin.git'), 'show', `${got.opened[0]}:test/part.ts`],
        { encoding: 'utf8' },
      );
      if (partContent !== 'const part = 1;\n') {
        return simWorldFailure('repaired test/part.ts on opened branch', `got=${JSON.stringify(partContent)}`);
      }
      const run = spawnSync(
        process.execPath,
        ['test', testFile, '--test-name-pattern', `^${testName}$`],
        { cwd: repoRoot, encoding: 'utf8', timeout: 60_000 }, // source: src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-D1E22840DEA72C98CF12-PROOF.ts
      );
      const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
      ctx.recorder.event('push-red.test', { status: run.status, pass: /^\s*1 pass\s*$/m.test(output) });
      if (run.error || run.status !== 0 || !/^\s*1 pass\s*$/m.test(output) || !/^\s*0 fail\s*$/m.test(output)) {
        return simWorldFailure('named push-red test passes', `status=${run.status} err=${run.error?.message ?? ''}\n${output}`);
      }
      return { ok: true };
    },
  },
];
