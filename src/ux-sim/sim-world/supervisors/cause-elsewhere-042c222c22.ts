// Partial evidence: a focused gate-config compiler run is not a clean-main gate receipt.
import { spawnSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios as releaseScenes } from './RELEASE-CUT-USE-DEVBUMP-HEALER.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const target = join(repo, 'src/ux-sim/sim-world/supervisors/RELEASE-CUT-USE-DEVBUMP-HEALER.ts');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-042C222C22',
  title: 'The release-cut supervisor passes a focused gate-config typecheck',
  engines: ['graph'],
  async run(ctx) {
    const release = releaseScenes.find(scene => scene.id === 'RELEASE-CUT-USE-DEVBUMP-HEALER');
    if (!release) return simWorldFailure('release-cut scene missing');
    const result = await release.run(ctx);
    if (!result.ok) return simWorldFailure('release-cut behavior failed', result.diff);

    const root = join(ctx.universeRoot, 'compiler');
    mkdirSync(root, { recursive: true });
    symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir');
    const config = join(root, 'tsconfig.json');
    writeFileSync(config, JSON.stringify({ extends: join(repo, 'tsconfig.gate.json'), files: [target], include: [] }));
    const typed = spawnSync(join(repo, 'node_modules/.bin/tsgo'), ['--project', config, '--noEmit', '--pretty', 'false'], {
      cwd: repo, encoding: 'utf8',
    });
    const output = `${typed.stdout ?? ''}${typed.stderr ?? ''}`;
    ctx.recorder.event('release-cut.focused-typecheck', { status: typed.status, signal: typed.signal, error: typed.error?.message, output });
    if (typed.error || typed.signal || typed.status !== 0 || output.trim() !== '') {
      return simWorldFailure('focused gate-config compiler did not pass', `${typed.error?.message ?? typed.signal ?? typed.status}: ${output}`);
    }
    return { ok: true };
  },
}];
