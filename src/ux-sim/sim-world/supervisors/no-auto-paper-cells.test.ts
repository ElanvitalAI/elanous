// NO-AUTO-PAPER-CELLS sim scenes under bun test (seeds 1–5 inside one run · both engines) — the pack rows in
// sim-world-supervisors.yaml run the same module through `eln sim world run supervisors`.
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './no-auto-paper-cells.js';

setDefaultTimeout(60_000);
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const ctxOf = (id: string, engine: 'legacy' | 'graph', events: Array<{ kind: string; data: unknown }>): SimWorldScenarioContext => {
  const universeRoot = mkdtempSync(join(tmpdir(), `sim-napc-${engine}-`)); dirs.push(universeRoot);
  return { world: 'supervisors', scenarioId: id, seed: 1, engine, universeRoot,
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
    random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
};

test('scenes registered', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['NAPC-GREEN-SIGN', 'NAPC-REVIEW-EDGES', 'NAPC-JUDGE-REJECTED', 'NAPC-GEN-CAPS', 'NAPC-REVIEW-SECURITY']);
});
for (const [id, tag] of [['NAPC-GREEN-SIGN', 'green-sign'], ['NAPC-REVIEW-EDGES', 'review-edges'], ['NAPC-JUDGE-REJECTED', 'judge-rejected'], ['NAPC-GEN-CAPS', 'gen-caps'], ['NAPC-REVIEW-SECURITY', 'review-security']] as const) {
  for (const engine of ['legacy', 'graph'] as const) {
    test(`${id} · ${engine} · seeds 1–5`, async () => {
      const events: Array<{ kind: string; data: unknown }> = [];
      expect(await simWorldScenarios.find(s => s.id === id)!.run(ctxOf(id, engine, events))).toEqual({ ok: true });
      const rows = (events.find(e => e.kind === `no-auto-paper-cells:${tag}`)?.data as { rows: Array<Record<string, unknown>> }).rows;
      expect(rows.map(r => r.seed)).toEqual([1, 2, 3, 4, 5]);
      expect(rows.every(r => r.newCells === 0)).toBe(true);
      if (id === 'NAPC-GREEN-SIGN') expect(rows.map(r => [r.e4Wait, r.edgeLines])).toEqual([[1, 2], [1, 3], [1, 1], [1, 2], [1, 3]]);
      if (id === 'NAPC-REVIEW-EDGES') expect(rows.map(r => [r.exit, r.comments, r.lines])).toEqual(Array(5).fill(['rejected', 1, 0]));
      if (id === 'NAPC-JUDGE-REJECTED') expect(rows.map(r => [r.ordinary, r.severe, r.severeCls])).toEqual([['green', 'yellow', 'data-loss'], ['green', 'yellow', 'money'], ['green', 'yellow', 'data-loss'], ['green', 'yellow', 'money'], ['green', 'yellow', 'data-loss']]);
      if (id === 'NAPC-GEN-CAPS') expect(rows.map(r => [r.autoCells, r.overCap, r.sameShape, r.nightlyCells, r.nightlyUnrecorded])).toEqual(Array(5).fill([12, 3, 1, 3, 2]));
      if (id === 'NAPC-REVIEW-SECURITY') expect(rows.map(r => [r.severe, r.ordinary, r.cls])).toEqual([['fix', 'rejected', 'security-4'], ['fix', 'rejected', 'data-loss'], ['fix', 'rejected', 'money'], ['fix', 'rejected', 'security-4'], ['fix', 'rejected', 'security-4']]);
    });
  }
}
