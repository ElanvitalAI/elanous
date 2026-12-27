import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { simWorldScenarios } from './guardian-nexus-door-probe.js';
import type { SimWorldScenarioContext } from '../types.js';

test('door probe is registered and records both requests before exposing the missing Guardian facts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nexus-door-scene-'));
  const events: unknown[] = [];
  try {
    const pack = parse(readFileSync(join(import.meta.dir, '../../worlds/packs/ops/guardian-nexus-door-probe.yaml'), 'utf8'));
    const table = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/ops/guardian-nexus-door-probe.json'), 'utf8'));
    expect(pack.scenarios).toContainEqual({ id: 'GUARDIAN-NEXUS-DOOR-PROBE', module: 'src/ux-sim/sim-world/ops/guardian-nexus-door-probe.ts' });
    expect(table.entries['ops/GUARDIAN-NEXUS-DOOR-PROBE'].expect).toBe('red');
    const scenario = simWorldScenarios[0]!;
    const outcome = await scenario.run({ universeRoot: root, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as unknown as SimWorldScenarioContext);
    expect(events).toEqual([
      { name: 'nexus.request', data: { port: 31415, status: 200 } },
      { name: 'nexus.request', data: { port: 31416, status: 200 } },
    ]);
    expect(outcome.ok).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
