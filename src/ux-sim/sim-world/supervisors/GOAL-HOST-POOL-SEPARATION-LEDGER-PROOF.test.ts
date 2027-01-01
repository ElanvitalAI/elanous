import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../guardian/host-pool-separation-ledger.js';
import { planHostPools } from '../../../guardian/host-pools.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const seed of [1, 2, 3]) test(`guardian host pool ledger tick, seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), `host-pools-${seed}-`));
  try {
    const scene = simWorldScenarios[0]!;
    const result = await scene.run({ universeRoot, scenarioId: scene.id,
      recorder: { event: () => {}, step: () => {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);

test('an unmeasured host is never borrowed, but it still counts as a member of its pool', () => {
  const schema = loadHostTagSchema();
  const fact = (host: string, tags: string[], load1: number | null) => ({ host, tags, load1, ncpu: 8, state: 'active', registryHealth: 'ready' }) as any;
  const unknownGate = planHostPools([fact('g', ['role:gate'], null), fact('h1', ['role:hand'], 1), fact('h2', ['role:hand'], 2)], schema);
  expect(unknownGate.moves.map(m => `${m.kind}:${m.host}`)).toEqual(['borrow:h1']);
  const unknownDonor = planHostPools([fact('g', ['role:gate'], 16), fact('h1', ['role:hand'], 1), fact('h2', ['role:hand'], null)], schema);
  // Since #54499 the donor keeps min_hosts members, measured or not: a hand that did not report must not leave the gate without a server.
  expect(unknownDonor.moves.map(m => `${m.kind}:${m.host}`)).toEqual(['borrow:h1']);
  const onlyUnknown = planHostPools([fact('g', ['role:gate'], 16), fact('h1', ['role:hand'], null), fact('h2', ['role:hand'], null)], schema);
  expect(onlyUnknown.moves).toEqual([]);
});
