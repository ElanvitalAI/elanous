// Live drive path with a synthetic planner and input receiver. No real desktop is touched.
// Proc lifecycle edges (setsid, double-fork, sync-busy, reaper, Windows process, inherited-fd):
// n/a: this layer only adds planner context and starts no process.
import { join } from 'node:path';
import { createScreenLedger } from '../../../../apps/desktop/src/computer-use-ledger.js';
import { createNativeComputerUseHost } from '../../../graph-runner/capability-providers/computer-use-host-native.js';
import { cmd, supervisedBrain } from '../elan/rtcu-elan-supervisor.js';
import { gatedDrive } from '../desktop/rtcu-native-execute-through-gate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function shortcutScene(id: string, title: string, selected?: string[]): SimWorldScenario { return {
  id, title,
  async run(ctx) {
    const cases = [
      { id: 'windows', platform: 'win32', expected: ['hotkey ctrl+a', 'hotkey ctrl+c', 'hotkey ctrl+f'] },
      { id: 'mac', platform: 'darwin', expected: ['hotkey cmd+a', 'hotkey cmd+c', 'hotkey cmd+f'] },
      { id: 'unknown', platform: 'synthetic', expected: ['click 12 34'] },
      { id: 'scope', platform: 'darwin', expected: [] },
      { id: 'confirmation', platform: 'win32', expected: [] },
    ];
    for (const item of cases.filter(item => !selected || selected.includes(item.id))) {
      const root = join(ctx.universeRoot, `shortcuts-${ctx.seed}-${item.id}`);
      const brain = supervisedBrain(root);
      const app = brain.session.targetApp;
      const ledger = createScreenLedger({ dir: join(root, 'screen'), allowedApps: [app] });
      const client = brain.host.transport!();
      let planned = ['click 12 34'];
      let advertised = false;
      // The synthetic planner consumes the actual freefall_run_task payload. Without the new
      // context it uses its pixel fallback; assertions below pin chords independently of policy.
      const transport = () => ({ ...client, async callTool(name: Parameters<typeof client.callTool>[0], args: Record<string, unknown>) {
        if (name === 'freefall_run_task') {
          const advice = JSON.parse(String(args.text)).keyboard_shortcuts;
          advertised = !!advice;
          if (advice?.instruction?.includes('Prefer a listed keyboard shortcut')) {
            planned = ['select-all', 'copy', 'find'].map(id =>
              advice.actions.find((action: { id: string }) => action.id === id)?.line ?? 'click 12 34');
          }
        }
        return client.callTool(name, args);
      } });
      brain.session.commands = async () => [{ type: 'computer.commands', id: 'plan', session: 's', ts: 1,
        data: { cmds: planned.map(line => cmd(line, 1)) } }];
      const applied: string[] = [];
      const host = createNativeComputerUseHost({ ...brain.host, transport,
        brain: (request, signal) => brain.host.bind(request, signal),
        screen: { ledger, capture: async () => ({ app: item.id === 'scope' ? `${app}-outside` : app,
          // The fallback click (12, 34) must be inside the captured frame.
          width: 64, height: 64, pixels: new Uint8Array(64 * 64 * 4).fill(ctx.seed), regions: [] }) },
        backend: { platform: 'synthetic', async apply(action, signal) {
          signal.throwIfAborted();
          if (action.mode !== 'drive') throw new Error('expected live drive');
          applied.push(action.line);
          return { applied: true };
        } },
      });
      // Trusted world fact describes the target, not the Linux controller running this scene.
      host.inputEngine = { platform: item.platform };
      const result = await gatedDrive(host, { mode: 'drive', goal: 'Select all, copy, then find', target_app: app,
        irreversible: item.id === 'confirmation' ? ['hotkey'] : [] }, item.id);
      const blocked = item.id === 'scope' || item.id === 'confirmation';
      const seen = { case: item.id, advertised, applied, outcome: result.outcome, mode: result.evidence?.mode,
        stopReason: result.evidence?.stopReason };
      ctx.recorder.event('rtcu.shortcuts', seen);
      if (JSON.stringify(applied) !== JSON.stringify(item.expected) || result.evidence?.mode !== 'drive'
        || advertised !== (item.platform !== 'synthetic') || (blocked ? result.outcome === 'done' : result.outcome !== 'done'))
        return simWorldFailure(JSON.stringify(seen), 'keyboard shortcut live delivery contract failed');
      if (item.id === 'scope' && !ledger.signal.aborted)
        return simWorldFailure(JSON.stringify(seen), 'scope loss did not stop the screen ledger');
      if (item.id === 'confirmation' && result.evidence?.stopReason !== 'supervisor: unconfirmed-irreversible')
        return simWorldFailure(JSON.stringify(result), 'shortcut bypassed irreversible confirmation');
    }
    return { ok: true };
  },
}; }

export const simWorldScenarios: readonly SimWorldScenario[] = [
  shortcutScene('GOAL-RTCU-KEYBOARD-SHORTCUT-LAYER-PROOF', 'Target OS shortcuts reach the live planner and supervised input'),
  shortcutScene('GOAL-RTCU-KEYBOARD-SHORTCUT-LAYER-FIX-PROOF', 'Merged-main shortcut advertisement and fallback delivery'),
  shortcutScene('RTCU-KEYBOARD-SHORTCUT-SCOPE-LOSS', 'Advertised shortcut stops when capture loses the target app', ['scope']),
  shortcutScene('RTCU-KEYBOARD-SHORTCUT-CONFIRMATION', 'Advertised shortcut requires irreversible confirmation', ['confirmation']),
];
