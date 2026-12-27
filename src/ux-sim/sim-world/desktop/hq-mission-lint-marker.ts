import { mkdirSync, mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { sceneChildTestEnv } from '../../simkit/scene-child-test.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-MISSION-LINT-MARKER',
  title: 'HQ seat-state enforces mission contracts outside a source checkout',
  async run(ctx) {
    // The home must sit outside every source checkout: the test universe root can live inside the repo, where the
    // lint treats the cwd as the Elanous source tree and refuses the user-PC plain mission (C2 turns red).
    const home = mkdtempSync(join(tmpdir(), 'mission marker '));
    const cwd = join(home, 'project');
    const stateDir = join(home, 'config');
    const hq = join(home, 'hq');
    const marker = join(hq, 'seat-state');
    const failures: string[] = [];
    function launch(name: string, expectRefusal: boolean) {
      const { status, stdout, stderr, error } = spawnElanousSync([
        '--config-dir', stateDir, 'mission', 'run', '--agent', 'codex',
        '--prompt', `Summarize note ${ctx.seed}.`, '--out', 'result.md', '--dry-run', '--json',
      ], { cwd, stateDir, encoding: 'utf8', env: { ...(sceneChildTestEnv() as NodeJS.ProcessEnv), HOME: home, ELANOUS_HQ_ROOT: hq } });
      if (error) throw error;
      const result = JSON.parse(String(stdout));
      const refused = status === 1 && result.refused === true && typeof result.reason === 'string'
        && result.reason.includes('PrinciplesRefusedError: principles-lint core-edge-proof @launch');
      const resolved = status === 0 && result.resolved === true;
      ctx.recorder.event('desktop.check', { name, status, refused, resolved });
      if (expectRefusal ? !refused : !resolved) failures.push(`${name}: exit ${status}, refused=${refused}, resolved=${resolved} ${String(stderr).trim()}`);
    }
    try {
      mkdirSync(cwd);
      mkdirSync(marker, { recursive: true });
      launch('HQ outside checkout', true);
      rmdirSync(marker);
      launch('user plain', false);
      writeFileSync(join(cwd, 'AGENTS.md'), '# Local instructions');
      writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'elanous' }));
      launch('user with matching metadata', false);
      return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
}];
