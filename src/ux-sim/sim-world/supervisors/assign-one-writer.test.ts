// ASSIGN-ONE-WRITER sim scene under bun test (seeds 1–5 inside one run) — the pack row in sim-world-supervisors.yaml runs
// the same module through `eln sim world run supervisors`.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './assign-one-writer.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('ASSIGN-ONE-WRITER · seeds 1–5 green · every hold kind covered', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-assign-one-writer-')); dirs.push(universeRoot);
  const ctx = {
    world: 'supervisors', scenarioId: 'ASSIGN-ONE-WRITER', seed: 1, engine: 'legacy', universeRoot,
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
    random: () => 0.5, device: () => { throw new Error('no device'); },
  } as unknown as SimWorldScenarioContext;
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['ASSIGN-ONE-WRITER']);
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  const rows = (events.find((e) => e.kind === 'assign-one-writer')?.data as { rows: Array<{ seed: number; kind: string; r1Assigned: number; pulled: number; doorRefused: string }> }).rows;
  expect(rows.map((r) => r.seed)).toEqual([1, 2, 3, 4, 5]);
  expect(rows.map((r) => r.kind)).toEqual(['writer', 'open-pr', 'block', 'writer', 'open-pr']);
  expect(rows.map((r) => `${r.r1Assigned}/${r.pulled}/${r.doorRefused}`)).toEqual(Array(5).fill('9/9/single-writer'));
}, 60_000);
