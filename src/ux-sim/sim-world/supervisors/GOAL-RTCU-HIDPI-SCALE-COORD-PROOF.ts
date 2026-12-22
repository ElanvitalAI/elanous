import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createScreenLedger, type ScreenFrame } from '../../../../apps/desktop/src/computer-use-ledger.js';
import { createNativeComputerUseHost, type NativeInputCommand } from '../../../graph-runner/capability-providers/computer-use-host-native.js';
import { supervisedBrain } from '../elan/rtcu-elan-supervisor.js';
import { supervisedStep } from '../desktop/rtcu-native-execute-through-gate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Synthetic capture and input devices; the live supervisor, host, mapping and screen ledger are real.
// Process lifecycle edges (setsid/double-fork/sync-busy/reaper/windows/inherited-fd): n/a, no process launch.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-HIDPI-SCALE-COORD-PROOF',
  title: 'Scale-2 capture pixels reach native input once, with origin and refusal evidence',
  async run(ctx) {
    const brain = supervisedBrain(join(ctx.universeRoot, 'brain'));
    const ledger = createScreenLedger({ dir: join(ctx.universeRoot, 'screen'), allowedApps: ['FixtureApp'] });
    let geometry: ScreenFrame['inputGeometry'] = { scale: 2, origin: [-100, 50] };
    const received: NativeInputCommand[] = [];
    const host = createNativeComputerUseHost({ ...brain.host, brain: brain.host.bind,
      screen: { ledger, capture: async () => ({ app: 'FixtureApp', width: 128, height: 96,
        pixels: new Uint8Array(128 * 96 * 4), regions: [], inputGeometry: geometry }) },
      backend: { platform: 'synthetic', async apply(input) { received.push(input); return { applied: true }; } },
    });
    const signal = new AbortController().signal;
    const session = await host.bind({ data: { mode: 'drive' } }, signal, 'drive');
    const rows: unknown[] = [];
    try {
      for (const [index, line] of ['click 40 20', 'drag 0 0 126 94', 'scroll 40 20 -3', 'type 40 20'].entries()) {
        rows.push(await supervisedStep(session, { cmd_id: `scale-${index}`, line }, signal));
      }
      const beforeRefusal = received.length;
      geometry = { scale: 0, origin: [-100, 50] };
      const invalid = await supervisedStep(session, { cmd_id: 'invalid', line: 'click 40 20' }, signal);
      geometry = { scale: 2, origin: [-100, 50] };
      // Last: a click outside the captured screen stops the whole run.
      const outside = await supervisedStep(session, { cmd_id: 'outside', line: 'click 128 20' }, signal)
        .catch((error: unknown) => ({ ok: false, reason: error instanceof Error ? error.message : String(error) }));
      const lines = received.map(row => row.line);
      const reason = (reply: unknown) => reply && typeof reply === 'object' && 'reason' in reply ? reply.reason : undefined;
      ctx.recorder.event('rtcu.hidpi.input', { scale: 2, lines, outside, invalid, ledgerRows: ledger.rows().length });
      if (!isDeepStrictEqual(lines, ['click -80 60', 'drag -100 50 -37 97', 'scroll -80 60 -3', 'type 40 20'])
        || rows.some(row => !(row as { ok: boolean }).ok)
        || received.length !== beforeRefusal
        || !String(reason(outside)).endsWith('click outside the captured screen') || !ledger.stopped || reason(invalid) !== 'invalid capture geometry'
        || ledger.rows().filter(row => row.result === 'done').length !== rows.length)
        return simWorldFailure(JSON.stringify({ lines, rows, outside, invalid }), 'scale-2 native input differs');
      return { ok: true };
    } finally { await session.close(); }
  },
}];
