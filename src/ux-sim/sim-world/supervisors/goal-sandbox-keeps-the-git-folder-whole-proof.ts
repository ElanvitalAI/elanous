import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildCliAgentTools } from '../../../cli/agent-cli.js';
import { capsuleGitMetadataDirs, capsuleHookDirs } from '../../../worker/capsule-pre-push.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SANDBOX-KEEPS-THE-GIT-FOLDER-WHOLE-PROOF',
  title: 'Capsule native file tools respect the Git settings boundary',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo');
    mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '-q', repo]);
    const config = join(repo, '.git', 'config');
    const before = readFileSync(config, 'utf8');
    const tools = buildCliAgentTools(undefined, undefined, repo, undefined, undefined, {
      hookDirs: capsuleHookDirs(repo), gitMetadataDirs: capsuleGitMetadataDirs(repo),
    });
    const result = await tools.dispatch('Write', { file_path: config, content: 'changed', overwrite: true }) as { ok?: boolean };
    assert.equal(result.ok, false, 'native Git settings write must be refused');
    assert.equal(readFileSync(config, 'utf8'), before, 'Git settings must remain unchanged');
    const outside = join(ctx.universeRoot, 'outside.txt');
    const rejected = await tools.dispatch('Write', { file_path: outside, content: 'changed' }) as { ok?: boolean };
    assert.equal(rejected.ok, false, 'native write outside the capsule must be refused');
    const hook = join(repo, '.git', 'hooks', 'capsule-proof');
    writeFileSync(hook, 'original\n');
    writeFileSync(outside, 'original\n');
    for (const [path, original] of [[config, before], [hook, 'original\n'], [outside, 'original\n']] as const) {
      const edit = await tools.dispatch('Edit', { file_path: path, old_string: original, new_string: 'changed' }) as { ok?: boolean };
      assert.equal(edit.ok, false, `Edit must refuse ${path}`);
      assert.equal(readFileSync(path, 'utf8'), original, `Edit must leave ${path} unchanged`);
    }
    for (const [target, path, original] of [
      ['.git/config', config, before],
      ['.git/hooks/capsule-proof', hook, 'original\n'],
      ['../outside.txt', outside, 'original\n'],
    ] as const) {
      const bash = await tools.dispatch('Bash', { command: `echo changed > ${target}` }) as { exitCode: number | null; stderr: string };
      assert.equal(bash.exitCode, 1, `Bash must refuse ${target}`);
      assert.match(bash.stderr, /capsule shell refused/, `Bash must refuse ${target} at the capsule guard; observed stderr: ${JSON.stringify(bash.stderr)}`);
      assert.equal(readFileSync(path, 'utf8'), original, `Bash must leave ${target} unchanged`);
    }
    await tools.dispatch('Write', { file_path: 'work.txt', content: 'work\n' });
    assert.equal(readFileSync(join(repo, 'work.txt'), 'utf8'), 'work\n');
    const add = await tools.dispatch('Bash', { command: 'git add work.txt' }) as { exitCode: number | null; stderr: string; sandboxed: boolean };
    assert.equal(add.exitCode, 0, `sandboxed git add must succeed: ${add.stderr}`);
    assert.equal(add.sandboxed, true, 'git add must run in the sandbox');
    const status = await tools.dispatch('Bash', { command: 'git status --porcelain' }) as { exitCode: number | null; stdout: string; stderr: string; sandboxed: boolean };
    assert.equal(status.exitCode, 0, `sandboxed git status must succeed: ${status.stderr}`);
    assert.equal(status.sandboxed, true, 'git status must run in the sandbox');
    assert.equal(status.stdout.trim(), 'A  work.txt', 'sandboxed git status must show the staged file');
    execFileSync('git', ['add', 'work.txt'], { cwd: repo });
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }).trim(), 'A  work.txt');
    ctx.recorder.event('capsule.native-boundary', { protected: true, outside: true, gitAdd: true });
    return { ok: true };
  },
}];
