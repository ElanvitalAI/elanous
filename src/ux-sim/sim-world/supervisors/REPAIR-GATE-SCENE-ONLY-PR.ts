import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runRepairScenes } from '../../../self-implement/seams.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-GATE-SCENE-ONLY-PR',
  title: 'A scene-only repair runs its scene and uncovered changes fail closed',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'repair-scene-'));
    try {
      const worlds = join(root, 'src/ux-sim/worlds');
      mkdirSync(worlds, { recursive: true });
      writeFileSync(join(worlds, 'sim-world-supervisors.yaml'), 'schema: 1\nworld: supervisors\nscenarios:\n  - id: SAMPLE\n    module: src/ux-sim/sim-world/supervisors/sample.ts\n');
      const calls: string[][] = [];
      const run = async (_cmd: string, args: string[]) => {
        calls.push(args);
        return { code: 0, stdout: 'scene passed', stderr: '', timedOut: false };
      };
      const invoke = (changed: string[]) => runRepairScenes(root, changed, 60_000, Date.now(), run, 'base');
      const scene = await invoke(['src/ux-sim/sim-world/supervisors/sample.ts']);
      const companion = await invoke(['src/ux-sim/sim-world/supervisors/sample.ts', 'src/ux-sim/worlds/expect/supervisors/SAMPLE.json']);
      const expectationOnly = await invoke(['src/ux-sim/worlds/expect/supervisors/SAMPLE.json']);
      const unknownExpectation = await invoke(['src/ux-sim/worlds/expect/supervisors/OTHER.json']);
      const missing = await invoke(['src/uncovered.ts']);
      const mixed = await invoke(['src/ux-sim/sim-world/supervisors/sample.ts', 'src/uncovered.ts']);
      const failed = await runRepairScenes(root, ['src/ux-sim/sim-world/supervisors/sample.ts'], 60_000, Date.now(), async () => ({ code: 1, stdout: '', stderr: 'red', timedOut: false }), 'base');
      const ok = scene.passed && scene.testStepExecuted && companion.passed && expectationOnly.passed && !unknownExpectation.passed && calls.length === 3 && calls[0]?.includes('SAMPLE') && !missing.passed && !missing.testStepExecuted && !mixed.passed && !mixed.testStepExecuted && !failed.passed && failed.testStepExecuted;
      ctx.recorder.event('repair.scene.gate', { scene, missing, failed, calls });
      return ok ? { ok: true } : simWorldFailure('scene repair gate did not match contract');
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
