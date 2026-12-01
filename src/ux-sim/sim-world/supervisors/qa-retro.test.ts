// QA-LEDGER-3H-RETRO sim scenes under bun test (seeds 1–5 inside each run × legacy/graph engine labels) — the pack rows in
// sim-world-supervisors.yaml run the same module through `eln sim world run supervisors --engine both`.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './qa-retro.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const ctxFor = (id: string, engine: string, events: Array<{ kind: string; data: unknown }>): SimWorldScenarioContext => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-qa-retro-')); dirs.push(universeRoot);
  return { world: 'supervisors', scenarioId: id, seed: 1, engine, universeRoot,
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
    random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
};

const IDS = ['QA-RETRO-60', 'QA-RETRO-APPLY', 'QA-RETRO-OP-DUE', 'QA-RETRO-QUIET', 'QA-RETRO-DAILY'];
test('QA-RETRO scenes are the pack rows', () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(IDS);
});

for (const engine of ['legacy', 'graph']) {
  for (const id of IDS) {
    test(`${id} · ${engine} · seeds 1–5 green`, async () => {
      const events: Array<{ kind: string; data: unknown }> = [];
      const s = simWorldScenarios.find(x => x.id === id)!;
      const out = await s.run(ctxFor(id, engine, events));
      if (!out.ok) console.error(JSON.stringify(out), JSON.stringify(events.at(-1)));
      expect(out).toEqual({ ok: true });
      expect(events.map(e => (e.data as { seed: number }).seed)).toEqual([1, 2, 3, 4, 5]);
    });
  }
}
