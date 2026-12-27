import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-RUN-USER-PC-LINT',
  title: 'Mission launch contract enforcement follows the working directory',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const user = mkdtempSync(join(tmpdir(), 'mission user '));
    const failures: string[] = [];
    const plain = `Summarize note ${ctx.seed}.`;
    const promptFile = join(user, 'prompt.md');
    function check(name: string, cwd: string, prompt: string, refuse: boolean) {
      writeFileSync(promptFile, prompt);
      const stateDir = join(user, 'config');
      // A user PC has neither the server's home nor its HQ seat-state marker.
      const { status, stderr, stdout, error } = spawnElanousSync([
        '--config-dir', stateDir, 'mission', 'run',
        '--agent', 'codex', '--prompt-file', promptFile, '--out', join(user, 'result.md'), '--dry-run', '--json',
      ], { cwd, stateDir, encoding: 'utf8', env: { ...(sceneChildTestEnv() as NodeJS.ProcessEnv), HOME: user, ELANOUS_HQ_ROOT: join(user, 'hq') } });
      if (error) throw error;
      let output: { refused?: boolean; reason?: string; resolved?: boolean } = {};
      try { output = JSON.parse(String(stdout)); } catch { /* invalid JSON must fail the check */ }
      const refused = output.refused === true && typeof output.reason === 'string'
        && output.reason.includes('PrinciplesRefusedError: principles-lint core-edge-proof @launch');
      const resolved = status === 0 && output.resolved === true;
      ctx.recorder.event('desktop.check', { name, status, refused, resolved });
      if (refuse ? status !== 1 || !refused : !resolved || refused) failures.push(`${name}: exit ${status} ${String(stderr).trim()}`);
    }
    try {
      check('user plain', user, plain, false);
      check('user partial', user, plain + '\n## CONTRACT\n```yaml\ncontract: goal-contract@1\n```', false);
      check('source root', root, plain, true);
      return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
    } finally {
      rmSync(user, { recursive: true, force: true });
    }
  },
}];
