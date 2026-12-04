// OP-SEAT-MODEL-DESIRED sim scene under bun test (seeds 1–5 inside one run) — the pack row in sim-world-op-channel.yaml runs
// the same module through `eln sim world run op-channel`.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './seat-model-desired.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('the scene list is literal', () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['OP-SEAT-MODEL-DESIRED']);
});

for (const engine of ['legacy', 'graph'] as const) {
  test(`OP-SEAT-MODEL-DESIRED · seeds 1–5 · ${engine} green`, async () => {
    const events: Array<{ kind: string; data: unknown }> = [];
    const universeRoot = mkdtempSync(join(tmpdir(), 'sim-seat-model-desired-')); dirs.push(universeRoot);
    const ctx = {
      world: 'op-channel', scenarioId: 'OP-SEAT-MODEL-DESIRED', seed: 1, engine, universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.filter((e) => e.kind === 'op-channel:seat-model-desired').map((e) => (e.data as { seat: string; id: string }).seat))
      .toEqual(['TC', 'UX', 'OPT', 'MK', 'OP']);
    expect(events.filter((e) => e.kind === 'op-channel:seat-model-desired').map((e) => (e.data as { id: string }).id))
      .toEqual(['gpt-6.1-terra', 'gpt-6.1-sol', 'claude:haiku', 'gpt-6.1-terra', 'claude:opus']);
  });
}
