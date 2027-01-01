// DESIGN-WIREFRAME-KIT — ready wireframe parts, multi-select align/space + undo, narrow-frame pin, and canvas-ask add-part.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-WIREFRAME-KIT',
  title: 'Wireframe kit parts, alignment, undo and canvas-ask',
  async run(ctx) {
    const test = join(import.meta.dir, '../../../../apps/pwa/src/components/design/design-wireframe-kit.test.tsx');
    const result = spawnSync('bun', ['test', test], {
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, TMPDIR: ctx.universeRoot },
    });
    ctx.recorder.event('wireframe-kit', { seed: ctx.seed, status: result.status, output: result.stderr });
    return result.status === 0 && result.stderr.includes('4 pass')
      ? { ok: true }
      : simWorldFailure('Wireframe kit scene failed', `${result.error ?? ''}\n${result.stdout}\n${result.stderr}`);
  },
}];
