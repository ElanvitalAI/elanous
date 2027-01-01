import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldScenarios as terminal } from './GOAL-LAND-REPAIR-62354-PROOF.js';
import { simWorldScenarios as parity } from './GOAL-FU-MAIN-26E17D108274365D9D1E-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const desktop = 'src/ux-sim/sim-world/desktop/terminal-new-shell-takes-keys-rest-remaining.ts';
const parityFile = 'src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-26E17D108274365D9D1E-PROOF.ts';
const terminalFile = 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-62354-PROOF.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-F940D2080380-PROOF',
  title: 'Recorded sim type failures stay repaired',
  async run(ctx) {
    ctx.readProduct('src/cli/browser-door.ts');
    ctx.readProduct('apps/pwa/src/components/terminal/TerminalPanel.tsx');
    ctx.readProduct('apps/pwa/src/components/terminal/TerminalView.tsx');
    const check = spawnSync('node', ['--max-old-space-size=768', 'node_modules/typescript/bin/tsc', '--noEmit', '--noResolve', '--strict', '--skipLibCheck', '--target', 'es2022', '--module', 'esnext', '--moduleResolution', 'bundler', '--jsx', 'react-jsx', '--types', 'bun-types', '--pretty', 'false', desktop, parityFile, terminalFile, 'src/ux-sim/sim-world/types.ts'], { cwd: repo, encoding: 'utf8', timeout: 30000 });
    if (check.error || check.signal || check.status !== 2 || !check.stdout.includes('error TS2307:')) return simWorldFailure(`TypeScript did not complete the isolated diagnostic check: ${check.error?.message ?? check.signal ?? check.status}\n${check.stderr}\n${check.stdout}`);
    const errors = check.stdout.split('\n').filter(line => (line.startsWith(`${desktop}(`) && /error TS(?:2352|5097):/.test(line)) || (line.startsWith(`${parityFile}(`) && line.includes('error TS2322:')) || (line.startsWith(`${terminalFile}(`) && line.includes('error TS2345:')));
    if (errors.length !== 0) return simWorldFailure(`Expected no recorded diagnostics; got ${errors.join('\n')}`);
    const parityOutcome = await parity[0]!.run(ctx);
    if (!parityOutcome.ok) return parityOutcome;
    const terminalOutcome = await terminal[0]!.run(ctx);
    if (!terminalOutcome.ok) return terminalOutcome;
    ctx.recorder.event('type-repair', { recordedDiagnostics: 0, parity: 'passed', terminal: 'passed' });
    return { ok: true };
  },
}];
