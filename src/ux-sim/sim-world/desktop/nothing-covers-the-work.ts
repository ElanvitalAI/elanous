// Source-level guard for terminal controls. This is not a geometry or locale simulation.
import { readFileSync } from 'node:fs';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NOTHING-COVERS-THE-WORK', title: 'Terminal controls leave the work visible',
  async run() {
    const source = readFileSync('apps/pwa/src/components/terminal/TerminalView.tsx', 'utf8');
    if (!source.includes('data-terminal-controls-menu')) return simWorldFailure('Terminal controls are not in a menu');
    if (!source.includes("acpState !== 'OPEN' &&")) return simWorldFailure('Connected status is not hidden');
    return { ok: true };
  },
}];
