import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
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
    await tools.dispatch('Write', { file_path: 'work.txt', content: 'work\n' });
    assert.equal(readFileSync(join(repo, 'work.txt'), 'utf8'), 'work\n');
    execFileSync('git', ['add', 'work.txt'], { cwd: repo });
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }).trim(), 'A  work.txt');
    ctx.recorder.event('capsule.native-boundary', { protected: true, outside: true, gitAdd: true });
    return { ok: true };
  },
}];
