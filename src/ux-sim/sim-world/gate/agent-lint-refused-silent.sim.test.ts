import { expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './agent-lint-refused-silent.js';

// 출처: the scene builds a throwaway git repo and runs four gate checks plus three supervisor ticks — loaded hosts take > 5 s
setDefaultTimeout(120_000);

test('gate/AGENT-LINT-REFUSED-SILENT pack and expect table are wired and green', () => {
  const pack = parse(readFileSync(join(import.meta.dir, '../../worlds/packs/gate/agent-lint-refused-silent.yaml'), 'utf8')) as { world: string; scenarios: Array<{ id: string; module: string }> };
  expect(pack.world).toBe('gate');
  expect(pack.scenarios).toEqual([{ id: 'AGENT-LINT-REFUSED-SILENT', module: 'src/ux-sim/sim-world/gate/agent-lint-refused-silent.ts' }]);
  const table = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/gate/agent-lint-refused-silent.json'), 'utf8')) as { entries: Record<string, { expect: string }> };
  expect(table.entries['gate/AGENT-LINT-REFUSED-SILENT']?.expect).toBe('green');
});

test('gate/AGENT-LINT-REFUSED-SILENT passes (pregate RED on a new refusal · runtime incident ⊕ audited tick stop)', async () => {
  const scenario = simWorldScenarios[0]!;
  const root = mkdtempSync(join(tmpdir(), 'agent-lint-refused-'));
  try {
    const events: Array<{ name: string; data: unknown }> = [];
    const ctx: SimWorldScenarioContext = {
      world: 'gate', scenarioId: scenario.id, seed: 1, engine: 'legacy', universeRoot: root,
      recorder: { ...createSimWorldRecorder({ dir: join(root, 'rec'), world: 'gate', scenario: scenario.id, seed: 1, engine: 'legacy' }), event: (name, data) => events.push({ name, data }) },
      random: () => 0.5,
      device: () => { throw new Error('no devices'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
    };
    expect(await scenario.run(ctx)).toEqual({ ok: true });
    expect(events.map(e => e.name)).toEqual(['gate.agent-lint-refused.pregate', 'gate.agent-lint-refused.runtime', 'gate.agent-lint-refused.healed']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
