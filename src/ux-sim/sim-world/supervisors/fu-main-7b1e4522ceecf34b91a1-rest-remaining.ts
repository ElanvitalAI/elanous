import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly } from '../../../land-graph/train/proof-only.js';
import { simWorldScenarios as desktopScenarios } from '../desktop/fu-edge-chat-back-to-message-e1-rest-u1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repoRoot = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-MAIN-7B1E4522CEECF34B91A1-REST-REMAINING',
    title: 'Proof-only landing evidence and desktop chat back-to-message scene stay green',
    async run(ctx) {
      try {
        // C1 & U1: Exercise proofOnly directly at the real entry point with empty body vs explicit tests-only declaration.
        const policy = parseLandTrainPolicy(
          readFileSync(join(repoRoot, 'graphs/policies/land-train.yaml'), 'utf8'),
        );
        const cell = 'FU-EDGE-CHAT-BACK-TO-MESSAGE-E1-REST-U1';
        const files = [
          { path: 'src/ux-sim/sim-world/desktop/fu-edge-chat-back-to-message-e1-rest-u1.sim.test.ts', removed: '0' },
          { path: 'src/ux-sim/sim-world/desktop/fu-edge-chat-back-to-message-e1-rest-u1.ts', removed: '0' },
          { path: 'src/ux-sim/worlds/expect/desktop/fu-edge-chat-back-to-message-e1-rest-u1.json', removed: '0' },
          { path: 'src/ux-sim/worlds/packs/desktop/fu-edge-chat-back-to-message-e1-rest-u1.yaml', removed: '0' },
        ];
        const facts = {
          ...policy.proofOnly!,
          kinds: policy.systemLands!.kinds,
          names: [cell],
          cells: [{ id: cell, kind: 'code', owner: 'TC' }],
        };

        const refusal = proofOnly(files, { ...facts, body: '' });
        assert.deepEqual(refusal, {
          cell,
          owner: 'TC',
          reason: `proof only: ${cell} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`,
        });

        const accepted = proofOnly(files, {
          ...facts,
          body: 'Changes: tests only — adds focused FU-EDGE-CHAT-BACK-TO-MESSAGE-E1-REST-U1 evidence without changing product behavior.',
        });
        assert.equal(accepted, null);
        ctx.recorder.event('proof-only.checked', { cell, refusalOwner: refusal?.owner ?? null, accepted: accepted === null });

        // E1: The already-delivered desktop back-to-message scene stays pinned and green.
        const desktop = desktopScenarios.find((item) => item.id === cell);
        assert.ok(desktop, `missing desktop scenario ${cell}`);
        const desktopResult = await desktop.run({
          ...ctx,
          world: 'desktop',
          scenarioId: desktop.id,
          universeRoot: join(ctx.universeRoot, 'desktop-e1'),
        });
        assert.deepEqual(desktopResult, { ok: true });
        ctx.recorder.event('desktop-e1.pinned', { ok: desktopResult.ok });

        return { ok: true };
      } catch (error) {
        return simWorldFailure(`FU-MAIN-7B1E4522CEECF34B91A1-REST-REMAINING: ${String(error)}`);
      }
    },
  },
];
