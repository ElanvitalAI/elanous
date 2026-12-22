import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScreenLedger, type ScreenFrame } from '../../../../apps/desktop/src/computer-use-ledger.js';
import { createNativeComputerUseHost } from '../../../graph-runner/capability-providers/computer-use-host-native.js';
import { loadSupervisorPolicy } from '../../../graph-runner/capability-providers/computer-use-supervisor.js';
import { cmd, supervisedBrain } from '../elan/rtcu-elan-supervisor.js';
import { gatedDrive } from './rtcu-native-execute-through-gate.js';

// One desktop scene, two seeds (goal-contract proof budget). Only pixels, capture and OS input are synthetic.
for (const seed of [1, 2]) test(`RTCU-SCREEN-LEDGER-ALLOWLIST-LIVE seed ${seed}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'screen-allowlist-'));
  try {
    for (const edge of ['normal', 'foreign-window', 'same-app-window', 'foreign-app', 'outside', 'missing-window', 'window-bounds', 'target-override', 'repeat', 'normal-drag', 'drag-outside', 'drag-foreign-window', 'drag-same-app-window'] as const) {
      const plan = edge === 'repeat'
        ? Array.from({ length: loadSupervisorPolicy().repeat_frame_max }, () => cmd(`click ${seed} ${seed}`, 1))
        : [cmd(edge.includes('drag') ? `drag ${seed} ${seed} ${edge === 'drag-outside' ? 40 : 6} 6`
          : edge === 'outside' ? 'click 40 40' : `click ${seed} ${seed}`, 1)];
      const brain = supervisedBrain(join(root, edge, 'supervisor'), plan);
      if (edge === 'target-override') {
        const step = plan[0]!;
        Object.assign(step, { target: { x: 40, y: 40 } });
      }
      const target = brain.session.targetApp;
      const windowId = `window-${seed}`;
      const ledger = createScreenLedger({ dir: join(root, edge, 'screen'), allowedApps: [target], allowedWindows: [windowId] });
      const frame: ScreenFrame = {
        app: edge === 'foreign-app' ? 'synthetic-other-app' : target, windowId: edge === 'missing-window' ? undefined : windowId,
        width: 8, height: 8, pixels: new Uint8Array(8 * 8 * 4),
        regions: [{ kind: 'window', app: edge === 'foreign-window' ? 'synthetic-other-app' : target,
          windowId: edge === 'same-app-window' ? 'synthetic-other-window' : windowId, rect: edge === 'window-bounds' ? [4, 4, 8, 8] : [0, 0, 8, 8] }],
      };
      if (edge === 'drag-foreign-window' || edge === 'drag-same-app-window') {
        (frame.regions as Array<ScreenFrame['regions'][number]>).push({ kind: 'window', rect: [5, 5, 8, 8],
          app: edge === 'drag-foreign-window' ? 'synthetic-other-app' : target, windowId: 'synthetic-other-window' });
      }
      const applied: string[] = [];
      const { gateway, policy, supervisor, transport } = brain.host;
      const host = createNativeComputerUseHost({ gateway, policy, supervisor, transport,
        brain: (request, signal) => brain.host.bind(request, signal),
        screen: { ledger, capture: async () => frame },
        backend: { platform: 'synthetic', async apply(input) { applied.push(input.line); return { applied: true }; } },
      });
      const result = await gatedDrive(host, { goal: 'Click the allowed window', target_app: target, mode: 'drive' }, `${edge}-${seed}`);
      if (edge === 'normal' || edge === 'normal-drag') {
        expect(applied).toEqual(plan.map(step => step.line));
        expect(ledger.stopped).toBe(false);
        expect(ledger.rows().map(row => row.result)).toEqual(['pending', 'done']);
        expect(result.outcome).toBe('done');
      } else if (edge === 'repeat') {
        expect(result.outcome).toBe('needs-human');
        expect(result.evidence?.stopReason).toContain('repeat');
        expect(applied.length).toBe(loadSupervisorPolicy().repeat_frame_max - 1);
      } else {
        expect(applied).toEqual([]);
        expect(ledger.stopped).toBe(true);
        expect(ledger.rows().some(row => row.result === 'blocked')).toBe(true);
      }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
