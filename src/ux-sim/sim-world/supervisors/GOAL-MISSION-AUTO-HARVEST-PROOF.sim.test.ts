import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { harvestScene, simWorldScenarios } from './GOAL-MISSION-AUTO-HARVEST-PROOF.js';

test('supervisors/GOAL-MISSION-AUTO-HARVEST-PROOF passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-MISSION-AUTO-HARVEST-PROOF.yaml'), 'utf8')).toContain('id: GOAL-MISSION-AUTO-HARVEST-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-MISSION-AUTO-HARVEST-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/GOAL-MISSION-AUTO-HARVEST-PROOF']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-mission-harvest-'));
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'GOAL-MISSION-AUTO-HARVEST-PROOF', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const r = await simWorldScenarios[0]!.run(ctx);
    if (!r.ok) {
      const dir = mkdtempSync(join(tmpdir(), 'sim-mission-harvest-dbg-'));
      try { console.error(JSON.stringify((await harvestScene(dir)).observed, null, 1).slice(0, 4000)); } finally { rmSync(dir, { recursive: true, force: true }); }
    }
    expect(r).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);

test('real failed reads and writes are recorded while concurrent completed missions harvest once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-mission-events-'));
  try {
    const { eventsAfterFirstPass, events, observed } = await harvestScene(root);
    expect(eventsAfterFirstPass.some(e => e.kind === 'mission-harvest-unread' && e.cell === 'SIM-MAH-GH-DOWN' && e.why.includes('parent PR lookup'))).toBe(true);
    expect(eventsAfterFirstPass.some(e => e.kind === 'mission-harvest-queued' && e.lane === false && e.evidence === true)).toBe(true);
    expect(eventsAfterFirstPass.some(e => e.kind === 'mission-harvest-queued' && e.evidence === false)).toBe(true);
    const shipped = events.filter(e => e.kind === 'mission-harvest-ship');
    for (const cell of ['SIM-MAH-SHIP', 'SIM-MAH-GH-DOWN', 'SIM-MAH-CODEX-401']) {
      expect(shipped.some(row => row.cell === cell)).toBe(true);
    }
    expect(new Set(shipped.map(e => e.cell)).size).toBe(shipped.length);
    expect(observed.shipped.filter(line => line.startsWith('SIM-MAH-GH-DOWN · ready'))).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('parent lookup failure holds shipping until a later successful read', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-mission-read-retry-'));
  try {
    const { observed } = await harvestScene(root);
    expect(observed.ghDown.shippedAtT1).toBe(0);
    expect(observed.ghDown.unread).toEqual(['parent PR lookup: gh pr list: answer is not a PR list']);
    expect(observed.shipped.filter(line => line.startsWith('SIM-MAH-GH-DOWN · ready'))).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('failed lane write retries without duplicating evidence; moved head rewrites both', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-mission-write-retry-'));
  try {
    const { observed } = await harvestScene(root);
    expect(observed.laneAfterFirstPass.some(line => line.startsWith('950001|'))).toBe(false);
    expect(observed.lane.filter(line => line.startsWith('950001|'))).toHaveLength(1);
    expect(observed.evidence).toHaveLength(1);
    expect(observed.evidenceCalls).toBe(1);
    expect(observed.headMoved.laneAfterSecondPass[0]).toContain(`head=${'6'.repeat(12)}`);
    expect(observed.lane.filter(line => line.startsWith('950006|'))).toEqual([
      `950006|p0 mission-harvest SIM-MAH-HEAD-MOVED · head=${'5'.repeat(12)} receipt=950006-${'5'.repeat(12)}-gate-cool`,
    ]);
    expect(observed.headMoved.evidence).toHaveLength(1);
    expect(observed.headMoved.evidence[0]).toContain(`head=${'5'.repeat(12)}`);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('zero provider items relaunch and ship independently of authentication text', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-mission-zero-turn-'));
  try {
    const { observed, expected } = await harvestScene(root, { zeroTurnWithoutAuth: true });
    expect(JSON.stringify(observed)).toEqual(JSON.stringify(expected));
    expect(observed.relaunched).toContain('SIM-MAH-CODEX-401 codex → agy');
    expect(observed.shipped.some(line => line.startsWith('SIM-MAH-CODEX-401 · ready'))).toBe(true);
    expect(observed.degraded.filter(line => line === 'worker-a codex')).toHaveLength(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
