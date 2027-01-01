import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './captain-makes-elans.js';

test('fleet/CAPTAIN-MAKES-ELANS at two seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'captain-elans-'));
  try {
    for (const seed of [1, 7]) {
      const ctx = { world: 'fleet', scenarioId: 'CAPTAIN-MAKES-ELANS', seed, engine: 'legacy', universeRoot: join(root, String(seed)), recorder: { event() {} } } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('fleet/CAPTAIN-MAKES-ELANS records case receipts and lesson provenance', async () => {
  const root = mkdtempSync(join(tmpdir(), 'captain-elans-receipts-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'CAPTAIN-MAKES-ELANS', seed: 1, engine: 'legacy',
      universeRoot: root, recorder: { event(name: string, data: unknown) { events.push({ name, data }); } },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    const caseEvents = events.filter(event => event.name === 'captain-makes-elans.case');
    expect(caseEvents.map(event => (event.data as { name: string }).name)).toEqual([
      'C1', 'C2', 'C3', 'C4', 'E1', 'E2', 'U1-seed-1', 'U1-seed-2',
    ]);
    const lessonEvents = events.filter(event => event.name === 'lesson-applied');
    expect(lessonEvents.map(event => event.data)).toEqual([
      { text: 'rung=normal; keep the receipt visible', sourceJob: 'first-job/first-envelope' },
      { text: 'Keep the receipt visible', sourceJob: 'first-job/first-envelope' },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('fleet/CAPTAIN-MAKES-ELANS runs all contract cases', async () => {
  const root = mkdtempSync(join(tmpdir(), 'captain-makes-elans-'));
  const events: Array<{ name: string; scenario: string; seed: number }> = [];
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'CAPTAIN-MAKES-ELANS', seed: 7, engine: 'fleet',
      universeRoot: root,
      recorder: { event(type: string, data: { name: string; scenario: string; seed: number }) {
        if (type === 'captain-makes-elans.case') events.push(data);
      } },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.map(({ name, seed }) => [name, seed])).toEqual([
      ['C1', 7], ['C2', 7], ['C3', 7], ['C4', 7], ['E1', 7], ['E2', 7],
      ['U1-seed-1', 1], ['U1-seed-2', 2],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
