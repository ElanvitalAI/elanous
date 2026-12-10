// SUP-CHAT-LINE sim scene under bun test (seeds 1–3 inside one run) — the pack row in sim-world-supervisors.yaml runs the
// same module through `eln sim world run supervisors`.
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './chat.js';

setDefaultTimeout(60_000);
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('SUP-CHAT-LINE · seeds 1–3 green · one audit row per applied change', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-chat-line-')); dirs.push(universeRoot);
  const ctx = {
    world: 'supervisors', scenarioId: 'SUP-CHAT-LINE', seed: 1, engine: 'legacy', universeRoot,
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
    random: () => 0.5, device: () => { throw new Error('no device'); },
  } as unknown as SimWorldScenarioContext;
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-CHAT-LINE']);
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  const rows = events.filter((e) => e.kind === 'sup:chat-line').map((e) => e.data as { seed: number; audit: string[] });
  expect(rows.map((r) => [r.seed, r.audit])).toEqual([
    [1, ['chat-policy:OP', 'chat-remember:OPERATOR', 'chat-pack:OPERATOR']],
    [2, ['chat-policy:OP', 'chat-remember:OPERATOR', 'chat-pack:OPERATOR']],
    [3, ['chat-policy:OP', 'chat-remember:OPERATOR', 'chat-pack:OPERATOR']],
  ]);
});
