import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exerciseProductFirstTypeEarly } from './check-line-product-first-type-early.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';

test('product-first and repair scenes each have one real pack registration', () => {
  const ids = ['GOAL-CHECK-LINE-PRODUCT-FIRST-TYPE-EARLY-PROOF', 'GOAL-LAND-REPAIR-61567-PROOF'];
  const registrations: Array<{ id: string; source: string; module?: string }> = [];
  const pack = loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT, (id, source, module) => {
    if (ids.includes(id)) registrations.push({ id, source, module });
  });
  for (const id of ids) {
    expect(registrations.filter(row => row.id === id)).toHaveLength(1);
    expect(registrations.find(row => row.id === id)?.source.endsWith('/packs/supervisors/check-line-product-first-type-early.yaml')).toBe(true);
    expect(registrations.find(row => row.id === id)?.module).toBe('src/ux-sim/sim-world/supervisors/check-line-product-first-type-early.ts');
    expect(pack.scenarios.filter(row => row.id === id)).toHaveLength(1);
  }
});

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test('product code leads docs/tests and both incoming PRs start type checks before GREEN', async () => {
  const root = mkdtempSync(join(tmpdir(), 'check-line-product-first-type-early-'));
  roots.push(root);
  await expect(exerciseProductFirstTypeEarly(root)).resolves.toMatchObject({
    inspectionOrder: [100, 101, 102],
    triageClasses: ['pregate', 'pregate'],
    started: [101, 102],
  });
});
