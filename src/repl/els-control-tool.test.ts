import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getToolRuntime } from '../tool-runtime/registry.js';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';
import { buildReplTools } from './index.js';

const originalSocket = process.env.ELANOUS_ELS_SOCKET;
// 출처: ELN-TUI-ELSCONTROL-TOOL doneCriterion — seeds 1..5 across both legacy and graph engines.
const targetSeeds = [1, 2, 3, 4, 5] as const;

afterEach(() => {
  if (originalSocket === undefined) delete process.env.ELANOUS_ELS_SOCKET;
  else process.env.ELANOUS_ELS_SOCKET = originalSocket;
});

test('Next TUI advertises ElsControl only with an els socket, registers it in tool-runtime registry, and dispatches through the registry', async () => {
  delete process.env.ELANOUS_ELS_SOCKET;
  expect(buildReplTools({ nextTui: true }).specs.some(spec => spec.name === 'ElsControl')).toBe(false);

  process.env.ELANOUS_ELS_SOCKET = '/tmp/els-control-unreachable.sock';
  expect(buildReplTools().specs.some(spec => spec.name === 'ElsControl')).toBe(false);
  const tools = buildReplTools({ nextTui: true });
  expect(tools.specs.filter(spec => spec.name === 'ElsControl')).toHaveLength(1);

  const runtime = getToolRuntime('ElsControl');
  expect(runtime?.id).toBe('ElsControl');
  let registryCalls = 0;
  const origRun = runtime!.run.bind(runtime);
  runtime!.run = async (...args) => {
    registryCalls += 1;
    return origRun(...args);
  };
  try {
    const result = await tools.dispatch('ElsControl', { action: 'read', pane: 'missing' });
    expect(JSON.parse(String(result))).toMatchObject({ tool: 'ElsControl', action: 'read', allowed: false, code: 'lookup-failed' });
    expect(registryCalls).toBe(1);
  } finally {
    runtime!.run = origRun;
  }
});

test('ELN-TUI-ELSCONTROL-TOOL: sim world els E-TUI-ELSCONTROL-TOOL passes across seeds 1-5 on both legacy and graph engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'els-control-sim-'));
  try {
    const verdicts: string[] = [];
    for (const seed of targetSeeds) {
      const summary = await runSimWorlds({
        worldId: 'els',
        seed,
        engine: 'both',
        only: 'E-TUI-ELSCONTROL-TOOL',
        expectBaseFile: null,
        stateRoot: root,
        runId: `ec-both-${seed}`,
        isolate: 'inline',
      });
      expect(summary.ok).toBe(true);
      for (const row of summary.scenarios) verdicts.push(`${row.engine}:${seed}:${row.scenario}:${row.verdict}`);
    }
    expect(verdicts).toEqual([
      'legacy:1:E-TUI-ELSCONTROL-TOOL:pass',
      'graph:1:E-TUI-ELSCONTROL-TOOL:pass',
      'legacy:2:E-TUI-ELSCONTROL-TOOL:pass',
      'graph:2:E-TUI-ELSCONTROL-TOOL:pass',
      'legacy:3:E-TUI-ELSCONTROL-TOOL:pass',
      'graph:3:E-TUI-ELSCONTROL-TOOL:pass',
      'legacy:4:E-TUI-ELSCONTROL-TOOL:pass',
      'graph:4:E-TUI-ELSCONTROL-TOOL:pass',
      'legacy:5:E-TUI-ELSCONTROL-TOOL:pass',
      'graph:5:E-TUI-ELSCONTROL-TOOL:pass',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000); // 출처: kernel.test.ts inline runs — allowance for 10 engine x seed runs on a loaded gate host.
