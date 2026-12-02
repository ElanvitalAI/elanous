import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getTestStateRoot, setTestStateRoot } from '../nexus/paths.js';
import {
  createWorld,
  destroyWorld,
  diffScenarioReceipts,
  runWorldScenario,
  writeScenarioStopSwitch,
} from './world.js';

const roots: string[] = [];
const priorTestRoot = getTestStateRoot();

afterEach(() => {
  setTestStateRoot(priorTestRoot ?? null);
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe('SIM-SCENARIO-TARGET-WIRE', () => {
  test('diffScenarioReceipts compares nested JSON receipts deterministically and refuses non-JSON values', () => {
    const equal = diffScenarioReceipts(
      { pass: true, observations: [{ event: 'a', verdict: 'ok' }] },
      { observations: [{ verdict: 'ok', event: 'a' }], pass: true },
    );
    expect(equal).toEqual({ equal: true, differences: [] });

    const different = diffScenarioReceipts(
      { pass: true, observations: [{ event: 'a', verdict: 'ok' }] },
      { pass: false, observations: [{ event: 'a', verdict: 'fail' }, { event: 'b', verdict: 'ok' }] },
    );
    expect(different.equal).toBe(false);
    expect(different.differences.map((row) => row.path)).toEqual([
      '$.observations[0].verdict',
      '$.observations[1]',
      '$.pass',
    ]);

    expect(() => diffScenarioReceipts({ bad: Number.NaN }, { bad: 1 })).toThrow('finite JSON numbers');
  });

  test('writeScenarioStopSwitch requires --test isolation and blocks escapes outside the test root', () => {
    setTestStateRoot(null);
    expect(() => writeScenarioStopSwitch('/tmp/nope.stop')).toThrow('sim stop requires --test isolated mode');

    const root = realpathSync(mkdtempSync(join(tmpdir(), 'sim-stop-switch-')));
    roots.push(root);
    setTestStateRoot(root);

    expect(() => writeScenarioStopSwitch(join(root, '..', 'outside.stop'))).toThrow('must stay inside the active --test universe');

    const written = writeScenarioStopSwitch('stops/abort.stop', 'budget-cap');
    expect(written.stopFile).toBe(join(root, 'stops', 'abort.stop'));
    expect(JSON.parse(readFileSync(written.stopFile, 'utf8'))).toMatchObject({ stopped: true, reason: 'budget-cap' });
  });

  test('runWorldScenario enforces real-target guards and stop switch before launching runner', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'sim-world-target-wire-')));
    roots.push(root);
    setTestStateRoot(root);
    const worldFile = join(root, 'w.yaml');
    writeFileSync(worldFile, 'world: wire-world\ndevices: [fake-clock]\nevents: []\n', { mode: 0o600 });
    const world = await createWorld(worldFile);
    try {
      const noGuards = join(root, 'no-guards.yaml');
      writeFileSync(noGuards, 'world: wire-world\ntarget: real\nsteps: []\n');
      await expect(runWorldScenario(world, noGuards)).rejects.toThrow('real target requires all four safety guard declarations');

      const stopSwitch = writeScenarioStopSwitch('halts/run.stop', 'pre-existing-stop');
      const withStop = join(root, 'with-stop.yaml');
      writeFileSync(withStop, [
        'world: wire-world',
        'target: real',
        'real:',
        '  allowWrites: []',
        '  budget: { llmCalls: 0, wallClockMs: 0, externalWrites: 0 }',
        '  syntheticMarker: true',
        `  stopFile: ${stopSwitch.stopFile}`,
        '  targets: []',
        'steps: []',
      ].join('\n'));
      await expect(runWorldScenario(world, withStop)).rejects.toThrow('real target stop switch active');
    } finally {
      await destroyWorld(world);
    }
  });
});
