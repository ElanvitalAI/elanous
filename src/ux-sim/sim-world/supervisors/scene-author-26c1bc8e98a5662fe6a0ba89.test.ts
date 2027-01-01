import { expect, test } from 'bun:test';
import { appendFileSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldEngine, SimWorldScenarioContext } from '../types.js';
import { brdSplitScene, simWorldScenarios } from './HOT-FILE-SPLIT-ELAN-SIM-SIM-TEST-C09C76.js';
import { defaultScenes } from '../../elan-sim/run.js';

import { simWorldScenarios as repair } from './GOAL-LAND-REPAIR-48894-PROOF.js';
import { simWorldScenarios as clear } from './GOAL-ELAN-TRAIN-MANAGER-CLEAR-48894-8BF8744FF7C8-PROOF.js';

const SLUG = 'HOT-FILE-SPLIT-ELAN-SIM-SIM-TEST-C09C76';
const root = resolve(import.meta.dir, '../../../..');

const runOn = async (engine: SimWorldEngine, scenario = simWorldScenarios[0]!) => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-hot-split-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: scenario.id, seed: 1, engine, universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    return { result: await scenario.run(ctx), events };
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
};

test(`supervisors/${SLUG} is registered as a per-slug shard`, () => {
  expect(readFileSync(join(root, `src/ux-sim/worlds/packs/supervisors/${SLUG}.yaml`), 'utf8')).toContain(`id: ${SLUG}`);
  const doc = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/supervisors/${SLUG}.json`), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.[`supervisors/${SLUG}`]?.expect).toBe('green');
  expect(simWorldScenarios.map((s) => s.id)).toEqual([SLUG]);
});

for (const engine of ['legacy', 'graph'] as const) {
  test(`supervisors/${SLUG} passes on the ${engine} engine and the disabling mutation fails`, async () => {
    const { result, events } = await runOn(engine);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
    const proof = events.find((e) => e.kind === 'hot-file-split-brd-scenes')?.data as { real: Record<string, string>; mutated: Record<string, string>; failedRows: Record<string, string> };
    expect(proof.real).toEqual({
      'BRD-KPI-OK-QUIET': 'pass',
      'BRD-FLOW-MISS-ACTS': 'pass',
      'BRD-DENY-LIST-CARD': 'pass',
    });
    expect(proof.failedRows).toEqual({
      'BRD-KPI-OK-QUIET': 'kpi-ok-quiet',
      'BRD-FLOW-MISS-ACTS': 'flow-miss-acts',
      'BRD-DENY-LIST-CARD': 'deny-list-card',
    });
    expect(proof.mutated).toEqual({
      'BRD-KPI-OK-QUIET': 'fail',
      'BRD-FLOW-MISS-ACTS': 'fail',
      'BRD-DENY-LIST-CARD': 'fail',
    });
  }, 60_000);
}

// Regression: a substitute scene that passes, flips to its own row under the card KPI and stays distinct used to keep the
// scenario green — only the count and the distinct rows were checked. The scenario must name the three BRD scene IDs.
const substitute = (mutate: (yaml: string) => string, name: string) => {
  const dir = mkdtempSync(join(tmpdir(), 'sim-hot-split-sub-'));
  const files = defaultScenes('brd');
  const target = files.findIndex((f) => f.endsWith('/BRD-DENY-LIST-CARD.yaml'));
  expect(target).toBeGreaterThanOrEqual(0);
  const swapped = join(dir, `${name}.yaml`);
  writeFileSync(swapped, mutate(readFileSync(files[target]!, 'utf8')));
  return { dir, scenario: { ...simWorldScenarios[0]!, run: brdSplitScene(() => files.map((f, i) => (i === target ? swapped : f))) } };
};

test(`supervisors/${SLUG} fails when a BRD scene is replaced by another passing scene`, async () => {
  const { dir, scenario } = substitute((y) => y.replace(/^id: BRD-DENY-LIST-CARD$/mu, 'id: BRD-DENY-LIST-CARD-ALT'), 'BRD-DENY-LIST-CARD-ALT');
  try {
    const { result } = await runOn('graph', scenario);
    expect(result.ok).toBe(false);
    expect((result as { reason?: string }).reason).toContain('exactly the three split scenes by ID');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);

test(`supervisors/${SLUG} fails when a scene file keeps the BRD name but carries another ID`, async () => {
  const { dir, scenario } = substitute((y) => y.replace(/^id: BRD-DENY-LIST-CARD$/mu, 'id: BRD-DENY-LIST-CARD-ALT'), 'BRD-DENY-LIST-CARD');
  try {
    const { result } = await runOn('graph', scenario);
    expect(result.ok).toBe(false);
    expect((result as { reason?: string }).reason).toContain('must carry its own ID');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);

test(`supervisors/${SLUG} rejects a moved block that comes back, and a test that stands twice`, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sim-hot-split-size-'));
  try {
    const source = join(root, 'src/ux-sim/elan-sim');
    for (const file of ['elan-sim.sim.test.ts', 'elan-sim.worlds.test.ts', 'elan-sim.cli.test.ts', 'elan-sim.detectors.test.ts', 'elan-sim.negative.test.ts']) {
      copyFileSync(join(source, file), join(dir, file));
    }
    const scenario = { ...simWorldScenarios[0]!, run: brdSplitScene(defaultScenes, dir) };
    const hot = join(dir, 'elan-sim.sim.test.ts');
    const before = readFileSync(hot, 'utf8');
    appendFileSync(hot, "\ndescribe('ELAN-SIM-M0 · negative and honest cases', () => {});\n");
    const back = await runOn('graph', scenario);
    expect(back.result).toMatchObject({ ok: false, reason: 'each block the split moved must stand in its own module only' });
    writeFileSync(hot, `${before}\ntest('incident clock survives a current ledger longer than the tail before rotation', () => {});\n`);
    const twice = await runOn('graph', scenario);
    expect(twice.result).toMatchObject({ ok: false, reason: 'no test may stand in two of the split modules' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);

test(`supervisors/${SLUG} rejects a missing split-out worlds module`, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sim-hot-split-missing-'));
  try {
    const source = join(root, 'src/ux-sim/elan-sim');
    for (const file of ['elan-sim.sim.test.ts', 'elan-sim.cli.test.ts', 'elan-sim.detectors.test.ts', 'elan-sim.negative.test.ts']) {
      copyFileSync(join(source, file), join(dir, file));
    }
    const scenario = { ...simWorldScenarios[0]!, run: brdSplitScene(defaultScenes, dir) };
    const { result } = await runOn('graph', scenario);
    expect(result.ok).toBe(false);
    expect((result as { reason?: string }).reason).toContain('split elan-sim test modules must exist');
    expect(JSON.stringify(result)).toContain('elan-sim.worlds.test.ts');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000); // not-policy: the real scenes need time to run before checking the split.

test('supervisors/GOAL-LAND-REPAIR-48894-PROOF admits only the current BRD head once', async () => {
  expect(repair[0]!.id).toBe('GOAL-LAND-REPAIR-48894-PROOF');
  const { result } = await runOn('graph', repair[0]!);
  expect(result).toEqual({ ok: true });
}, 60_000);

const CLEAR = 'GOAL-ELAN-TRAIN-MANAGER-CLEAR-48894-8BF8744FF7C8-PROOF';
test(`supervisors/${CLEAR} is registered and green`, async () => {
  expect(readFileSync(join(root, `src/ux-sim/worlds/packs/supervisors/${CLEAR}.yaml`), 'utf8')).toContain(`id: ${CLEAR}`);
  const doc = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/supervisors/${CLEAR}.json`), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.[`supervisors/${CLEAR}`]?.expect).toBe('green');
  expect(clear.map((s) => s.id)).toEqual([CLEAR]);
  for (const engine of ['legacy', 'graph'] as const) {
    const { result, events } = await runOn(engine, clear[0]!);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
    expect(events.some((e) => e.kind === 'brd-substitute-red')).toBe(true);
  }
}, 120_000);
