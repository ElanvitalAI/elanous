import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAgentEventBridge, createTerminalAgentStatus } from '../../../tui/agent-event-bridge.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELN-OSC-7501',
  title: 'eln turn status on one 16 GB machine',
  async run(ctx) {
    ctx.recorder.event('osc7501.world', { machines: 1, ramGb: 16, subscriptions: 1 });
    const transcript = join(ctx.universeRoot, 'terminal-output');
    for (const isTTY of [true, false]) {
      const terminal = createTerminalAgentStatus({ isTTY, write: (frame) => appendFileSync(transcript, frame) });
      const bridge = createAgentEventBridge({
        state() { throw new Error('synthetic socket failure'); },
        turn() {},
        notice() {},
      }, () => 'synthetic-turn', terminal);
      terminal.open();
      bridge.busy(true);
      bridge.approval(true);
      // Cancel the turn while approval is open, then close the terminal.
      bridge.busy(false);
      terminal.close();
      // A late approval settlement must never recreate the record.
      bridge.approval(false);
    }
    const observed = readFileSync(transcript, 'utf8');
    const expected = [
      '\x1b]7501;state=idle:app=eln\x1b\\',
      '\x1b]7501;state=working:app=eln\x1b\\',
      '\x1b]7501;state=blocked:kind=permission:app=eln\x1b\\',
      '\x1b]7501;state=idle:app=eln\x1b\\',
      '\x1b]7501;state=clear\x1b\\',
    ].join('');
    ctx.recorder.event('osc7501.output', { observed });
    return observed === expected ? { ok: true } : {
      ok: false,
      diff: `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}`,
    };
  },
}];
