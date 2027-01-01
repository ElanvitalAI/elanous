import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authorLiveComputerUseScenario, keepLiveComputerUseScenario, readLiveComputerUseScenario } from './computer-use-scenario.js';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';

test('desktop live scenario reaches the unverified replay without claiming success', async () => {
  const root = mkdtempSync(join(tmpdir(), 'live-scenario-world-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'live-scenario-world', worldId: 'desktop',
      only: 'A-RUN-BECOMES-A-KEPT-SCENARIO', seed: 1, engine: 'legacy', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(false);
    expect(result.scenarios.map(row => [row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['fail', 'wrong-reason-red', 'live-replay-unverified'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('live scenario is bound to its run, reusable and refuses altered instructions', () => {
  const root = mkdtempSync(join(tmpdir(), 'live-scenario-store-'));
  try {
    const source = { graphId: 'graph', runId: 'run', nodeId: 'screen' };
    const scenario = authorLiveComputerUseScenario({ ...source, targetApp: 'FixtureApp', actions: [
      { kind: 'click', x: 12, y: 34 }, { kind: 'person-types' },
    ] });
    keepLiveComputerUseScenario(root, scenario);
    keepLiveComputerUseScenario(root, scenario);
    expect(readLiveComputerUseScenario(root, source)).toBe(scenario.yaml);
    expect(readLiveComputerUseScenario(root, { ...source, runId: 'another' })).toBeUndefined();
    expect(scenario.yaml).toContain('Enter the required text yourself');
    expect(scenario.yaml).not.toContain('fixture-secret-82');
    const dir = join(root, 'computer-use', 'scenarios');
    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    const file = join(dir, files[0]!);
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    raw.yaml = raw.yaml.replace('Click at 12 34', 'Click at 99 99');
    writeFileSync(file, JSON.stringify(raw));
    expect(readLiveComputerUseScenario(root, source)).toBeUndefined();
    expect(() => keepLiveComputerUseScenario(root, scenario)).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
