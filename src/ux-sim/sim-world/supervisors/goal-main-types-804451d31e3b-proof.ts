import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldScenarios as desktopScenarios } from '../desktop/terminal-new-shell-takes-keys-rest-remaining.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const source = 'src/ux-sim/sim-world/desktop/terminal-new-shell-takes-keys-rest-remaining.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-804451D31E3B-PROOF',
  title: 'The terminal scene restores its window without invalid global casts',
  async run(ctx) {
    ctx.readProduct('apps/pwa/src/components/terminal/TerminalPanel.tsx');
    ctx.readProduct('apps/pwa/src/components/terminal/TerminalView.tsx');
    const check = spawnSync('node', ['--max-old-space-size=768', 'node_modules/typescript/bin/tsc', '--noEmit', '--noResolve', '--skipLibCheck', '--target', 'es2022', '--module', 'esnext', '--moduleResolution', 'bundler', '--jsx', 'react-jsx', '--types', 'bun-types', source, 'apps/pwa/src/lib/testing/react-hook-harness.ts', 'apps/pwa/src/components/providers/DaemonProvider.tsx', 'apps/pwa/src/components/terminal/TerminalPanel.tsx', '--pretty', 'false'], { cwd: repo, encoding: 'utf8', timeout: 30000 });
    if (check.error || check.signal || check.status !== 2 || !check.stdout.includes('error TS2307:')) return simWorldFailure(`TypeScript check did not complete as expected: ${check.error?.message ?? check.signal ?? check.status}\n${check.stderr}\n${check.stdout}`);
    const invalidCasts = check.stdout.split('\n').filter(line => line.includes('error TS2352:'));
    if (invalidCasts.length !== 0) return simWorldFailure(`Expected 0 TS2352 diagnostics; got ${invalidCasts.length}: ${invalidCasts.join('\n')}`);
    const importErrors = check.stdout.split('\n').filter(line => line.includes(`${source}(`) && line.includes('error TS5097:'));
    if (importErrors.length !== 0) return simWorldFailure(`Expected 0 TS5097 diagnostics; got ${importErrors.length}: ${importErrors.join('\n')}`);
    const result = await desktopScenarios[0]!.run(ctx);
    if (!result.ok) return result;
    ctx.recorder.event('terminal.global-type-check', { invalidCasts: 0, importErrors: 0, desktopPath: 'passed' });
    return { ok: true };
  },
}];
