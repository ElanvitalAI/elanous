// Observation: live input deliveries and both supervisor and desktop stop ledgers.
// Judgment: repeated clicks, lost target scope and apps outside the trusted allowlist.
// Recovery: cancel input and persist a stop for human handoff; normal runs never intervene.
import { join } from 'node:path';
import { createScreenLedger } from '../../../../apps/desktop/src/computer-use-ledger.js';
import { createNativeComputerUseHost } from '../../../graph-runner/capability-providers/computer-use-host-native.js';
import { loadSupervisorPolicy, readSupervisorLedger } from '../../../graph-runner/capability-providers/computer-use-supervisor.js';
import { cmd, supervisedBrain } from '../elan/rtcu-elan-supervisor.js';
import { gatedDrive } from './rtcu-native-execute-through-gate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-ELAN-SUPERVISOR-LIVE',
  title: 'Live supervisor stops runaway clicks and scope loss without normal-run interventions',
  async run(ctx) {
    const policy = loadSupervisorPolicy();
    const cases = ['normal', 'repeat', 'window', 'allowlist', 'capture-fault'] as const;
    for (const kind of cases) {
      const root = join(ctx.universeRoot, `supervisor-live-${ctx.seed}-${kind}`);
      // Synthetic app identities come from the bound world fixture, never a host/account catalog.
      const brain = supervisedBrain(root, kind === 'repeat'
        ? Array.from({ length: policy.repeat_frame_max }, () => cmd('click 12 34', 1))
        : [cmd('click 12 34', 1), cmd('press enter', 1)]);
      const app = brain.session.targetApp;
      const otherApp = `${app}-outside`;
      const ledger = createScreenLedger({ dir: join(root, 'screen'),
        allowedApps: [kind === 'allowlist' ? otherApp : app] });
      const { gateway, policy: budget, supervisor, transport } = brain.host;
      const applied: string[] = [];
      const modes: string[] = [];
      const client = transport!();
      const host = createNativeComputerUseHost({ gateway, policy: budget, supervisor,
        transport: () => ({ ...client, async callTool(name, args) {
          const reply = await client.callTool(name, args);
          // Keep the runaway task active so termination must issue the real stop tool.
          return kind === 'repeat' && name === 'freefall_task_status'
            ? { structuredContent: { task_id: 7, state: 'active' } } : reply;
        } }),
        brain: (request, signal) => brain.host.bind(request, signal),
        screen: { ledger, capture: async () => {
          if (kind === 'capture-fault') throw new Error('synthetic observation failure');
          // The frame covers the planned click (12, 34): out-of-frame clicks are a scope stop (RTCU-SCREEN-LEDGER-ALLOWLIST-LIVE).
          return { app: kind === 'window' ? otherApp : app, width: 64, height: 64,
            pixels: new Uint8Array(64 * 64 * 4).fill(ctx.seed), regions: [] };
        } },
        backend: { platform: 'synthetic', async apply(action, signal) {
          signal.throwIfAborted();
          applied.push(action.line);
          modes.push(action.mode);
          return { applied: true };
        } },
      });
      const result = await gatedDrive(host, { mode: 'drive', goal: 'Exercise live supervision', target_app: app }, kind);
      const stops = readSupervisorLedger(root).filter(row => row.type === 'computer-use.stop');
      const desktopStops = ledger.rows().filter(row => row.kind === 'stop');
      const stopCalls = brain.calls.filter(call => call.name === 'freefall_stop');
      const seen = { kind, outcome: result.outcome, mode: result.evidence?.mode,
        applied: applied.length, stops: stops.length, desktopStops: desktopStops.length, stopCalls: stopCalls.length };
      ctx.recorder.event('desktop.supervisor-live', seen);
      const fail = () => simWorldFailure(JSON.stringify(seen), `${kind}: live supervision contract failed`);
      if (result.evidence?.mode !== 'drive' || modes.some(mode => mode !== 'drive')) return fail();
      if (kind === 'normal') {
        if (result.outcome !== 'done' || applied.join('|') !== 'click 12 34|press enter'
          || stops.length || desktopStops.length || stopCalls.length) return fail();
      } else if (kind === 'repeat') {
        if (result.outcome !== 'needs-human' || result.evidence?.stopReason !== 'supervisor: repeat-frame'
          || applied.length !== policy.repeat_frame_max - 1 || stops.length !== 1 || stopCalls.length !== 1) return fail();
      } else {
        if (result.outcome === 'done' || applied.length) return fail();
        if (kind !== 'capture-fault' && (!ledger.signal.aborted || ledger.canWrite() || desktopStops.length !== 1)) return fail();
      }
    }
    return { ok: true };
  },
}];
