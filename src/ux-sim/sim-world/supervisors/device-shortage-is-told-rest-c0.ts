import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerSimCommands } from '../../../cli/sim-cli.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { loadMockScenarioCatalog } from '../../mock-scenario-catalog.js';
import { listMockDeviceRequests, renderMockDeviceRequests } from '../../mock-device-requests.js';
import { superviseSimDeviceShortages } from '../../sim-coverage.js';
import { simWorldScenarios as existingProof } from './GOAL-BROWSER-REAL-DEVICE-LANE-NEXT-PROOF.js';
import type { SimWorldDeviceDef, SimWorldScenario } from '../types.js';

export const simWorldDevices: readonly SimWorldDeviceDef<ReturnType<typeof loadMockScenarioCatalog>>[] = [{
  id: 'SIM-COVERAGE-SUPERVISOR-INPUT',
  title: 'Isolated uncovered simulated device catalog',
  create() {
    const catalog = loadMockScenarioCatalog();
    const clock = catalog.sourceModules.find(m => m.path === 'src/ux-sim/fake-clock.ts');
    assert.ok(clock);
    return { ...catalog, sourceModules: [clock] };
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DEVICE-SHORTAGE-IS-TOLD-REST-C0',
  title: 'Uncovered simulation devices are explicitly reported',
  devices: ['SIM-COVERAGE-SUPERVISOR-INPUT'],
  async run(ctx) {
    const oldRoot = getTestStateRoot();
    setTestStateRoot(ctx.universeRoot);
    try {
      const limited = ctx.device<ReturnType<typeof loadMockScenarioCatalog>>('SIM-COVERAGE-SUPERVISOR-INPUT');
      const supervised = superviseSimDeviceShortages({ catalog: limited });
      assert.deepEqual(supervised.coverage.uncoveredPaths.map(p => p.path), ['src/ux-sim/fake-clock.ts']);
      assert.equal(supervised.missing.length, 1);
      assert.equal(supervised.missing[0]!.cellId, 'SIM-COV-2D5BE6735C901B5B');
      assert.equal(supervised.missing[0]!.boundary, 'Uncovered simulation code path: src/ux-sim/fake-clock.ts');
      const requests = listMockDeviceRequests({ catalog: limited });
      const shown = JSON.parse(renderMockDeviceRequests(requests));
      assert.equal(shown.missing.length, 1);
      assert.equal(shown.missing[0].cellId, 'SIM-COV-2D5BE6735C901B5B');
      assert.equal(shown.missing[0].boundary, 'Uncovered simulation code path: src/ux-sim/fake-clock.ts');
      assert.deepEqual(superviseSimDeviceShortages({ catalog: limited }).missing, supervised.missing);
      assert.equal(listMockDeviceRequests({ catalog: limited }).length, 1);
      ctx.recorder.event('uncovered-device-reported', { cellId: shown.missing[0].cellId });
      const cliRoot = join(ctx.universeRoot, 'cli');
      mkdirSync(cliRoot);
      setTestStateRoot(cliRoot);
      const lines: string[] = [];
      const oldLog = console.log;
      const oldExit = process.exitCode;
      try {
        console.log = (...parts: unknown[]) => { lines.push(parts.map(String).join(' ')); };
        const program = new Command().exitOverride();
        registerSimCommands(program);
        await program.parseAsync(['sim', 'coverage', '--json'], { from: 'user' });
        const cliReport = JSON.parse(lines.join('\n')) as { missingDevices: Array<{ state: string; boundary: string }> };
        assert.ok(cliReport.missingDevices.length > 0);
        assert.ok(cliReport.missingDevices.every(row => row.state === 'missing' && row.boundary.startsWith('Uncovered simulation code path: ')));
      } finally {
        console.log = oldLog;
        process.exitCode = oldExit;
      }
      setTestStateRoot(oldRoot ?? null);
      const previous = await existingProof[0]!.run(ctx);
      if (!previous.ok) return previous;
      return { ok: true };
    } finally {
      setTestStateRoot(oldRoot ?? null);
    }
  },
}];
