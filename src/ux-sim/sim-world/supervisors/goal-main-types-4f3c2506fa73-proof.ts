import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const files = [
  'src/ux-sim/sim-world/design/design-chat-edit.ts',
  'src/ux-sim/sim-world/fleet/motion-runs-by-schedule.ts',
  'src/ux-sim/sim-world/fleet/unnamed-cause-needs-no-answer.ts',
  'src/ux-sim/sim-world/guardian/lane-host-share-row-checks.ts',
  'src/ux-sim/sim-world/judge/judge-collect-real-files.ts',
  'src/ux-sim/sim-world/ops/spot-different-still-works.ts',
];
const checker = 'src/ux-sim/sim-world/supervisors/main-types-4f3c2506fa73-check.cjs';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-4F3C2506FA73-PROOF',
  title: 'Reported main TypeScript diagnostics stay absent',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, ctx.engine, 'recovery-types');
      for (const file of files) {
        const dest = join(root, file);
        mkdirSync(dirname(dest), { recursive: true });
        copyFileSync(file, dest);
      }
      const check = (dir: string) => spawnSync('node', ['--max-old-space-size=4096', checker, dir], { encoding: 'utf8', timeout: 180_000 });
      const missing = check(join(root, 'missing'));
      if (missing.status === 0 || !missing.stderr.includes('Could not read'))
        return simWorldFailure('Unread source was not reported', `${missing.status}: ${missing.stderr}`);
      const result = check(root);
      const expected = files.map(file => `${file}: 0`).join('\n');
      if (result.status !== 0 || result.stdout.trim() !== expected)
        return simWorldFailure('Reported source diagnostics must all be zero', `${result.error ?? ''}\n${result.stdout}\n${result.stderr}`);
      ctx.recorder.event('recovery.types', { checked: files.length, diagnostics: 0, unread: 'reported' });
      return { ok: true };
    } catch (error) {
      return simWorldFailure('Could not read or check recovery sources', String(error));
    }
  },
}];
