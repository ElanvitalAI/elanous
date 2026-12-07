import { existsSync } from 'node:fs';
import { dashboardCanUseTty, dashboardTtyRefusalMessage } from '../../../terminal/tty-required.js';
import type { SimWorldScenario } from '../types.js';
import type { TerminalInputCase } from './tty-required-contract.js';

const cell = 'CLASSIC-DEL-LEAF-2-1';
const cases: readonly TerminalInputCase[] = [
  { input: 'interactive', stdin: { isTTY: true }, expected: 'allow' },
  { input: 'pipe', stdin: { isTTY: false }, expected: 'refuse' },
  { input: 'unknown', stdin: {}, expected: 'refuse' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'The terminal helper guards interactive input after dashboard helper retirement',
  async run({ recorder }) {
    const mismatches: string[] = [];
    for (const { input, stdin, expected } of cases) {
      recorder.event('terminal.tty-input', { synthetic: true, input, stdin });
      const decision = dashboardCanUseTty(stdin) ? 'allow' : 'refuse';
      recorder.event('terminal.tty-observed', { synthetic: true, input, decision });
      if (decision !== expected) mismatches.push(`${input}: expected ${expected}, observed ${decision}`);
    }

    const message = dashboardTtyRefusalMessage();
    const refusalGuidance = ['TTY', 'elanous ask', 'elanous repl'].every(text => message.includes(text))
      && !message.includes('    at ');
    if (!refusalGuidance) mismatches.push('Expected TTY refusal guidance with ask and repl commands and without a stack trace');

    const retiredHelperPresent = existsSync(new URL('../../../dashboard/tty-required.ts', import.meta.url));
    if (retiredHelperPresent) mismatches.push('The retired dashboard TTY helper still exists');

    const pass = mismatches.length === 0;
    recorder.event('done-when', { cell, synthetic: true, pass, retiredHelperPresent, refusalGuidance, mismatches });
    return pass ? { ok: true } : { ok: false, diff: mismatches.join('\n') };
  },
}];
