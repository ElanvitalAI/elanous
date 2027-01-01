import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';

const RATchet = 'src/kit/union-spec/union-spec-ratchet.test.ts';
const TEST_NAME = 'every graphs/unions YAML passes schema and semantic lint';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SHARED-RED-3A094D97500899A28E56B77E-PROOF',
    title: 'Union-spec ratchet test exists and passes',
    brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
    async run(ctx) {
      const repo = resolve(import.meta.dir, '../../../..');
      const schemaSource = ctx.readProduct('src/kit/union-spec/schema.ts');
      const testPath = resolve(repo, RATchet);
      if (!existsSync(testPath) || schemaSource.length === 0) {
        return simWorldFailure(`missing ${RATchet}`, `missing ${RATchet}`);
      }

      const result = Bun.spawnSync([process.execPath, 'test', RATchet, '--test-name-pattern', `^${TEST_NAME}$`], {
        cwd: repo,
        env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(ctx.universeRoot, process.env) },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const output = `${result.stdout.toString()}\n${result.stderr.toString()}`;
      const passed = result.exitCode === 0 && /\b1 pass\b/.test(output) && /\b0 fail\b/.test(output);
      ctx.recorder.event('product.read', { path: RATchet });
      ctx.recorder.event('union-spec-ratchet.check', {
        path: RATchet,
        test: TEST_NAME,
        exitCode: result.exitCode,
        passed,
      });
      if (!passed) {
        return simWorldFailure(
          `union-spec ratchet check failed: exit ${result.exitCode}; ${output.trim().slice(-1000)}`,
          'union-spec ratchet check did not pass',
        );
      }
      return { ok: true };
    },
  },
];
