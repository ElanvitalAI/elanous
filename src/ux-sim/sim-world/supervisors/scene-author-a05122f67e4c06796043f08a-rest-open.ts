import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { securityResultRefusal } from '../../../worker/capsule-security-result.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as proof } from './GOAL-FAIL-STRUCT-BCFBDFD70343C986E5CB-13032-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-AUTHOR-A05122F67E4C06796043F08A-REST-OPEN',
  title: 'Security result proof runs at the real entry point',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'security-result');
    mkdirSync(join(repo, 'src/auth'), { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, {
      cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'Sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'Sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' },
    }).trim();
    git('init', '-q');
    writeFileSync(join(repo, 'src/auth/login.ts'), 'before\n');
    git('add', '.'); git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'src/auth/login.ts'), 'after\n');
    git('add', '.'); git('commit', '-qm', 'changed');
    const refusal = securityResultRefusal(repo, base, 'HEAD', { commitOnly: true });
    ctx.recorder.event('security-result', { refusal });
    assert.equal(refusal, 'workspace-requires-child-harness: subagent result not exported, security files changed: auth:src/auth/login.ts');
    return proof[0]!.run(ctx);
  },
}];
