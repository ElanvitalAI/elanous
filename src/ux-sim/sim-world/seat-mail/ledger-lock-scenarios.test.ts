// MSG-LEDGER-LOCK-CONTENTION sim scene under bun test — seeds 1–5 × legacy/graph labels (a seeded random per run; the
// seat-mail pack runs the same module through `eln sim world run seat-mail --engine both`).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seededRandom } from '../fed-org/model.js';
import type { SimWorldScenarioContext } from '../types.js';
import { ledgerLockScenarios } from './ledger-lock-scenarios.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

test('the scene list is literal', () => {
  expect(ledgerLockScenarios.map(s => s.id)).toEqual(['MLK1']);
});

test('MLK1 · seeds 1–5 × legacy/graph green', async () => {
  const out: string[] = [];
  for (const scene of ledgerLockScenarios) for (const engine of ['legacy', 'graph'] as const) for (const seed of [1, 2, 3, 4, 5]) {
    const universeRoot = mkdtempSync(join(tmpdir(), 'seat-mail-ledger-lock-')); roots.push(universeRoot);
    const ctx = {
      world: 'seat-mail', scenarioId: scene.id, seed, engine, universeRoot, recorder: { event: () => {} },
      device: (id: string) => { throw new Error(`no device ${id}`); },
      random: seededRandom(seed * 2 + (engine === 'graph' ? 1 : 0)),
    } as unknown as SimWorldScenarioContext;
    const r = await scene.run(ctx);
    out.push(`${scene.id} ${engine}/${seed} ${r.ok ? 'green' : `red ${(r as { reason?: string }).reason} ${(r as { diff?: string }).diff}`}`);
  }
  expect(out).toEqual(['legacy', 'graph'].flatMap(e => [1, 2, 3, 4, 5].map(s => `MLK1 ${e}/${s} green`)));
}, 300_000);
