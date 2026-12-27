import { expect, test } from 'bun:test';
import { parseElanSimScene } from '../src/ux-sim/elan-sim/scene.js';
import { runElanSimScene } from '../src/ux-sim/elan-sim/run.js';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('assigns one ready slot to one idle hand and requests exactly one supply refill through the synthetic port', async () => {
  const parsed = parseElanSimScene(`schema: elan-sim-scene@1
id: DSP-BIND-TEST
agent: dsp
start: "2026-12-12T00:00:00Z"
world:
  hands: [{seat: HAND-A, state: idle}]
  cells: [{id: READY-A, title: Ready, status: yellow, priority: P1, paths: []}]
ticks: [{}]
expect: [{kind: acted, row: assign, count: 1}, {kind: acted, row: supply-refill, count: 1}]
`);
  expect(parsed.errors).toEqual([]);
  const receipt = await runElanSimScene(parsed.scene!);
  expect(receipt.verdict).toBe('pass');
  expect(receipt.ticks[0]?.events.filter(e => e.row === 'assign')).toHaveLength(1);
  expect(receipt.ticks[0]?.events.find(e => e.row === 'supply-refill')?.detail).toBe('ready=0; exhausted');
});

test('DSP without synthetic facts retains the existing unsupported contract', async () => {
  const parsed = parseElanSimScene(`schema: elan-sim-scene@1
id: DSP-PLAIN
agent: dsp
start: "2026-12-12T00:00:00Z"
ticks: [{}]
expect: [{kind: acted}]
`);
  expect(parsed.errors).toEqual([]);
  const receipt = await runElanSimScene(parsed.scene!);
  expect(receipt.verdict).toBe('unsupported');
  expect(receipt.reason).toBe('unsupported-kind dsp.observe — M0 바인더: bottleneck-doctor.diagnose, coord-homeostasis.observe, elan-organ.observe, gate-desk.scale, guardian.pulse, judge-butler.tick, rights-turn.observe, run-doctor.observe');
});

test('the registered DSP scene proves assignment, reclamation, and actual refill injection', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'dsp-scene-'));
  try {
    const summary = await runSimWorlds({
      stateRoot: universeRoot, runId: 'dsp-proof', worldId: 'elan-organ',
      only: 'ELAN-SIM-BIND-DSP', seed: 1, engine: 'graph', isolate: 'inline', expectBaseFile: null,
    });
    expect(summary.scenarios).toEqual([expect.objectContaining({
      scenario: 'ELAN-SIM-BIND-DSP', expected: 'green', verdict: 'pass', diffFirstLine: null,
    })]);
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30_000);
