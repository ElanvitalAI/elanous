// CASE-REPAIR-2D227344-19086-1-REST-W1 — Ordinary scenes run concurrently while type-check gate is pending
// Proves that runSimKit schedules ready ordinary scenes concurrently without waiting for a pending type-check gate.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireSlot, releaseSlot } from '../../../kit/tsc-radius/index.js';
import { fileSlotPorts, loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import { runSimKit } from '../../simkit/run.js';
import type { SimWorldScenario, SimWorldSummary } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CASE-REPAIR-2D227344-19086-1-REST-W1',
    title: 'Ordinary scenes run concurrently while type-check gate is pending',
    async run(ctx) {
      const packRoot = join(ctx.universeRoot, 'src/ux-sim/worlds');
      const packsDir = join(packRoot, 'packs/demo');
      const scenesDir = join(ctx.universeRoot, 'src/ux-sim/sim-world/demo');
      mkdirSync(packsDir, { recursive: true });
      mkdirSync(scenesDir, { recursive: true });

      const tcModule = [
        "import ts from 'typescript';",
        'export function run(file: string) {',
        '  return ts.createProgram([file], { noEmit: true }).getSemanticDiagnostics();',
        '}',
        '',
      ].join('\n');
      const ordinaryModule = 'export async function run() { return { ok: true }; }\n';

      writeFileSync(join(scenesDir, 'tc-gate-one.ts'), tcModule);
      writeFileSync(join(scenesDir, 'tc-gate-two.ts'), tcModule);
      writeFileSync(join(scenesDir, 'ordinary-a.ts'), ordinaryModule);
      writeFileSync(join(scenesDir, 'ordinary-b.ts'), ordinaryModule);
      writeFileSync(
        join(packsDir, 'concurrent.yaml'),
        [
          'schema: 1',
          'world: demo',
          'scenarios:',
          '  - { id: TC-GATE-ONE, module: src/ux-sim/sim-world/demo/tc-gate-one.ts, typeCheck: true }',
          '  - { id: TC-GATE-TWO, module: src/ux-sim/sim-world/demo/tc-gate-two.ts, typeCheck: true }',
          '  - { id: ORDINARY-A, module: src/ux-sim/sim-world/demo/ordinary-a.ts }',
          '  - { id: ORDINARY-B, module: src/ux-sim/sim-world/demo/ordinary-b.ts }',
          '',
        ].join('\n'),
      );

      const baseSlots = loadTscRadiusPolicy().slots;
      const slotPolicy = { ...baseSlots, dir: join(ctx.universeRoot, 'type-check-slots'), pollSec: 0.01 };
      const slotPorts = fileSlotPorts(slotPolicy, () => {}, true);
      slotPorts.memory = () => ({ totalGb: 64, availableGb: 64 });
      slotPorts.cores = () => 16;

      const held = acquireSlot('gate-full', { pid: process.pid, owner: 'external-gate' }, slotPorts, slotPolicy, 0);
      assert.equal(held.ok, true, 'expected external type-check gate slot to be acquired');
      if (!held.ok) throw new Error('expected external gate slot');

      let gatePending = true;
      let typeChecks = 0, maxTypeChecks = 0, running = 0, maxRunning = 0;
      let activeOrdinary = 0;
      let maxConcurrentOrdinary = 0;
      let ordinaryCompleted = 0;
      let ordinaryOverlappedWhileGatePending = false;
      let tcStartedWhileGatePending = false;
      let releaseOverlapBarrier: (() => void) | null = null;
      const overlapBarrier = new Promise<void>((resolve) => {
        releaseOverlapBarrier = resolve;
      });
      let barrierTimeout: ReturnType<typeof setTimeout> | null = null;

      const releaseExternalGate = () => {
        if (!gatePending) return;
        gatePending = false;
        releaseSlot(held.entry, slotPorts, slotPolicy);
      };
      // Safety release in case ordinary scenes wait for the gate so the run terminates and reports the failure;
      // allow enough headroom for simkit-setup/isolation under host load before ordinary scenes start.
      // source: #65004
      const gateSafetyTimeout = setTimeout(releaseExternalGate, 4000);

      try {
        const result = await runSimKit({
          ref: 'demo/concurrent',
          packRoot,
          seeds: [1],
          engine: 'legacy',
          parallel: 2,
          isolate: 'sandbox',
          sandboxAvailable: () => null,
          parent: join(ctx.universeRoot, 'simkit-parent'),
          isolationDeps: { lockParent: join(ctx.universeRoot, 'iso-locks'), portFree: async () => true },
          // source: #65004
          typeCheckSlot: { waitMs: 6000, policy: slotPolicy, ports: slotPorts },
          runWorlds: async (req) => {
            const scene = req.only ?? '';
            const dir = join(req.stateRoot, 'sim-world', req.runId);
            mkdirSync(dir, { recursive: true });
            const summaryPath = join(dir, 'summary.json');

            running += 1; maxRunning = Math.max(maxRunning, running);
            if (scene.startsWith('ORDINARY-')) {
              if (!barrierTimeout) {
                // Release the barrier if ordinary scenes are serialized so the scene fails fast instead of hanging.
                // source: #65004
                barrierTimeout = setTimeout(() => releaseOverlapBarrier?.(), 500);
              }
              activeOrdinary += 1;
              if (activeOrdinary > maxConcurrentOrdinary) maxConcurrentOrdinary = activeOrdinary;
              if (gatePending && activeOrdinary >= 2) {
                ordinaryOverlappedWhileGatePending = true;
                releaseOverlapBarrier?.();
              }
              await overlapBarrier;
              activeOrdinary -= 1;
              ordinaryCompleted += 1;
              if (ordinaryCompleted >= 2) releaseExternalGate();
            } else {
              if (gatePending) tcStartedWhileGatePending = true;
              typeChecks += 1; maxTypeChecks = Math.max(maxTypeChecks, typeChecks);
              await new Promise<void>((resolve) => setTimeout(resolve, 40)); // wait-reason: long enough for a second type check to overlap if the limit were lost
              typeChecks -= 1;
            }

            running -= 1;
            const summary: SimWorldSummary & { readonly summaryPath: string } = {
              schema: 'sim-world.summary/1',
              runId: req.runId,
              seed: req.seed,
              engine: req.engine,
              only: req.only ?? null,
              worlds: ['demo'],
              mainSha: null,
              sourceHead: null,
              expectBase: null,
              counts: {
                pass: 1,
                xfail: 0,
                promoted: 0,
                'promote-required': 0,
                regression: 0,
                'ratchet-violation': 0,
                'infra-error': 0,
                unlisted: 0,
                'wrong-reason-red': 0,
                unmeasured: 0,
                malformed: 0,
                'contract-violation': 0,
              },
              scenarios: [{
                world: 'demo',
                scenario: scene,
                engine: 'legacy',
                seed: req.seed,
                expected: 'green',
                actual: 'pass',
                verdict: 'pass',
                diffFirstLine: null,
                observedReason: null,
                wallMs: 5,
                dir,
              }],
              worldWallMs: { demo: 5 },
              replay: null,
              events: [],
              ok: true,
              summaryPath,
            };
            writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);
            return summary;
          },
        });

        ctx.recorder.event('ordinary-concurrent-while-gate-pending', {
          maxConcurrentOrdinary, maxTypeChecks, maxRunning,
          ordinaryOverlappedWhileGatePending,
          tcStartedWhileGatePending,
          verdict: result.receipt.verdict,
          runs: result.receipt.runs.length,
        });

        assert.equal(tcStartedWhileGatePending, false, 'type-check scenes must wait for the pending type-check gate');
        assert.ok(maxConcurrentOrdinary >= 2, `expected >= 2 concurrent ordinary scenes, got ${maxConcurrentOrdinary}`);
        assert.equal(ordinaryOverlappedWhileGatePending, true, 'ordinary scenes must overlap while type-check gate is pending');
        assert.equal(maxTypeChecks, 1, 'two type checks never run at once where the server has one place');
        assert.ok(maxRunning <= 2, `never more than the width at once, got ${maxRunning}`);
        assert.equal(result.receipt.verdict, 'green');
        assert.equal(result.receipt.runs.length, 4);

        return { ok: true, reason: 'Two ordinary scenes overlapped while the type-check gate was pending.' };
      } finally {
        if (barrierTimeout) clearTimeout(barrierTimeout);
        clearTimeout(gateSafetyTimeout);
        releaseExternalGate();
      }
    },
  },
];
