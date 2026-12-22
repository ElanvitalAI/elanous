// Synthetic events at the real drive entry: supervisor → native host → DOM or pixel delivery.
// Observation: one screen-ledger reason. Judgment: same action/app with a unique DOM target.
// Recovery: no DOM match retains pixels; uncertain DOM delivery stops without a pixel retry.
// Process lifecycle edges (setsid/double-fork/sync-busy/reaper/windows/inherited-fd): n/a, no process spawned.
import { join } from 'node:path';
import { createScreenLedger } from '../../../../apps/desktop/src/computer-use-ledger.js';
import { createNativeComputerUseHost, type NativeHostOptions } from '../../../graph-runner/capability-providers/computer-use-host-native.js';
import { cmd, supervisedBrain } from '../elan/rtcu-elan-supervisor.js';
import { gatedDrive } from '../desktop/rtcu-native-execute-through-gate.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

type HostFactory = typeof createNativeComputerUseHost;
export async function proveLayerUp(ctx: SimWorldScenarioContext, factory: HostFactory = createNativeComputerUseHost) {
  for (const variant of ['dom', 'absent', 'mismatch', 'failed', 'blocked', 'ledger-fault', 'resolver-fault', 'aborted'] as const) {
    const root = join(ctx.universeRoot, variant);
    const app = 'FixtureApp';
    const line = variant === 'blocked' ? 'click submit' : 'click 12 34';
    const planner = supervisedBrain(root, [cmd(line)]);
    const desktop = createScreenLedger({ dir: join(root, 'screen'), allowedApps: [app] });
    const delivered: string[] = [];
    const resolved: string[] = [];
    const { gateway, policy, supervisor, transport } = planner.host;
    const options: NativeHostOptions = { gateway, policy, supervisor, transport,
      brain: (request, signal) => planner.host.bind(request, signal),
      screen: { ledger: desktop, capture: async () => ({ app, width: 64, height: 64, // covers the planned click; one outside the frame stops the run
        pixels: new Uint8Array(64 * 64 * 4), regions: [] }) },
      backend: { platform: 'synthetic', async apply() { delivered.push('pixel'); return { applied: true }; } },
      dom: { async resolve(action, signal) {
        resolved.push(action.line);
        if (variant === 'absent') return null;
        if (variant === 'resolver-fault') throw new Error('page unavailable');
        if (variant === 'aborted') desktop.stop('Stopped during DOM resolution');
        if (variant === 'ledger-fault') desktop.append = () => { throw new Error('ledger fault'); };
        return { targetApp: variant === 'mismatch' ? 'OtherApp' : action.targetApp, line: action.line,
          async apply(run) {
            run.throwIfAborted();
            if (signal.aborted || desktop.rows().at(-1)?.reason !==
              'Pixel → DOM: a unique DOM target matches the supervised action in the bound app')
              throw new Error('DOM delivered without its reason');
            delivered.push('dom');
            if (variant === 'failed') throw new Error('DOM acknowledgement lost');
            return { applied: true };
          } };
      } },
    };
    const result = await gatedDrive(factory(options), { goal: 'Click the form field', target_app: app,
      irreversible: ['submit'], mode: 'drive' }, `layer-up-${variant}`);
    const reasons = desktop.rows().filter(row => row.reason?.startsWith('Pixel → DOM:'));
    ctx.recorder.event('rtcu.layer-up', { variant, delivered, resolved, outcome: result.outcome, reasons });
    const expected = variant === 'dom' || variant === 'failed' ? ['dom'] : variant === 'absent' ? ['pixel'] : [];
    if (JSON.stringify(delivered) !== JSON.stringify(expected)
      || ((variant === 'dom' || variant === 'absent') !== (result.outcome === 'done'))
      || reasons.length !== (variant === 'dom' || variant === 'failed' ? 1 : 0)
      || (variant === 'blocked' && resolved.length !== 0))
      return simWorldFailure(JSON.stringify({ variant, delivered, reasons, result }), 'layer replacement or fail-closed boundary diverged');
  }
  return { ok: true as const };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-SUPERVISOR-LAYER-UP-PROOF',
  title: 'Replace an admitted pixel click with DOM and persist one reason before delivery',
  run: ctx => proveLayerUp(ctx),
}];
