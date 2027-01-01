import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runPolicyConstantsGate } from '../../../../scripts/ratchets/policy-constants.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-1DEF83C35081A92F4A191A2F-PROOF',
  title: 'Policy constants check and unrelated changes',
  async run(ctx) {
    try {
      const root = resolve(import.meta.dir, '../../../..');
      const result = Bun.spawnSync(['bun', 'test', 'scripts/ratchets/policy-constants.test.ts', '-t', 'the repo adds no new policy-shaped constant in src/'], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
      const output = result.stdout.toString() + result.stderr.toString();
      assert.equal(result.exitCode, 0, output);
      assert.match(output, /\b1 pass\b/);
      assert.match(output, /\b0 fail\b/);
      assert.ok(output.includes('(pass) the repo adds no new policy-shaped constant in src/'), output);

      const fixture = join(ctx.universeRoot, 'policy-check');
      mkdirSync(join(fixture, 'src'), { recursive: true });
      mkdirSync(join(fixture, 'scripts', 'ratchets'), { recursive: true });
      writeFileSync(join(fixture, 'scripts', 'ratchets', 'policy-constants.baseline.json'), '{"threshold":{},"place":{}}\n');
      const git = (...args: string[]) => {
        const command = Bun.spawnSync(['git', ...args], { cwd: fixture, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 'Sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'Sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' } });
        assert.equal(command.exitCode, 0, command.stderr.toString());
        return command.stdout.toString();
      };
      git('init', '-q');
      git('add', '.');
      git('commit', '-qm', 'base');
      const unrelated = join(fixture, 'src', 'unrelated.ts');
      writeFileSync(unrelated, 'export const greeting = "hello";\n');
      git('add', 'src/unrelated.ts');
      const before = git('diff', '--cached', '--binary');
      assert.ok(before.includes('+export const greeting = "hello";'));
      const messages: string[] = [];
      const rc = runPolicyConstantsGate({ cwd: fixture, baseRef: 'HEAD', args: ['--changed-files', 'src/unrelated.ts'], log: m => messages.push(m), error: m => messages.push(m) });
      assert.equal(rc, 0, messages.join('\n'));
      assert.deepEqual(messages, ['[policy-constants-gate] PASS no new policy-shaped constant in src/']);
      assert.equal(readFileSync(unrelated, 'utf8'), 'export const greeting = "hello";\n');
      assert.equal(git('diff', '--cached', '--binary'), before);
      assert.equal(git('diff', '--binary'), '');
      ctx.recorder.event('policy-check', { namedTest: 'passed', unrelated: 'preserved' });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.stack ?? error.message : String(error) };
    }
  },
}];
