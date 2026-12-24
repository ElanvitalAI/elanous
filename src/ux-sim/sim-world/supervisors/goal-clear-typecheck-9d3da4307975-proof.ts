// Compile the actual PTY simulation devices with the repository's TypeScript installation.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CLEAR-TYPECHECK-9D3DA4307975-PROOF',
  title: 'PTY simulation devices pass focused typecheck',
  async run(ctx) {
    const check = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit',
      '--strict', '--skipLibCheck', '--types', 'bun-types', '--module', 'esnext',
      '--moduleResolution', 'bundler', '--target', 'es2022',
      'src/ux-sim/mock-seat-pty-frame.ts', 'src/ux-sim/mock-seat-pty-sequence.ts'],
    { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8' });
    ctx.recorder.event('pty-typecheck', { status: check.status });
    return check.status === 0 ? { ok: true } : { ok: false, reason: 'Focused PTY typecheck failed',
      diff: check.stdout || check.stderr || String(check.error) };
  },
}];
