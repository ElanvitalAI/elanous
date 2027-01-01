import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds, loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import { REPO_ROOT } from '../../elan-sim/policy.js';
import { simWorldDevices, simWorldScenarios } from './build-sim-device.js';

test('elan device runs the organ mail scene in its isolated universe', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'elan-organ-device-'));
  try {
    const ctx = { universeRoot } as SimWorldScenarioContext;
    const device = await simWorldDevices[0]!.create(ctx);
    const text = readFileSync(join(REPO_ROOT, 'src/ux-sim/elan-sim/scenes/tc-super-agent/TC-MAIL-TO-GOAL.yaml'), 'utf8');
    const parsed = parseElanSimScene(text).scene!;
    const scene = { ...parsed, ticks: parsed.ticks.map(t => ({ ...t, mail: t.mail?.map(m => [2, 4, 5, 6].includes(m.id)
      ? { ...m, refs: ['incident:landing-audit-door:pregate-head:review-must-open'] } : m) })) };
    const receipt = await device.run(scene);
    expect([receipt.kind, receipt.verdict]).toEqual(['elan-organ.observe', 'pass']);
    expect(receipt.ticks.flatMap(t => t.events.filter(e => e.kind === 'mail').map(e => `${t.tick}:${e.to}`)))
      .toEqual(['1:BRD', '2:GATE-DESK', '3:GATE-DESK']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60000);

test('elan device does not invent a cause for an unreferenced organ request', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'elan-organ-unknown-'));
  try {
    const device = await simWorldDevices[0]!.create({ universeRoot } as SimWorldScenarioContext);
    const text = readFileSync(join(REPO_ROOT, 'src/ux-sim/elan-sim/scenes/tc-super-agent/TC-MAIL-TO-GOAL.yaml'), 'utf8');
    const parsed = parseElanSimScene(text).scene!;
    const receipt = await device.run({ ...parsed, ticks: parsed.ticks.map(t => ({ ...t, mail: t.mail?.map(({ refs: _refs, ...m }) => m) })) });
    expect(receipt.verdict).toBe('fail');
    expect(receipt.ticks.flatMap(t => t.events.filter(e => e.row === 'fleet-goal'))).toEqual([]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60000);

test('elan device runs a real rights-turn scene in an isolated universe for three seeds', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'elan-device-test-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({
        worldId: 'elan', only: 'ELAN-RIGHTS-TURN-SIM-DEVICE', engine: 'graph', seed,
        stateRoot, runId: `elan-device-${seed}`, expectBaseFile: null, isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.scenario, row.expected, row.verdict])).toEqual([
        ['ELAN-RIGHTS-TURN-SIM-DEVICE', 'green', 'pass'],
      ]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60000);

test('elan/ELAN-BUILD-SIM-DEVICE runs the real behavior-table device', async () => {
  expect(loadSimWorldPack('elan', SIM_WORLD_PACK_ROOT).scenarios).toContainEqual({
    id: 'ELAN-BUILD-SIM-DEVICE',
    module: 'src/ux-sim/sim-world/elan/build-sim-device.ts',
  });

  const universeRoot = mkdtempSync(join(tmpdir(), 'elan-build-sim-device-'));
  const events: string[] = [];
  try {
    const context = {
      seed: 1,
      universeRoot,
      recorder: { event(name: string) { events.push(name); } },
    } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(context);

    expect(result).toEqual({ ok: true });
    expect(events).toEqual(['behavior-table', 'behavior-table', 'behavior-table']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 240_000);
